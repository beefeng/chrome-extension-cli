import { writeJson } from '../cli/output.js';
import {
  captureScreenshot,
  evalInTarget,
  openTarget,
  resolveTarget,
} from '../inspectors/target-inspector.js';
import { EXIT_CODES } from '../utils/errors.js';
import { isSwSelector, withRunningExtension } from './context.js';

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
      console.error(`Evaluation exception: ${result.description}`);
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

    return result.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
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
      console.log(`Opened: ${opened.url}${opened.title ? ` (${opened.title})` : ''} [${opened.targetId}]`);
    }
    return EXIT_CODES.OK;
  });
}

export async function runActionCommand(options) {
  return withRunningExtension(options, async ({ client, controller, extension, manifestMetadata }) => {
    const target = await resolveTarget(client, {
      extensionId: extension.id,
      selector: options.target,
      manifestMetadata,
    });
    await controller.triggerAction({
      extensionId: extension.id,
      targetId: target.targetId,
      targetUrl: target.url,
    });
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
      console.log(`Triggered action: ${extension.name} -> ${target.url} [${target.targetId}]`);
    }
    return EXIT_CODES.OK;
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
      console.log(`Saved screenshot: ${result.outputPath} (${result.bytes} bytes, source: ${target.url})`);
    }
    return EXIT_CODES.OK;
  });
}
