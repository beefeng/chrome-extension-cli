import fsp from 'node:fs/promises';
import { formatExtensionErrors, formatLogLine, writeJson } from '../cli/output.js';
import { CdpClient } from '../core/cdp.js';
import {
  closeChromeProcess,
  findChrome,
  launchChrome,
  prepareProfile,
  resolveAttachBrowser,
} from '../core/chrome.js';
import { ExtensionController, readManifestMetadata } from '../core/extension-controller.js';
import {
  evalInTarget,
  listTargets,
  LogCollector,
  openTarget,
  resolveTarget,
} from '../inspectors/target-inspector.js';
import { EXIT_CODES } from '../utils/errors.js';
import { delay } from '../utils/fs.js';
import { isSwSelector, validateExtensionDir } from './context.js';

export async function runCheckCommand(options) {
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
        debug: process.env.CHROME_EXTENSION_CLI_DEBUG === '1',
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

    let firstWebTargetId = null;
    for (const url of options.urls) {
      const opened = await openTarget(client, { url, extensionId: extension.id, waitLoad: true });
      openedTargets.push(opened);
      collector.addPageTargetId(opened.targetId);
      if (!firstWebTargetId && /^https?:/i.test(opened.url)) {
        firstWebTargetId = opened.targetId;
      }
    }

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
      reasons.push(`Extension is not enabled (state=${details.state})`);
    }
    if (details.manifestErrors.length > 0) {
      reasons.push(`Found ${details.manifestErrors.length} manifest error(s)`);
    }
    if (details.runtimeErrors.length > 0) {
      reasons.push(`Found ${details.runtimeErrors.length} runtime error(s)`);
    }
    if (exceptions.length > 0) {
      reasons.push(`Captured ${exceptions.length} uncaught exception(s)`);
    }
    if (options.failOnConsoleError && consoleErrors.length > 0) {
      reasons.push(`Captured ${consoleErrors.length} console.error log(s)`);
    }
    if (evalResult && !evalResult.ok) {
      reasons.push(`--eval threw an exception: ${evalResult.description}`);
    } else if (evalResult && evalResult.value === false) {
      reasons.push('--eval assertion returned false');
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
      console.log(`State: ${details.state} | Service Workers: ${targets.serviceWorkers.length} | Extension pages: ${targets.extensionPages.length}`);
      const errorLines = formatExtensionErrors(details);
      if (errorLines.length > 0) {
        console.log('Extension errors/warnings:');
        console.log(errorLines.join('\n'));
      }
      if (logs.length > 0) {
        console.log(`Captured logs (${logs.length}):`);
        for (const entry of logs) {
          console.log(`  ${formatLogLine(entry)}`);
        }
      }
      if (evalResult) {
        console.log(`--eval (${evalResult.ok ? 'ok' : 'error'}): ${evalResult.description}`);
      }
      if (!passed) {
        console.error(`Failure reasons: ${reasons.join('; ')}`);
      }
    }

    return passed ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  } finally {
    try {
      await collector?.close();
    } catch {
    }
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
