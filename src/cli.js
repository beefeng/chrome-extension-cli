import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HELP_TEXT, parseArgs, SUBCOMMAND_HELP } from './args.js';
import { CdpClient } from './cdp.js';
import {
  closeChromeProcess,
  expandHome,
  findChrome,
  launchChrome,
  prepareProfile,
  resolveAttachBrowser,
} from './chrome.js';
import {
  formatExtensionErrors,
  formatLogLine,
  runActionCommand,
  runCheckCommand,
  runDataCommand,
  runEvalCommand,
  runLogsCommand,
  runOpenCommand,
  runReloadCommand,
  runScreenshotCommand,
  runStateCommand,
  runStatusCommand,
  runStorageCommand,
} from './commands.js';
import { CliError, errorMessage } from './errors.js';
import { ExtensionController, readManifestMetadata } from './extension-controller.js';
import { LogCollector, openTarget } from './inspector.js';
import { registerSession } from './session.js';
import { describeChanges, scanExtension } from './snapshot.js';
import { ExtensionWatcher } from './watcher.js';

async function readVersion() {
  try {
    const source = await fsp.readFile(new URL('../package.json', import.meta.url), 'utf8');
    return JSON.parse(source).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export async function validateExtensionDir(rawDir) {
  const extensionDir = path.resolve(expandHome(rawDir));

  let stats;
  try {
    stats = await fsp.stat(extensionDir);
  } catch {
    throw new CliError(`扩展目录不存在：${extensionDir}`);
  }
  if (!stats.isDirectory()) {
    throw new CliError(`扩展路径不是目录：${extensionDir}`);
  }

  let realExtensionDir;
  try {
    realExtensionDir = await fsp.realpath(extensionDir);
  } catch (error) {
    throw new CliError(`无法解析扩展目录：${errorMessage(error)}`);
  }

  const manifestPath = path.join(realExtensionDir, 'manifest.json');
  let manifestSource;
  try {
    manifestSource = await fsp.readFile(manifestPath, 'utf8');
  } catch {
    throw new CliError(`扩展目录缺少 manifest.json：${extensionDir}`);
  }

  try {
    JSON.parse(manifestSource.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new CliError(`manifest.json 不是有效的 JSON：${error.message}`);
  }

  return { extensionDir, realExtensionDir };
}

function formatUserPath(targetPath) {
  const home = os.homedir();
  if (targetPath === home) {
    return '~';
  }
  if (targetPath.startsWith(home + path.sep)) {
    return `~${path.sep}${path.relative(home, targetPath)}`;
  }
  return targetPath;
}

function timeStamp(date = new Date()) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function printSessionInfo({
  extension,
  browserProduct,
  modeLabel,
  extensionDir,
  profile,
  debugPort,
  initialFileCount,
  logsEnabled,
  reloadTabs,
}) {
  const product = String(browserProduct || 'Chrome').replace(/^HeadlessChrome\//, 'Chrome/');
  const version = extension.version ? ` v${extension.version}` : '';
  console.log(`已加载扩展：${extension.name}${version} (${extension.id})`);
  console.log(`扩展目录：${formatUserPath(extensionDir)}`);
  console.log(`Chrome：${product}`);
  console.log(`模式：${modeLabel}`);
  if (debugPort) {
    console.log(`调试端口：127.0.0.1:${debugPort}`);
  }
  if (profile) {
    const suffix = profile.ephemeral ? '（临时配置，退出后删除）' : '';
    console.log(`配置目录：${formatUserPath(profile.dir)}${suffix}`);
  }
  if (reloadTabs) {
    console.log(`自动刷新标签页：${reloadTabs}`);
  }
  if (logsEnabled) {
    console.log('日志流：已开启');
  }
  console.log(`正在监听：${initialFileCount} 个文件的内容变化（Ctrl+C 退出）`);
}

function emitNdjson(payload) {
  process.stdout.write(`${JSON.stringify({ timestamp: new Date().toISOString(), ...payload })}\n`);
}

async function runWatchCommand(options) {
  let client = null;
  let controller = null;
  let watcher = null;
  let collector = null;
  let launched = null;
  let profile = null;
  let unregisterSession = null;
  const signalHandlers = [];

  let stopResolve = null;
  let stopping = false;
  let pendingStopCode = null;
  let signalCount = 0;

  const requestStop = (exitCode = 0) => {
    if (stopping) {
      return;
    }
    stopping = true;
    if (stopResolve) {
      stopResolve(exitCode);
      stopResolve = null;
    } else {
      pendingStopCode = exitCode;
    }
  };

  const handleSignal = () => {
    signalCount += 1;
    if (signalCount > 1) {
      process.exit(130);
    }
    requestStop(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, handleSignal);
    signalHandlers.push([signal, handleSignal]);
  }

  try {
    const { extensionDir, realExtensionDir } = await validateExtensionDir(options.dir);
    const initialSnapshot = await scanExtension(extensionDir);
    let manifestMetadata = await readManifestMetadata(realExtensionDir);

    let attachLabel = null;
    let debugPort = null;
    let wsUrl = null;
    let httpUrl = null;

    if (options.attach !== null) {
      const attachTarget = await resolveAttachBrowser(options.attach);
      if (stopping) {
        return pendingStopCode ?? 0;
      }
      attachLabel = attachTarget.label;
      wsUrl = attachTarget.wsUrl;
      try {
        const parsed = new URL(wsUrl);
        debugPort = parsed.port ? Number(parsed.port) : null;
        httpUrl = debugPort ? `http://127.0.0.1:${debugPort}` : null;
      } catch {
      }
      client = new CdpClient(wsUrl);
      await client.connect();
    } else {
      const chromePath = findChrome(options.chrome);
      profile = await prepareProfile({
        profileOption: options.profile,
        fresh: options.fresh,
        extensionDir,
        realExtensionDir,
      });
      launched = await launchChrome({
        chromePath,
        extensionDir: realExtensionDir,
        profileDir: profile.dir,
        headless: options.headless,
        debug: process.env.CHROME_CLI_DEBUG === '1',
        port: options.port,
      });
      if (stopping) {
        return pendingStopCode ?? 0;
      }
      debugPort = launched.port;
      wsUrl = launched.wsUrl;
      httpUrl = launched.httpUrl;
      client = new CdpClient(launched.wsUrl);
      await client.connect();
    }
    if (stopping) {
      return pendingStopCode ?? 0;
    }

    controller = new ExtensionController({ client, realExtensionDir });
    const extension = await controller.initialize();
    if (stopping) {
      return pendingStopCode ?? 0;
    }

    if (debugPort) {
      unregisterSession = await registerSession({
        port: debugPort,
        wsUrl,
        httpUrl,
        profileDir: profile?.dir || null,
        extensionId: extension.id,
        extensionName: extension.name,
        extensionDir: realExtensionDir,
      });
    }

    if (options.logs) {
      collector = new LogCollector({
        client,
        extensionId: extension.id,
        includePages: options.includePages,
        onEntry: (entry) => {
          if (options.json) {
            emitNdjson({ event: 'log', ...entry });
          } else {
            console.log(formatLogLine(entry));
          }
        },
      });
      await collector.start();
    }

    for (const url of options.urls) {
      const opened = await openTarget(client, { url, extensionId: extension.id, waitLoad: true });
      if (collector) {
        collector.addPageTargetId(opened.targetId);
      }
    }

    if (!launched) {
      client.onClose = () => {
        if (!stopping) {
          if (options.json) {
            emitNdjson({ event: 'disconnected', reason: 'Chrome debug connection closed' });
          } else {
            console.error('\n与现有 Chrome 的调试连接已断开，停止监听。');
          }
          requestStop(1);
        }
      };
    } else {
      launched.exitPromise.then(({ code, signal }) => {
        if (stopping) {
          return;
        }
        if (code === 0 && !signal) {
          if (options.json) {
            emitNdjson({ event: 'chrome_exited', code: 0 });
          } else {
            console.log('\nChrome 已关闭，停止监听。');
          }
          requestStop(0);
        } else {
          const reason = signal ? `信号 ${signal}` : `退出码 ${code}`;
          if (options.json) {
            emitNdjson({ event: 'chrome_exited', code, signal });
          } else {
            console.error(`\nChrome 意外退出（${reason}），停止监听。`);
          }
          requestStop(1);
        }
      });
    }

    watcher = new ExtensionWatcher(extensionDir, {
      debounceMs: options.debounceMs,
      baseline: initialSnapshot,
      onChange: async (diff) => {
        if (options.json) {
          emitNdjson({
            event: 'change',
            added: diff.added,
            modified: diff.modified,
            removed: diff.removed,
          });
        } else {
          console.log(`[${timeStamp()}] 检测到内容变化：${describeChanges(diff)}`);
        }

        try {
          await controller.reload();
          manifestMetadata = await readManifestMetadata(realExtensionDir);
          let reloadedTabs = [];
          if (options.reloadTabs) {
            reloadedTabs = await controller.reloadMatchingTabs({
              mode: options.reloadTabs,
              manifestMatches: manifestMetadata.contentScriptMatches,
            });
          }
          await collector?.syncTargets();
          const details = await controller.getExtensionDetails(extension.id).catch(() => null);

          if (options.json) {
            emitNdjson({
              event: 'reloaded',
              extensionId: extension.id,
              extensionName: extension.name,
              reloadedTabs,
              manifestErrors: details?.manifestErrors || [],
              runtimeErrors: details?.runtimeErrors || [],
            });
          } else {
            const tabNote = reloadedTabs.length > 0 ? `（已刷新 ${reloadedTabs.length} 个标签页）` : '';
            console.log(`[${timeStamp()}] 已重载：${extension.name}${tabNote}`);
            if (details) {
              const errLines = formatExtensionErrors(details);
              if (errLines.length > 0) {
                console.error(errLines.join('\n'));
              }
            }
          }
        } catch (error) {
          if (options.json) {
            emitNdjson({ event: 'reload_error', error: errorMessage(error) });
          } else {
            console.error(`[${timeStamp()}] ${errorMessage(error)}`);
          }
        }
      },
      onError: (error) => {
        if (options.json) {
          emitNdjson({ event: 'watch_error', error: errorMessage(error) });
        } else {
          console.error(`[${timeStamp()}] 监听错误：${errorMessage(error)}`);
        }
      },
      onFallback: (error) => {
        if (options.json) {
          emitNdjson({ event: 'watch_fallback', error: errorMessage(error) });
        } else {
          console.error(`[${timeStamp()}] 文件系统事件监听不可用，已切换为轮询模式：${errorMessage(error)}`);
        }
      },
    });
    await watcher.start();

    const browserVersion = await client.send('Browser.getVersion');
    if (options.json) {
      emitNdjson({
        event: 'ready',
        extension,
        browser: browserVersion.product,
        mode: options.attach !== null ? 'attach' : 'launch',
        port: debugPort,
        wsUrl,
        extensionDir,
        profileDir: profile?.dir || null,
        ephemeralProfile: Boolean(profile?.ephemeral),
        fileCount: initialSnapshot.fileCount,
      });
    } else {
      printSessionInfo({
        extension,
        browserProduct: browserVersion.product,
        modeLabel: options.attach !== null
          ? `附加到现有 Chrome（${attachLabel}）`
          : `新开 Chrome 实例${options.headless ? '（无界面）' : ''}`,
        extensionDir,
        profile,
        debugPort,
        initialFileCount: initialSnapshot.fileCount,
        logsEnabled: options.logs,
        reloadTabs: options.reloadTabs,
      });
    }

    return await new Promise((resolve) => {
      stopResolve = resolve;
      if (pendingStopCode !== null) {
        const code = pendingStopCode;
        pendingStopCode = null;
        resolve(code);
      }
    });
  } catch (error) {
    if (!stopping) {
      if (options.json) {
        emitNdjson({ event: 'error', error: errorMessage(error) });
      } else {
        console.error(`错误：${errorMessage(error)}`);
      }
      return 1;
    }
    return pendingStopCode ?? 0;
  } finally {
    for (const [signal, handler] of signalHandlers) {
      process.off(signal, handler);
    }
    try {
      await unregisterSession?.();
    } catch {
    }
    try {
      await collector?.close();
    } catch {
    }
    try {
      await watcher?.close();
    } catch {
    }
    try {
      await controller?.closePage();
    } catch {
    }
    if (launched) {
      try {
        await closeChromeProcess(launched, client);
      } catch {
      }
    }
    if (client) {
      try {
        client.close();
      } catch {
      }
    }
    if (profile?.ephemeral) {
      try {
        await fsp.rm(profile.dir, { recursive: true, force: true });
      } catch {
      }
    }
  }
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`错误：${errorMessage(error)}\n提示：运行 chrome-cli --help 查看用法。`);
    return 2;
  }

  if (options.help) {
    const text = SUBCOMMAND_HELP[options.command] || HELP_TEXT;
    process.stdout.write(`${text}\n`);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`chrome-cli ${await readVersion()}\n`);
    return 0;
  }

  if (options.command === 'watch') {
    return runWatchCommand(options);
  }

  try {
    switch (options.command) {
      case 'check':
        return await runCheckCommand(options, { validateExtensionDir });
      case 'status':
        return await runStatusCommand(options);
      case 'reload':
        return await runReloadCommand(options);
      case 'logs':
        return await runLogsCommand(options);
      case 'eval':
        return await runEvalCommand(options);
      case 'storage':
        return await runStorageCommand(options);
      case 'data':
        return await runDataCommand(options);
      case 'state':
        return await runStateCommand(options);
      case 'open':
        return await runOpenCommand(options);
      case 'action':
        return await runActionCommand(options);
      case 'screenshot':
        return await runScreenshotCommand(options);
      default:
        throw new CliError(`未知子命令：${options.command}`);
    }
  } catch (error) {
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: errorMessage(error) }, null, 2)}\n`);
    } else {
      console.error(`错误：${errorMessage(error)}`);
    }
    return 1;
  }
}
