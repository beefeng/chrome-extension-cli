import { formatExtensionErrors, formatLogLine, writeJson, writeNdjson } from '../cli/output.js';
import { listTargets, LogCollector } from '../inspectors/target-inspector.js';
import { EXIT_CODES } from '../utils/errors.js';
import { delay } from '../utils/fs.js';
import { withRunningExtension } from './context.js';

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
      console.log(`Extension: ${details.name}${details.version ? ` v${details.version}` : ''} (${details.id})`);
      console.log(`State:     ${details.state} | Dir: ${details.path}`);
      console.log(`Endpoint:  ${browser.label}`);
      console.log(`Targets:   SW=${targets.serviceWorkers.length}, ext-pages=${targets.extensionPages.length}, web-pages=${targets.webPages.length}`);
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
        console.log('Extension errors/warnings:');
        console.log(errLines.join('\n'));
      } else {
        console.log('Extension errors/warnings: none');
      }
      if (options.clearErrors) {
        console.log('Cleared recorded extension errors.');
      }
    }
    return EXIT_CODES.OK;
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
      console.log(`Reloaded: ${details.name} (${details.id}) in ${durationMs}ms`);
      if (reloadedTabs.length > 0) {
        console.log(`Reloaded ${reloadedTabs.length} matching tab(s): ${reloadedTabs.map((t) => t.url).join(', ')}`);
      }
      const errLines = formatExtensionErrors(details);
      if (errLines.length > 0) {
        console.log('Errors/warnings detected after reload:');
        console.log(errLines.join('\n'));
      }
    }
    return payload.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  });
}

export async function runLogsCommand(options) {
  return withRunningExtension(options, async ({ client, controller, extension }) => {
    const detailsBefore = await controller.getExtensionDetails(extension.id);

    if (options.follow) {
      if (!options.json) {
        const errLines = formatExtensionErrors(detailsBefore);
        if (errLines.length > 0) {
          console.log('Current extension errors/warnings:');
          console.log(errLines.join('\n'));
        }
        console.log(`Following logs for ${extension.name} (${extension.id}) (Ctrl+C to stop)`);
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
      return EXIT_CODES.OK;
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
        console.log('Extension errors/warnings:');
        console.log(errLines.join('\n'));
      }
      if (collector.entries.length > 0) {
        console.log(`Captured logs (${collector.entries.length}):`);
        for (const entry of collector.entries) {
          console.log(`  ${formatLogLine(entry)}`);
        }
      } else if (errLines.length === 0) {
        console.log('No logs or extension errors captured.');
      }
    }
    return EXIT_CODES.OK;
  });
}
