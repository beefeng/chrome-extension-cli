import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DEBOUNCE_MS, parseArgs } from '../../src/cli/args.js';
import { UsageError } from '../../src/utils/errors.js';

test('parseArgs applies defaults for a single extension directory', () => {
  const options = parseArgs(['./dist']);
  assert.equal(options.dir, './dist');
  assert.equal(options.attach, null);
  assert.equal(options.chrome, null);
  assert.equal(options.profile, null);
  assert.equal(options.fresh, false);
  assert.equal(options.headless, false);
  assert.equal(options.debounceMs, DEFAULT_DEBOUNCE_MS);
});

test('parseArgs parses new Chrome options', () => {
  const options = parseArgs([
    '--chrome=/tmp/chrome',
    '--profile',
    '/tmp/profile',
    '--debounce',
    '75',
    '--headless',
    './dist',
  ]);
  assert.equal(options.dir, './dist');
  assert.equal(options.chrome, '/tmp/chrome');
  assert.equal(options.profile, '/tmp/profile');
  assert.equal(options.debounceMs, 75);
  assert.equal(options.headless, true);
  assert.equal(options.attach, null);
});

test('parseArgs treats --attach endpoint as optional', () => {
  assert.equal(parseArgs(['./dist', '--attach']).attach, '9222');
  assert.equal(parseArgs(['--attach', './dist']).attach, '9222');
  assert.equal(parseArgs(['--attach', './dist']).dir, './dist');

  const withPort = parseArgs(['--attach', '9333', './dist']);
  assert.equal(withPort.attach, '9333');
  assert.equal(withPort.dir, './dist');

  const withHttp = parseArgs(['--attach=http://127.0.0.1:9222', './dist']);
  assert.equal(withHttp.attach, 'http://127.0.0.1:9222');

  const withHostPort = parseArgs(['./dist', '--attach', 'localhost:9333']);
  assert.equal(withHostPort.attach, 'localhost:9333');
  assert.equal(withHostPort.dir, './dist');
});

test('parseArgs supports help, version, fresh, and positional terminator', () => {
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-v']).version, true);
  assert.equal(parseArgs(['--fresh', './dist']).fresh, true);

  const afterTerminator = parseArgs(['--', '--extension-dir']);
  assert.equal(afterTerminator.dir, '--extension-dir');
});

test('parseArgs rejects missing or invalid arguments', () => {
  assert.throws(() => parseArgs([]), /Missing extension directory/);
  assert.throws(() => parseArgs(['a', 'b']), /Only one extension directory/);
  assert.throws(() => parseArgs(['--unknown', 'a']), /Unknown option/);
  assert.throws(() => parseArgs(['--chrome']), /requires a value/);
  assert.throws(() => parseArgs(['--chrome=', 'a']), /requires a value/);
  assert.throws(() => parseArgs(['--debounce', 'abc', 'a']), /non-negative integer/);
  assert.throws(() => parseArgs(['--debounce=-1', 'a']), /non-negative integer/);
  assert.throws(() => parseArgs(['--fresh', '--profile', '/tmp/p', 'a']), /cannot be used together/);
  assert.throws(
    () => parseArgs(['--attach', 'a', '--fresh']),
    /--attach cannot be used with --fresh/,
  );
  assert.throws(
    () => parseArgs(['--attach', 'a', '--chrome', '/tmp/chrome', '--headless']),
    /--attach cannot be used with --chrome, --headless/,
  );
  assert.throws(
    () => parseArgs(['--attach', '9222', '--port', '9333', 'a']),
    /--attach cannot be used with --port/,
  );
});

test('parseArgs parses watch v0.2 options and explicit watch subcommand', () => {
  const options = parseArgs([
    'watch',
    '--port', '9444',
    '--url', 'http://127.0.0.1:3000',
    '--url=https://example.com',
    '--reload-tabs',
    '--logs',
    '--include-pages',
    '--json',
    './dist',
  ]);
  assert.equal(options.command, 'watch');
  assert.equal(options.dir, './dist');
  assert.equal(options.port, 9444);
  assert.deepEqual(options.urls, ['http://127.0.0.1:3000', 'https://example.com']);
  assert.equal(options.reloadTabs, 'auto');
  assert.equal(options.logs, true);
  assert.equal(options.includePages, true);
  assert.equal(options.json, true);

  const customReload = parseArgs(['--reload-tabs', 'all', './dist']);
  assert.equal(customReload.reloadTabs, 'all');
});

test('parseArgs parses check subcommand options', () => {
  const options = parseArgs([
    'check',
    './dist',
    '--url', 'http://127.0.0.1:8080',
    '--open', 'options.html',
    '--trigger-action',
    '--eval', 'chrome.runtime.id',
    '--target', 'sw',
    '--wait', '500',
    '--no-fail-on-console-error',
    '--json',
  ]);
  assert.equal(options.command, 'check');
  assert.equal(options.dir, './dist');
  assert.equal(options.headless, true);
  assert.deepEqual(options.urls, ['http://127.0.0.1:8080']);
  assert.deepEqual(options.openPages, ['options.html']);
  assert.equal(options.triggerAction, true);
  assert.equal(options.evalExpression, 'chrome.runtime.id');
  assert.equal(options.target, 'sw');
  assert.equal(options.waitMs, 500);
  assert.equal(options.failOnConsoleError, false);
  assert.equal(options.json, true);

  assert.equal(parseArgs(['check', '--headed', './dist']).headless, false);
  assert.throws(() => parseArgs(['check']), /check command requires an extension directory/);
});

