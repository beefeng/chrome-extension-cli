import { writeJson, writeOutputFile } from '../cli/output.js';
import { summarizeKeyValueMap, truncateValue } from '../utils/budget.js';
import { CliError, EXIT_CODES } from '../utils/errors.js';
import { withRunningExtension } from './context.js';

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
          console.log(`Wrote ${area} storage (${Object.keys(data).length} keys, ${saved.bytes} bytes) to: ${saved.outputPath}`);
        }
        return EXIT_CODES.OK;
      }

      if (options.summary) {
        const summary = summarizeKeyValueMap(data);
        if (options.json) {
          writeJson({ extensionId: extension.id, area, ...summary });
        } else {
          console.log(`${area} storage summary: ${summary.keyCount} keys, ${summary.totalBytes} bytes`);
          for (const item of summary.keys) {
            console.log(`  - ${item.key} (${item.type}, ${item.bytes}B): ${item.preview}`);
          }
        }
        return EXIT_CODES.OK;
      }

      let outputData = data;
      const truncatedKeys = [];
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
          console.log(`Note: truncated ${truncatedKeys.length} large value(s); pass --out <file> to export full data.`);
        }
      }
      return EXIT_CODES.OK;
    }

    if (options.storageAction === 'set') {
      let values;
      if (options.storageArgs.length === 1) {
        try {
          values = JSON.parse(options.storageArgs[0]);
        } catch (error) {
          throw new CliError(`storage set argument is not valid JSON: ${error.message}`);
        }
      } else {
        const [key, rawValue] = options.storageArgs;
        values = { [key]: parseStorageValue(rawValue) };
      }
      await controller.storageSet({ extensionId: extension.id, area, values, manifestMetadata });
      if (options.json) {
        writeJson({ ok: true, extensionId: extension.id, area, values });
      } else {
        console.log(`Updated ${area} storage keys: ${Object.keys(values).join(', ')}`);
      }
      return EXIT_CODES.OK;
    }

    if (options.storageAction === 'remove') {
      await controller.storageRemove({ extensionId: extension.id, area, keys: options.storageArgs, manifestMetadata });
      if (options.json) {
        writeJson({ ok: true, extensionId: extension.id, area, removed: options.storageArgs });
      } else {
        console.log(`Removed from ${area} storage: ${options.storageArgs.join(', ')}`);
      }
      return EXIT_CODES.OK;
    }

    if (options.storageAction === 'clear') {
      await controller.storageClear({ extensionId: extension.id, area, manifestMetadata });
      if (options.json) {
        writeJson({ ok: true, extensionId: extension.id, area, cleared: true });
      } else {
        console.log(`Cleared ${area} storage.`);
      }
      return EXIT_CODES.OK;
    }

    throw new CliError(`Unsupported storage action: ${options.storageAction}`);
  });
}
