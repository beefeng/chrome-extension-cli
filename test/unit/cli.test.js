import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const binPath = fileURLToPath(new URL('../../bin/chrome-cli.js', import.meta.url));

test('CLI bin outputs version, subcommand help, and structured JSON usage errors', () => {
  const version = execFileSync(process.execPath, [binPath, '--version'], { encoding: 'utf8' }).trim();
  assert.match(version, /^chrome-cli \d+\.\d+\.\d+$/);

  const dataHelp = execFileSync(process.execPath, [binPath, 'help', 'data'], { encoding: 'utf8' });
  assert.match(dataHelp, /chrome-cli data/);

  let failed = null;
  try {
    execFileSync(process.execPath, [binPath, 'data', '--store', 'orphan', '--json'], { encoding: 'utf8', stdio: 'pipe' });
  } catch (error) {
    failed = error;
  }
  assert.ok(failed, 'expected usage error exit');
  assert.equal(failed.status, 2);
  const parsed = JSON.parse(failed.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'USAGE_ERROR');
  assert.match(parsed.error, /必须同时指定 --db/);
});
