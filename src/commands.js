import fsp from 'node:fs/promises';
import path from 'node:path';
import { summarizeKeyValueMap, truncateValue } from './budget.js';
import { CdpClient } from './cdp.js';
import {
  closeChromeProcess,
  delay,
  expandHome,
  findChrome,
  launchChrome,
  prepareProfile,
  resolveAttachBrowser,
} from './chrome.js';
import { CliError, errorMessage } from './errors.js';
import { ExtensionController, readManifestMetadata } from './extension-controller.js';
import {
  captureScreenshot,
  evalInTarget,
  listTargets,
  LogCollector,
  openTarget,
  resolveTarget,
} from './inspector.js';
import { resolveRunningBrowser } from './session.js';
import { inspectExtensionData, inspectPageState } from './state-inspector.js';

export function formatLogLine(entry) {
  const time = entry.timestamp ? entry.timestamp.slice(11, 19) : '';
  const level = String(entry.level || 'log').toUpperCase();
  const base = `[${time}] [${entry.source}] [${level}] ${entry.text}`;
  if (entry.stack && entry.stack.length > 0) {
    return `${base}\n    at ${entry.stack.join('\n    at ')}`;
  }
  return base;
}

export function formatExtensionErrors(details) {
  const lines = [];
  for (const err of details.manifestErrors || []) {
    lines.push(`  [manifest] ${err.message}${err.manifestKey ? ` (${err.manifestKey})` : ''}`);
  }
  for (const err of details.runtimeErrors || []) {
    lines.push(`  [runtime/${err.severity || 'ERROR'}] ${err.message}${err.source ? ` (${err.source})` : ''}`);
    if (err.stackTrace && err.stackTrace.length > 0) {
      lines.push(`    at ${err.stackTrace.slice(0, 4).join('\n    at ')}`);
    }
  }
  for (const warning of details.runtimeWarnings || []) {
    lines.push(`  [warning] ${warning}`);
  }
  for (const warning of details.installWarnings || []) {
    lines.push(`  [install-warning] ${warning}`);
  }
  return lines;
}

