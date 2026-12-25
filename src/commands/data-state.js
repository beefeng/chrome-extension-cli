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
        console.log(`已将扩展数据（${result.mode}，${saved.bytes} bytes）写入：${saved.outputPath}`);
      }
      return EXIT_CODES.OK;
    }

    if (options.json) {
      writeJson(result);
      return EXIT_CODES.OK;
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
        console.log(`已将页面状态（${saved.bytes} bytes）写入：${saved.outputPath}`);
      }
      return EXIT_CODES.OK;
    }

    if (options.json) {
      writeJson(result);
      return EXIT_CODES.OK;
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
    return EXIT_CODES.OK;
  });
}
