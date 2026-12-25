#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

async function collectJsFiles(dir) {
  const results = [];
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectJsFiles(full)));
    } else if (entry.isFile() && /\.(?:m?js)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results.sort();
}

const errors = [];

// 1. Validate package.json metadata and entry points
const pkg = JSON.parse(await fsp.readFile(path.join(rootDir, 'package.json'), 'utf8'));
for (const [binName, binRel] of Object.entries(pkg.bin || {})) {
  const binAbs = path.resolve(rootDir, binRel);
  if (!fs.existsSync(binAbs)) {
    errors.push(`package.json bin.${binName} missing: ${binRel}`);
    continue;
  }
  const firstLine = (await fsp.readFile(binAbs, 'utf8')).split(/\r?\n/, 1)[0];
  if (firstLine !== '#!/usr/bin/env node') {
    errors.push(`bin.${binName} must start with #!/usr/bin/env node`);
  }
  if (process.platform !== 'win32') {
    try {
      fs.accessSync(binAbs, fs.constants.X_OK);
    } catch {
      errors.push(`bin.${binName} is not executable: ${binRel}`);
    }
  }
}
for (const fileEntry of pkg.files || []) {
  const abs = path.resolve(rootDir, fileEntry);
  if (!fs.existsSync(abs)) {
    errors.push(`package.json files entry missing: ${fileEntry}`);
  }
}

// 2. Syntax check all JS/MJS files and verify relative imports + cycle freedom
const files = [
  ...(await collectJsFiles(path.join(rootDir, 'bin'))),
  ...(await collectJsFiles(path.join(rootDir, 'src'))),
  ...(await collectJsFiles(path.join(rootDir, 'scripts'))),
  ...(await collectJsFiles(path.join(rootDir, 'test'))),
];

const importGraph = new Map();
const importPattern = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;

for (const filePath of files) {
  try {
    execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
  } catch (error) {
    errors.push(`syntax error in ${path.relative(rootDir, filePath)}: ${error.stderr?.toString() || error.message}`);
  }

  const source = await fsp.readFile(filePath, 'utf8');
  const deps = [];
  for (const match of source.matchAll(importPattern)) {
    const specifier = match[1];
    const resolved = path.resolve(path.dirname(filePath), specifier);
    if (!fs.existsSync(resolved)) {
      errors.push(`broken relative import in ${path.relative(rootDir, filePath)}: ${specifier}`);
    } else if (filePath.startsWith(path.join(rootDir, 'src'))) {
      deps.push(resolved);
    }
  }
  if (filePath.startsWith(path.join(rootDir, 'src'))) {
    importGraph.set(filePath, deps);
  }
}

// 3. Detect circular dependencies inside src/
const visiting = new Set();
const visited = new Set();
function dfs(node, trail) {
  if (visiting.has(node)) {
    const cycleStart = trail.indexOf(node);
    const cycle = [...trail.slice(cycleStart), node].map((p) => path.relative(rootDir, p)).join(' -> ');
    errors.push(`circular dependency detected: ${cycle}`);
    return;
  }
  if (visited.has(node)) return;
  visiting.add(node);
  for (const dep of importGraph.get(node) || []) {
    dfs(dep, [...trail, node]);
  }
  visiting.delete(node);
  visited.add(node);
}
for (const node of importGraph.keys()) {
  dfs(node, []);
}

if (errors.length > 0) {
  console.error(`Static check failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`Static check passed: ${files.length} files syntax-checked, imports resolved, 0 circular dependencies.`);
