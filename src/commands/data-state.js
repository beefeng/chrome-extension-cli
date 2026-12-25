import { writeJson, writeOutputFile } from '../cli/output.js';
import { inspectExtensionData } from '../inspectors/data-inspector.js';
import { inspectPageState } from '../inspectors/page-state-inspector.js';
import { resolveTarget } from '../inspectors/target-inspector.js';
import { EXIT_CODES } from '../utils/errors.js';
import { withRunningExtension } from './context.js';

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
        console.log(`Wrote extension data (${result.mode}, ${saved.bytes} bytes) to: ${saved.outputPath}`);
      }
      return EXIT_CODES.OK;
    }

    if (options.json) {
      writeJson(result);
      return EXIT_CODES.OK;
    }

    console.log(`Extension data: ${extension.name}${extension.version ? ` v${extension.version}` : ''} (${extension.id})`);
    if (result.context?.wokenServiceWorker) {
      console.log('Context: automatically woke idle Service Worker');
    }

    if (result.mode === 'summary') {
      console.log('chrome.storage index:');
      for (const [area, info] of Object.entries(result.storage || {})) {
        if (!info.available) {
          console.log(`  [${area}] unavailable (${info.reason || 'no permission'})`);
          continue;
        }
        console.log(`  [${area}] ${info.keyCount} keys, ${info.totalBytes} bytes`);
        for (const item of info.keys.slice(0, 15)) {
          console.log(`    - ${item.key} (${item.type}, ${item.bytes}B): ${item.preview}`);
        }
        if (info.keys.length > 15) {
          console.log(`    ... ${info.keys.length - 15} more keys`);
        }
      }
      const dbs = result.indexedDB?.databases || [];
      console.log(`IndexedDB (${dbs.length} database${dbs.length === 1 ? '' : 's'}):`);
      for (const db of dbs) {
        const storesDesc = (db.stores || []).map((s) => `${s.name}(${s.count})`).join(', ') || 'no stores';
        console.log(`  - ${db.name} v${db.version}: ${storesDesc}`);
      }
      if (result.runtime?.alarms) {
        console.log(`Alarms: ${result.runtime.alarms.length}`);
      }
      if (result.runtime?.permissions) {
        console.log(`Permissions: ${(result.runtime.permissions.permissions || []).join(', ') || 'none'}`);
      }
    } else if (result.mode === 'indexeddb-db') {
      console.log(`IndexedDB ${result.db} v${result.version}:`);
      for (const s of result.stores || []) {
        console.log(`  - ${s.name}: ${s.count} records (keyPath=${JSON.stringify(s.keyPath)})`);
      }
    } else if (result.mode === 'indexeddb-record') {
      console.log(`IndexedDB ${result.db}.${result.store}[${JSON.stringify(result.key)}]: ${result.found ? 'found' : 'not found'}`);
      if (result.found) {
        console.log(JSON.stringify(result.value, null, 2));
      }
    } else if (result.mode === 'indexeddb-store') {
      console.log(`IndexedDB ${result.db}.${result.store} (${result.totalCount} total, showing ${result.offset}..${result.offset + result.items.length}):`);
      console.log(JSON.stringify(result.items, null, 2));
      if (result.hasMore) {
        console.log(`Note: more records available; pass --offset ${result.offset + result.items.length} to continue.`);
      }
    }
    return EXIT_CODES.OK;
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
        console.log(`Wrote page state (${saved.bytes} bytes) to: ${saved.outputPath}`);
      }
      return EXIT_CODES.OK;
    }

    if (options.json) {
      writeJson(result);
      return EXIT_CODES.OK;
    }

    const p = result.page;
    console.log(`Page state: ${p.title || '(untitled)'} — ${p.url}`);
    console.log(`Ready: ${p.readyState} | Viewport: ${p.viewport.width}x${p.viewport.height} | Scroll: (${p.viewport.scrollX}, ${p.viewport.scrollY})`);
    if (options.selector) {
      console.log(`Scope: ${options.selector} -> ${result.scope.resolvedSelector}`);
    }
    if (result.shadowHosts.length > 0) {
      console.log(`Shadow DOM hosts (${result.shadowHosts.length}): ${result.shadowHosts.map((h) => h.selector).join(', ')}`);
    }
    console.log(`Interactive elements: ${result.interactiveElements.length}/${result.totalInteractiveCount}${result.elementsTruncated ? ' (truncated)' : ''}`);
    for (const el of result.interactiveElements.slice(0, 20)) {
      const extra = el.value !== undefined ? ` value=${JSON.stringify(el.value)}` : '';
      const shadowMark = el.inShadow ? ' [shadow]' : '';
      console.log(`  - <${el.tag}${el.type ? ` type=${el.type}` : ''}>${shadowMark} ${el.text || el.placeholder || el.selector}${extra}`);
    }
    console.log(`Visible text (${result.text.length}/${result.textLength} chars${result.textTruncated ? ', truncated' : ''}):`);
    console.log(`  ${result.text.slice(0, 300)}${result.text.length > 300 ? '…' : ''}`);
    return EXIT_CODES.OK;
  });
}
