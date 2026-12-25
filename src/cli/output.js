import fsp from 'node:fs/promises';
import path from 'node:path';
import { expandHome } from '../utils/fs.js';

export function writeJson(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

export function writeNdjson(data) {
  process.stdout.write(`${JSON.stringify(data)}\n`);
}

export function emitEventNdjson(payload) {
  writeNdjson({ timestamp: new Date().toISOString(), ...payload });
}

export async function writeOutputFile(outPath, payload) {
  const resolved = path.resolve(expandHome(outPath));
  const json = `${JSON.stringify(payload, null, 2)}\n`;
  await fsp.mkdir(path.dirname(resolved), { recursive: true });
  await fsp.writeFile(resolved, json, 'utf8');
  return { outputPath: resolved, bytes: Buffer.byteLength(json, 'utf8') };
}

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