function writeJson(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function writeNdjson(data) {
  process.stdout.write(`${JSON.stringify(data)}\n`);
}

function isSwSelector(selector) {
  const lower = String(selector || 'sw').trim().toLowerCase();
  return lower === 'sw' || lower === 'service_worker' || lower === 'service-worker' || lower === 'background';
}

async function writeOutputFile(outPath, payload) {
  const resolved = path.resolve(expandHome(outPath));
  const json = `${JSON.stringify(payload, null, 2)}\n`;
  await fsp.mkdir(path.dirname(resolved), { recursive: true });
  await fsp.writeFile(resolved, json, 'utf8');
  return { outputPath: resolved, bytes: Buffer.byteLength(json, 'utf8') };
}

async function resolveOptionalDir(rawDir) {
  if (!rawDir) {
    return null;
  }
  const resolved = path.resolve(expandHome(rawDir));
  try {
    return await fsp.realpath(resolved);
  } catch {
    return resolved;
  }
}

async function withRunningExtension(options, handler) {
  const realExtensionDir = await resolveOptionalDir(options.dir);
  const browser = await resolveRunningBrowser({
    attach: options.attach,
    profile: options.profile,
    dir: realExtensionDir,
  });

  const client = new CdpClient(browser.wsUrl);
  await client.connect();

  const controller = new ExtensionController({
    client,
    realExtensionDir: realExtensionDir || browser.extensionDir,
    extensionId: options.ext || browser.extensionId,
  });

  try {
    const extension = await controller.resolveExistingExtension();
    const manifestMetadata = await readManifestMetadata(extension.path || realExtensionDir);
    return await handler({ browser, client, controller, extension, manifestMetadata });
  } finally {
    try {
      await controller.closePage();
    } catch {
    }
    try {
      client.close();
    } catch {
    }
  }
}

export async function runCheckCommand(options, { validateExtensionDir }) {
  const { extensionDir, realExtensionDir } = await validateExtensionDir(options.dir);
  const manifestMetadata = await readManifestMetadata(realExtensionDir);

  let client = null;
  let controller = null;
  let collector = null;
  let launched = null;
  let profile = null;
  const openedTargets = [];

  try {
    if (options.attach !== null) {
      const attachTarget = await resolveAttachBrowser(options.attach);
      client = new CdpClient(attachTarget.wsUrl);
      await client.connect();
    } else {
      const chromePath = findChrome(options.chrome);
      profile = await prepareProfile({
        profileOption: options.profile,
        fresh: !options.profile,
        extensionDir,
        realExtensionDir,
      });
      launched = await launchChrome({
        chromePath,
        extensionDir: realExtensionDir,
        profileDir: profile.dir,
        headless: options.headless,
        debug: process.env.CHROME_CLI_DEBUG === '1',
      });
      client = new CdpClient(launched.wsUrl);
      await client.connect();
    }

    controller = new ExtensionController({ client, realExtensionDir });
    const extension = await controller.initialize();
    await controller.clearExtensionErrors(extension.id).catch(() => {});

    collector = new LogCollector({
      client,
      extensionId: extension.id,
      includePages: false,
    });
    await collector.start();

    // Wait briefly for initial SW registration if declared
    if (manifestMetadata.serviceWorker) {
      const swDeadline = Date.now() + 3000;
      while (Date.now() < swDeadline) {
        const targets = await listTargets(client, extension.id);
        if (targets.serviceWorkers.length > 0) {
          await collector.syncTargets();
          break;
        }
        await delay(100);
      }
    }

    // Open requested test URLs
    let firstWebTargetId = null;
    for (const url of options.urls) {
      const opened = await openTarget(client, { url, extensionId: extension.id, waitLoad: true });
      openedTargets.push(opened);
      collector.addPageTargetId(opened.targetId);
      if (!firstWebTargetId && /^https?:/i.test(opened.url)) {
        firstWebTargetId = opened.targetId;
      }
    }

    // Open requested extension pages
    for (const extPage of options.openPages) {
      const opened = await openTarget(client, { url: extPage, extensionId: extension.id, waitLoad: true });
      openedTargets.push(opened);
      await collector.syncTargets();
    }

    if (options.triggerAction) {
      let actionTargetId = firstWebTargetId;
      if (!actionTargetId) {
        const activeTarget = await resolveTarget(client, {
          extensionId: extension.id,
          selector: 'active',
          manifestMetadata,
        });
        actionTargetId = activeTarget.targetId;
      }
      await controller.triggerAction({ extensionId: extension.id, targetId: actionTargetId });
    }

    if (options.waitMs > 0) {
      await delay(options.waitMs);
    }
    await collector.syncTargets();

    let evalResult = null;
    if (options.evalExpression) {
      if (isSwSelector(options.target)) {
        await controller.wakeServiceWorker(extension.id).catch(() => {});
      }
      const evalTarget = await resolveTarget(client, {
        extensionId: extension.id,
        selector: options.target,
        manifestMetadata,
      });
      evalResult = {
        target: { targetId: evalTarget.targetId, type: evalTarget.type, url: evalTarget.url },
        ...(await evalInTarget(client, {
          targetId: evalTarget.targetId,
          expression: options.evalExpression,
          awaitPromise: true,
        })),
      };
    }

    const details = await controller.getExtensionDetails(extension.id);
    const targets = await listTargets(client, extension.id);
    const logs = collector.entries;
    const extPrefix = `chrome-extension://${extension.id}/`;
    const isExtensionOrigin = (entry) =>
      (typeof entry.targetUrl === 'string' && entry.targetUrl.startsWith(extPrefix)) ||
      (Array.isArray(entry.stack) && entry.stack.some((frame) => frame.includes(extPrefix)));

    const exceptions = logs.filter((entry) => entry.kind === 'exception' && isExtensionOrigin(entry));
    const consoleErrors = logs.filter((entry) =>
      entry.kind === 'console' && entry.level === 'error' && isExtensionOrigin(entry));

    const reasons = [];
    if (!details.enabled) {
      reasons.push(`扩展未启用（state=${details.state}）`);
    }
    if (details.manifestErrors.length > 0) {
      reasons.push(`存在 ${details.manifestErrors.length} 条 manifest 错误`);
    }
    if (details.runtimeErrors.length > 0) {
      reasons.push(`存在 ${details.runtimeErrors.length} 条 runtime 错误`);
    }
    if (exceptions.length > 0) {
      reasons.push(`捕获到 ${exceptions.length} 条未捕获异常`);
    }
    if (options.failOnConsoleError && consoleErrors.length > 0) {
      reasons.push(`捕获到 ${consoleErrors.length} 条 console.error`);
    }
    if (evalResult && !evalResult.ok) {
      reasons.push(`--eval 执行异常：${evalResult.description}`);
    } else if (evalResult && evalResult.value === false) {
      reasons.push('--eval 断言返回 false');
    }

    const passed = reasons.length === 0;
    const report = {
      ok: passed,
      reasons,
      extension: {
        id: details.id,
        name: details.name,
        version: details.version,
        path: details.path,
        state: details.state,
        enabled: details.enabled,
      },
      targets: {
        serviceWorkers: targets.serviceWorkers,
        extensionPages: targets.extensionPages,
        webPages: targets.webPages,
      },
      manifestErrors: details.manifestErrors,
      runtimeErrors: details.runtimeErrors,
      runtimeWarnings: details.runtimeWarnings,
      installWarnings: details.installWarnings,
      logs,
      eval: evalResult,
    };

    if (options.json) {
      writeJson(report);
    } else {
      console.log(`${passed ? 'PASS' : 'FAIL'} — ${details.name}${details.version ? ` v${details.version}` : ''} (${details.id})`);
      console.log(`状态：${details.state} | Service Worker：${targets.serviceWorkers.length} | 扩展页：${targets.extensionPages.length}`);
      const errorLines = formatExtensionErrors(details);
      if (errorLines.length > 0) {
        console.log('扩展错误/警告：');
        console.log(errorLines.join('\n'));
      }
      if (logs.length > 0) {
        console.log(`采集日志（${logs.length} 条）：`);
        for (const entry of logs) {
          console.log(`  ${formatLogLine(entry)}`);
        }
      }
      if (evalResult) {
        console.log(`--eval 结果（${evalResult.ok ? 'ok' : 'error'}）：${evalResult.description}`);
      }
      if (!passed) {
        console.error(`失败原因：${reasons.join('；')}`);
      }
    }

    return passed ? 0 : 1;
  } finally {
    try {
      await collector?.close();
    } catch {
    }
    // Close pages we opened if attached to an existing Chrome
    if (!launched && client && !client.closed) {
      for (const opened of openedTargets) {
        await client.send('Target.closeTarget', { targetId: opened.targetId }, { timeoutMs: 1000 }).catch(() => {});
      }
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

export async function runStatusCommand(options) {
  return withRunningExtension(options, async ({ browser, client, controller, extension }) => {
    const details = await controller.getExtensionDetails(extension.id);
    const targets = await listTargets(client, extension.id);
    if (options.clearErrors) {
      await controller.clearExtensionErrors(extension.id);
    }

    const payload = {
      browser: {
        label: browser.label,
        port: browser.port,
        wsUrl: browser.wsUrl,
      },
      extension: details,
      targets: {
        serviceWorkers: targets.serviceWorkers,
        extensionPages: targets.extensionPages,
        webPages: targets.webPages,
      },
      clearedErrors: Boolean(options.clearErrors),
    };

    if (options.json) {
      writeJson(payload);
    } else {
      console.log(`扩展：${details.name}${details.version ? ` v${details.version}` : ''} (${details.id})`);
      console.log(`状态：${details.state} | 目录：${details.path}`);
      console.log(`Chrome 调试端点：${browser.label}`);
      console.log(`活跃目标：SW=${targets.serviceWorkers.length}, 扩展页=${targets.extensionPages.length}, 网页=${targets.webPages.length}`);
      for (const sw of targets.serviceWorkers) {
        console.log(`  [sw] ${sw.url} (${sw.targetId})`);
      }
      for (const page of targets.extensionPages) {
        console.log(`  [ext-page] ${page.url} (${page.targetId})`);
      }
      for (const page of targets.webPages) {
        console.log(`  [web-page] ${page.url} (${page.targetId})`);
      }
      const errLines = formatExtensionErrors(details);
      if (errLines.length > 0) {
        console.log('扩展错误/警告：');
        console.log(errLines.join('\n'));
      } else {
        console.log('扩展错误/警告：无');
      }
      if (options.clearErrors) {
        console.log('已清空扩展错误记录。');
      }
    }
    return 0;
  });
}

export async function runReloadCommand(options) {
  return withRunningExtension(options, async ({ client, controller, extension, manifestMetadata }) => {
    const startedAt = Date.now();
    await controller.reload();
    let reloadedTabs = [];
    if (options.reloadTabs) {
      reloadedTabs = await controller.reloadMatchingTabs({
        mode: options.reloadTabs,
        manifestMatches: manifestMetadata.contentScriptMatches,
      });
    }
    if (options.waitMs > 0) {
      await delay(options.waitMs);
    }
    const details = await controller.getExtensionDetails(extension.id);
    const targets = await listTargets(client, extension.id);
    const durationMs = Date.now() - startedAt;
    const hasErrors = details.manifestErrors.length > 0 || details.runtimeErrors.length > 0;

    const payload = {
      ok: !hasErrors && details.enabled,
      durationMs,
      extension: {
        id: details.id,
        name: details.name,
        version: details.version,
        state: details.state,
        enabled: details.enabled,
      },
      reloadedTabs,
      serviceWorkers: targets.serviceWorkers,
      manifestErrors: details.manifestErrors,
      runtimeErrors: details.runtimeErrors,
      runtimeWarnings: details.runtimeWarnings,
    };

    if (options.json) {
      writeJson(payload);
    } else {
      console.log(`已重载：${details.name} (${details.id})，耗时 ${durationMs}ms`);
      if (reloadedTabs.length > 0) {
        console.log(`已刷新 ${reloadedTabs.length} 个匹配标签页：${reloadedTabs.map((t) => t.url).join(', ')}`);
      }
      const errLines = formatExtensionErrors(details);
      if (errLines.length > 0) {
        console.log('重载后检测到错误/警告：');
        console.log(errLines.join('\n'));
      }
    }
    return payload.ok ? 0 : 1;
  });
}

export async function runLogsCommand(options) {
  return withRunningExtension(options, async ({ client, controller, extension }) => {
    const detailsBefore = await controller.getExtensionDetails(extension.id);

    if (options.follow) {
      if (!options.json) {
        const errLines = formatExtensionErrors(detailsBefore);
        if (errLines.length > 0) {
          console.log('当前扩展错误/警告：');
          console.log(errLines.join('\n'));
        }
        console.log(`正在跟踪日志：${extension.name} (${extension.id})（Ctrl+C 退出）`);
      } else {
        writeNdjson({
          event: 'start',
          extensionId: extension.id,
          extensionName: extension.name,
          manifestErrors: detailsBefore.manifestErrors,
          runtimeErrors: detailsBefore.runtimeErrors,
        });
      }

      const collector = new LogCollector({
        client,
        extensionId: extension.id,
        includePages: options.includePages,
        onEntry: (entry) => {
          if (options.json) {
            writeNdjson({ event: 'log', ...entry });
          } else {
            console.log(formatLogLine(entry));
          }
        },
      });
      await collector.start();

      try {
        await new Promise((resolve) => {
          const done = () => resolve();
          process.once('SIGINT', done);
          process.once('SIGTERM', done);
          client.onClose = done;
        });
      } finally {
        await collector.close();
      }
      return 0;
    }

    const collector = new LogCollector({
      client,
      extensionId: extension.id,
      includePages: options.includePages,
    });
    if (options.durationMs > 0) {
      await collector.start();
      await delay(options.durationMs);
      await collector.close();
    }

    const details = await controller.getExtensionDetails(extension.id);
    if (options.clearErrors) {
      await controller.clearExtensionErrors(extension.id);
    }

    const payload = {
      extensionId: extension.id,
      extensionName: extension.name,
      durationMs: options.durationMs,
      manifestErrors: details.manifestErrors,
      runtimeErrors: details.runtimeErrors,
      runtimeWarnings: details.runtimeWarnings,
      installWarnings: details.installWarnings,
      logs: collector.entries,
    };

    if (options.json) {
      writeJson(payload);
    } else {
      const errLines = formatExtensionErrors(details);
      if (errLines.length > 0) {
        console.log('扩展错误/警告：');
        console.log(errLines.join('\n'));
      }
      if (collector.entries.length > 0) {
        console.log(`采集日志（${collector.entries.length} 条）：`);
        for (const entry of collector.entries) {
          console.log(`  ${formatLogLine(entry)}`);
        }
      } else if (errLines.length === 0) {
        console.log('未采集到日志或扩展错误。');
      }
    }
    return 0;
  });
}

export async function runEvalCommand(options) {
  return withRunningExtension(options, async ({ client, controller, extension, manifestMetadata }) => {
    if (isSwSelector(options.target)) {
      await controller.wakeServiceWorker(extension.id).catch(() => {});
    }
    const target = await resolveTarget(client, {
      extensionId: extension.id,
      selector: options.target,
      manifestMetadata,
    });

    const result = await evalInTarget(client, {
      targetId: target.targetId,
      expression: options.expression,
      awaitPromise: options.awaitPromise,
      timeoutMs: options.timeoutMs,
    });

    const payload = {
      target: {
        targetId: target.targetId,
        type: target.type,
        url: target.url,
      },
      ...result,
    };

    if (options.json) {
      writeJson(payload);
    } else if (!result.ok) {
      console.error(`执行异常：${result.description}`);
      if (result.exception?.stack?.length) {
        console.error(`  at ${result.exception.stack.join('\n  at ')}`);
      }
    } else if (result.value !== undefined) {
      if (typeof result.value === 'string') {
        console.log(result.value);
      } else {
        console.log(JSON.stringify(result.value, null, 2));
      }
    } else {
      console.log(result.description);
    }

    return result.ok ? 0 : 1;
  });
}

function parseStorageValue(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function runStorageCommand(options) {
  return withRunningExtension(options, async ({ controller, extension, manifestMetadata }) => {
    const area = controller.validateStorageArea(options.area);

    if (options.storageAction === 'get') {
      const keys = options.storageArgs.length > 0 ? options.storageArgs : null;
      const data = await controller.storageGet({
        extensionId: extension.id,
        area,
        keys,
        manifestMetadata,
      });

      if (options.out) {
        const saved = await writeOutputFile(options.out, { extensionId: extension.id, area, data });
        if (options.json) {
          writeJson({ ok: true, extensionId: extension.id, area, ...saved, keyCount: Object.keys(data).length });
        } else {
          console.log(`已将 ${area} storage（${Object.keys(data).length} 个键，${saved.bytes} bytes）写入：${saved.outputPath}`);
        }
        return 0;
      }

      if (options.summary) {
        const summary = summarizeKeyValueMap(data);
        if (options.json) {
          writeJson({ extensionId: extension.id, area, ...summary });
        } else {
          console.log(`${area} storage 概览：${summary.keyCount} 个键，共 ${summary.totalBytes} bytes`);
          for (const item of summary.keys) {
            console.log(`  - ${item.key} (${item.type}, ${item.bytes}B): ${item.preview}`);
          }
        }
        return 0;
      }

      let outputData = data;
      let truncatedKeys = [];
      if (options.maxChars > 0) {
        outputData = {};
        for (const [k, v] of Object.entries(data)) {
          const bounded = truncateValue(v, { maxChars: options.maxChars });
          outputData[k] = bounded.value;
          if (bounded.truncated) {
            truncatedKeys.push({ key: k, originalBytes: bounded.originalBytes });
          }
        }
      }

      if (options.json) {
        const payload = { extensionId: extension.id, area, data: outputData };
        if (truncatedKeys.length > 0) {
          payload.truncatedKeys = truncatedKeys;
        }
        writeJson(payload);
      } else {
        console.log(JSON.stringify(outputData, null, 2));
        if (truncatedKeys.length > 0) {
          console.log(`提示：已截断 ${truncatedKeys.length} 个大字段（可用 --out <文件> 导出完整数据）。`);
        }
      }
      return 0;
    }

    if (options.storageAction === 'set') {
      let values;
      if (options.storageArgs.length === 1) {
        try {
          values = JSON.parse(options.storageArgs[0]);
        } catch (error) {
          throw new CliError(`storage set 参数不是有效的 JSON 对象：${error.message}`);
        }
      } else {
        const [key, rawValue] = options.storageArgs;
        values = { [key]: parseStorageValue(rawValue) };
      }
      await controller.storageSet({ extensionId: extension.id, area, values, manifestMetadata });
      if (options.json) {
        writeJson({ ok: true, extensionId: extension.id, area, values });
      } else {
        console.log(`已写入 ${area} storage：${Object.keys(values).join(', ')}`);
      }
      return 0;
    }

    if (options.storageAction === 'remove') {
      await controller.storageRemove({ extensionId: extension.id, area, keys: options.storageArgs, manifestMetadata });
      if (options.json) {
        writeJson({ ok: true, extensionId: extension.id, area, removed: options.storageArgs });
      } else {
        console.log(`已从 ${area} storage 删除：${options.storageArgs.join(', ')}`);
      }
      return 0;
    }

    if (options.storageAction === 'clear') {
      await controller.storageClear({ extensionId: extension.id, area, manifestMetadata });
      if (options.json) {
        writeJson({ ok: true, extensionId: extension.id, area, cleared: true });
      } else {
        console.log(`已清空 ${area} storage。`);
      }
      return 0;
    }

    throw new CliError(`不支持的 storage 动作：${options.storageAction}`);
  });
}

export async function runDataCommand(options) {
  return withRunningExtension(options, async ({ client, controller, extension, manifestMetadata }) => {
    const result = await inspectExtensionData({
      client,
      controller,
      extension,
      manifestMetadata,
      db: options.db,
      store: options.store,
      key: options.key,
      limit: options.limit,
      offset: options.offset,
      maxChars: options.out ? 0 : options.maxChars,
    });

    if (options.out) {
      const saved = await writeOutputFile(options.out, result);
      if (options.json) {
        writeJson({ ok: true, mode: result.mode, ...saved });
      } else {
        console.log(`已将扩展数据（${result.mode}，${saved.bytes} bytes）写入：${saved.outputPath}`);
      }
      return 0;
    }

    if (options.json) {
      writeJson(result);
      return 0;
    }

    console.log(`扩展数据：${extension.name}${extension.version ? ` v${extension.version}` : ''} (${extension.id})`);
    if (result.context?.wokenServiceWorker) {
      console.log('上下文：已自动唤醒休眠中的 Service Worker');
    }

    if (result.mode === 'summary') {
      console.log('chrome.storage 索引：');
      for (const [area, info] of Object.entries(result.storage || {})) {
        if (!info.available) {
          console.log(`  [${area}] 不可用（${info.reason || '无权限'}）`);
          continue;
        }
        console.log(`  [${area}] ${info.keyCount} 个键，共 ${info.totalBytes} bytes`);
        for (const item of info.keys.slice(0, 15)) {
          console.log(`    - ${item.key} (${item.type}, ${item.bytes}B): ${item.preview}`);
        }
        if (info.keys.length > 15) {
          console.log(`    ... 还有 ${info.keys.length - 15} 个键`);
        }
      }
      const dbs = result.indexedDB?.databases || [];
      console.log(`IndexedDB（${dbs.length} 个库）：`);
      for (const db of dbs) {
        const storesDesc = (db.stores || []).map((s) => `${s.name}(${s.count})`).join(', ') || '无表';
        console.log(`  - ${db.name} v${db.version}: ${storesDesc}`);
      }
      if (result.runtime?.alarms) {
        console.log(`Alarms：${result.runtime.alarms.length} 个`);
      }
      if (result.runtime?.permissions) {
        console.log(`权限：${(result.runtime.permissions.permissions || []).join(', ') || '无'}`);
      }
    } else if (result.mode === 'indexeddb-db') {
      console.log(`IndexedDB ${result.db} v${result.version}：`);
      for (const s of result.stores || []) {
        console.log(`  - ${s.name}: ${s.count} 条记录 (keyPath=${JSON.stringify(s.keyPath)})`);
      }
    } else if (result.mode === 'indexeddb-record') {
      console.log(`IndexedDB ${result.db}.${result.store}[${JSON.stringify(result.key)}]：${result.found ? '已找到' : '不存在'}`);
      if (result.found) {
        console.log(JSON.stringify(result.value, null, 2));
      }
    } else if (result.mode === 'indexeddb-store') {
      console.log(`IndexedDB ${result.db}.${result.store}（共 ${result.totalCount} 条，展示 ${result.offset}..${result.offset + result.items.length}）：`);
      console.log(JSON.stringify(result.items, null, 2));
      if (result.hasMore) {
        console.log(`提示：还有更多记录，可使用 --offset ${result.offset + result.items.length} 继续翻页。`);
      }
    }
    return 0;
  });
}

export async function runStateCommand(options) {
  return withRunningExtension(options, async ({ client, extension, manifestMetadata }) => {
    const target = await resolveTarget(client, {
      extensionId: extension.id,
      selector: options.target,
      manifestMetadata,
    });

    const result = await inspectPageState({
      client,
      target,
      selector: options.selector,
      maxText: options.maxText,
      maxElements: options.maxElements,
      includeShadow: options.includeShadow,
    });

    if (options.out) {
      const saved = await writeOutputFile(options.out, result);
      if (options.json) {
        writeJson({ ok: true, target: result.target, ...saved });
      } else {
        console.log(`已将页面状态（${saved.bytes} bytes）写入：${saved.outputPath}`);
      }
      return 0;
    }

    if (options.json) {
      writeJson(result);
      return 0;
    }

    const p = result.page;
    console.log(`页面状态：${p.title || '(无标题)'} — ${p.url}`);
    console.log(`就绪态：${p.readyState} | 视口：${p.viewport.width}x${p.viewport.height} | 滚动：(${p.viewport.scrollX}, ${p.viewport.scrollY})`);
    if (options.selector) {
      console.log(`聚焦子树：${options.selector} -> ${result.scope.resolvedSelector}`);
    }
    if (result.shadowHosts.length > 0) {
      console.log(`Shadow DOM 宿主（${result.shadowHosts.length} 个）：${result.shadowHosts.map((h) => h.selector).join(', ')}`);
    }
    console.log(`交互控件：${result.interactiveElements.length}/${result.totalInteractiveCount}${result.elementsTruncated ? '（已截断）' : ''}`);
    for (const el of result.interactiveElements.slice(0, 20)) {
      const extra = el.value !== undefined ? ` value=${JSON.stringify(el.value)}` : '';
      const shadowMark = el.inShadow ? ' [shadow]' : '';
      console.log(`  - <${el.tag}${el.type ? ` type=${el.type}` : ''}>${shadowMark} ${el.text || el.placeholder || el.selector}${extra}`);
    }
    console.log(`可见文本（${result.text.length}/${result.textLength} 字${result.textTruncated ? '，已截断' : ''}）：`);
    console.log(`  ${result.text.slice(0, 300)}${result.text.length > 300 ? '…' : ''}`);
    return 0;
  });
}

export async function runOpenCommand(options) {
  return withRunningExtension(options, async ({ client, extension }) => {
    const opened = await openTarget(client, {
      url: options.url,
      extensionId: extension.id,
      waitLoad: options.waitLoad,
    });
    if (options.json) {
      writeJson(opened);
    } else {
      console.log(`已打开：${opened.url}${opened.title ? ` (${opened.title})` : ''} [${opened.targetId}]`);
    }
    return 0;
  });
}

export async function runActionCommand(options) {
  return withRunningExtension(options, async ({ client, controller, extension, manifestMetadata }) => {
    const target = await resolveTarget(client, {
      extensionId: extension.id,
      selector: options.target,
      manifestMetadata,
    });
    await controller.triggerAction({ extensionId: extension.id, targetId: target.targetId });
    const payload = {
      ok: true,
      extensionId: extension.id,
      target: {
        targetId: target.targetId,
        url: target.url,
        title: target.title,
      },
    };
    if (options.json) {
      writeJson(payload);
    } else {
      console.log(`已触发扩展图标：${extension.name} -> ${target.url} [${target.targetId}]`);
    }
    return 0;
  });
}

export async function runScreenshotCommand(options) {
  return withRunningExtension(options, async ({ client, extension, manifestMetadata }) => {
    const target = await resolveTarget(client, {
      extensionId: extension.id,
      selector: options.target,
      manifestMetadata,
    });
    const result = await captureScreenshot(client, {
      targetId: target.targetId,
      outputPath: options.outputPath,
      fullPage: options.fullPage,
    });
    const payload = {
      ok: true,
      target: {
        targetId: target.targetId,
        type: target.type,
        url: target.url,
      },
      outputPath: result.outputPath,
      bytes: result.bytes,
    };
    if (options.json) {
      writeJson(payload);
    } else {
      console.log(`已保存截图：${result.outputPath}（${result.bytes} bytes，来源 ${target.url}）`);
    }
    return 0;
  });
}
