import fsp from 'node:fs/promises';
import { emitEventNdjson, formatExtensionErrors, formatLogLine } from '../cli/output.js';
import { CdpClient } from '../core/cdp.js';
import {
  closeChromeProcess,
  findChrome,
  launchChrome,
  prepareProfile,
  resolveAttachBrowser,
} from '../core/chrome.js';
import { ExtensionController, readManifestMetadata } from '../core/extension-controller.js';
import { registerSession } from '../core/session.js';
import { LogCollector, openTarget } from '../inspectors/target-inspector.js';
import { EXIT_CODES, errorMessage } from '../utils/errors.js';
import { formatUserPath, timeStamp } from '../utils/fs.js';
import { describeChanges, scanExtension } from '../watch/snapshot.js';
import { ExtensionWatcher } from '../watch/watcher.js';
import { validateExtensionDir } from './context.js';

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

export async function runWatchCommand(options) {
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

  const requestStop = (exitCode = EXIT_CODES.OK) => {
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
      process.exit(EXIT_CODES.INTERRUPTED);
    }
    requestStop(EXIT_CODES.OK);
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
        return pendingStopCode ?? EXIT_CODES.OK;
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
        return pendingStopCode ?? EXIT_CODES.OK;
      }
      debugPort = launched.port;
      wsUrl = launched.wsUrl;
      httpUrl = launched.httpUrl;
      client = new CdpClient(launched.wsUrl);
      await client.connect();
    }
    if (stopping) {
      return pendingStopCode ?? EXIT_CODES.OK;
    }

    controller = new ExtensionController({ client, realExtensionDir });
    const extension = await controller.initialize();
    if (stopping) {
      return pendingStopCode ?? EXIT_CODES.OK;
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
            emitEventNdjson({ event: 'log', ...entry });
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
            emitEventNdjson({ event: 'disconnected', reason: 'Chrome debug connection closed' });
          } else {
            console.error('\n与现有 Chrome 的调试连接已断开，停止监听。');
          }
          requestStop(EXIT_CODES.ERROR);
        }
      };
    } else {
      launched.exitPromise.then(({ code, signal }) => {
        if (stopping) {
          return;
        }
        if (code === 0 && !signal) {
          if (options.json) {
            emitEventNdjson({ event: 'chrome_exited', code: 0 });
          } else {
            console.log('\nChrome 已关闭，停止监听。');
          }
          requestStop(EXIT_CODES.OK);
        } else {
          const reason = signal ? `信号 ${signal}` : `退出码 ${code}`;
          if (options.json) {
            emitEventNdjson({ event: 'chrome_exited', code, signal });
          } else {
            console.error(`\nChrome 意外退出（${reason}），停止监听。`);
          }
          requestStop(EXIT_CODES.ERROR);
        }
      });
    }

    watcher = new ExtensionWatcher(extensionDir, {
      debounceMs: options.debounceMs,
      baseline: initialSnapshot,
      onChange: async (diff) => {
        if (options.json) {
          emitEventNdjson({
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
            emitEventNdjson({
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
            emitEventNdjson({ event: 'reload_error', error: errorMessage(error) });
          } else {
            console.error(`[${timeStamp()}] ${errorMessage(error)}`);
          }
        }
      },
      onError: (error) => {
        if (options.json) {
          emitEventNdjson({ event: 'watch_error', error: errorMessage(error) });
        } else {
          console.error(`[${timeStamp()}] 监听错误：${errorMessage(error)}`);
        }
      },
      onFallback: (error) => {
        if (options.json) {
          emitEventNdjson({ event: 'watch_fallback', error: errorMessage(error) });
        } else {
          console.error(`[${timeStamp()}] 文件系统事件监听不可用，已切换为轮询模式：${errorMessage(error)}`);
        }
      },
    });
    await watcher.start();

    const browserVersion = await client.send('Browser.getVersion');
    if (options.json) {
      emitEventNdjson({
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
        emitEventNdjson({ event: 'error', error: errorMessage(error) });
      } else {
        console.error(`错误：${errorMessage(error)}`);
      }
      return EXIT_CODES.ERROR;
    }
    return pendingStopCode ?? EXIT_CODES.OK;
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