test('parseArgs parses imperative agent subcommands', () => {
  const status = parseArgs(['status', '--attach', '9222', '--clear-errors', '--json', './dist']);
  assert.equal(status.command, 'status');
  assert.equal(status.attach, '9222');
  assert.equal(status.clearErrors, true);
  assert.equal(status.json, true);
  assert.equal(status.dir, './dist');

  const reload = parseArgs(['reload', '--reload-tabs', 'auto', '--wait', '400', '--json']);
  assert.equal(reload.command, 'reload');
  assert.equal(reload.reloadTabs, 'auto');
  assert.equal(reload.waitMs, 400);

  const logs = parseArgs(['logs', '-f', '--include-pages', '--json']);
  assert.equal(logs.command, 'logs');
  assert.equal(logs.follow, true);
  assert.equal(logs.includePages, true);

  const evalCmd = parseArgs(['eval', '--target', 'options', '--no-await', 'document.title']);
  assert.equal(evalCmd.command, 'eval');
  assert.equal(evalCmd.target, 'options');
  assert.equal(evalCmd.awaitPromise, false);
  assert.equal(evalCmd.expression, 'document.title');

  const storageSet = parseArgs(['storage', 'set', '--area', 'session', 'foo', '123', '--json']);
  assert.equal(storageSet.command, 'storage');
  assert.equal(storageSet.storageAction, 'set');
  assert.equal(storageSet.area, 'session');
  assert.deepEqual(storageSet.storageArgs, ['foo', '123']);

  const openCmd = parseArgs(['open', 'sidepanel.html', '--no-wait', '--json']);
  assert.equal(openCmd.command, 'open');
  assert.equal(openCmd.url, 'sidepanel.html');
  assert.equal(openCmd.waitLoad, false);

  const actionCmd = parseArgs(['action', '--target', 'example.com', '--json']);
  assert.equal(actionCmd.command, 'action');
  assert.equal(actionCmd.target, 'example.com');

  const shotCmd = parseArgs(['screenshot', '--target', 'sidepanel', '--full-page', './out.png']);
  assert.equal(shotCmd.command, 'screenshot');
  assert.equal(shotCmd.target, 'sidepanel');
  assert.equal(shotCmd.fullPage, true);
  assert.equal(shotCmd.outputPath, './out.png');

  assert.throws(() => parseArgs(['eval']), /requires a JavaScript expression/);
  assert.throws(() => parseArgs(['storage', 'invalid']), /storage action must be one of/);
  assert.throws(() => parseArgs(['open']), /open command requires/);
  assert.throws(() => parseArgs(['screenshot']), /screenshot command requires/);
});

test('parseArgs parses data, state, and enhanced storage get options', () => {
  const dataSummary = parseArgs(['data', '--json']);
  assert.equal(dataSummary.command, 'data');
  assert.equal(dataSummary.db, null);
  assert.equal(dataSummary.limit, 10);
  assert.equal(dataSummary.maxChars, 4000);

  const dataDrill = parseArgs([
    'data',
    '--db', 'my-db',
    '--store', 'sessions',
    '--limit', '5',
    '--offset', '10',
    '--max-chars', '500',
    '--out', '/tmp/dump.json',
    '--json',
  ]);
  assert.equal(dataDrill.db, 'my-db');
  assert.equal(dataDrill.store, 'sessions');
  assert.equal(dataDrill.limit, 5);
  assert.equal(dataDrill.offset, 10);
  assert.equal(dataDrill.maxChars, 500);
  assert.equal(dataDrill.out, '/tmp/dump.json');

  assert.throws(() => parseArgs(['data', '--store', 'only-store']), /--store requires --db/);
  assert.throws(() => parseArgs(['data', '--db', 'd', '--key', '1']), /--key requires both --db and --store/);

  const stateCmd = parseArgs([
    'state',
    '--target', 'sidepanel',
    '--selector', '#root >>> .panel',
    '--max-text', '500',
    '--max-elements', '20',
    '--no-shadow',
    '--out', '/tmp/state.json',
    '--json',
  ]);
  assert.equal(stateCmd.command, 'state');
  assert.equal(stateCmd.target, 'sidepanel');
  assert.equal(stateCmd.selector, '#root >>> .panel');
  assert.equal(stateCmd.maxText, 500);
  assert.equal(stateCmd.maxElements, 20);
  assert.equal(stateCmd.includeShadow, false);
  assert.equal(stateCmd.out, '/tmp/state.json');

  const storageGet = parseArgs(['storage', 'get', 'k1', '--summary', '--max-chars', '300', '--out', '/tmp/s.json', '--json']);
  assert.equal(storageGet.command, 'storage');
  assert.equal(storageGet.storageAction, 'get');
  assert.equal(storageGet.summary, true);
  assert.equal(storageGet.maxChars, 300);
  assert.equal(storageGet.out, '/tmp/s.json');

  const helpRoot = parseArgs(['help']);
  assert.equal(helpRoot.help, true);
  assert.equal(helpRoot.command, 'watch');

  const helpData = parseArgs(['help', 'data']);
  assert.equal(helpData.help, true);
  assert.equal(helpData.command, 'data');

  assert.throws(() => parseArgs(['help', 'nonexistent']), UsageError);
});
