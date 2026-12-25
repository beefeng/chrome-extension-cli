import { UsageError } from '../utils/errors.js';
import {
  DEFAULT_ATTACH_ENDPOINT,
  DEFAULT_CHECK_WAIT_MS,
  DEFAULT_DATA_LIMIT,
  DEFAULT_DATA_MAX_CHARS,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_EVAL_TIMEOUT_MS,
  DEFAULT_LOGS_DURATION_MS,
  DEFAULT_RELOAD_WAIT_MS,
  DEFAULT_STATE_MAX_ELEMENTS,
  DEFAULT_STATE_MAX_TEXT,
  HELP_TEXT,
  SUBCOMMAND_HELP,
} from './help.js';

export { DEFAULT_DEBOUNCE_MS, HELP_TEXT, SUBCOMMAND_HELP };

export const SUBCOMMANDS = new Set([
  'help',
  'watch',
  'check',
  'status',
  'reload',
  'logs',
  'eval',
  'storage',
  'data',
  'state',
  'open',
  'action',
  'screenshot',
]);

function looksLikeEndpoint(value) {
  return /^\d+$/.test(value) ||
    /^(?:https?|wss?):\/\//i.test(value) ||
    /^[^\s/:]+:\d+$/.test(value);
}

function parseNonNegativeInt(rawValue, flagName, unitLabel = '') {
  if (!/^\d+$/.test(rawValue)) {
    const suffix = unitLabel ? ` (${unitLabel})` : '';
    throw new UsageError(`${flagName} must be a non-negative integer${suffix}, received: ${rawValue}`);
  }
  const value = Number(rawValue);
  if (!Number.isSafeInteger(value)) {
    throw new UsageError(`${flagName} value is too large: ${rawValue}`);
  }
  return value;
}

function parsePort(rawValue, flagName = '--port') {
  if (!/^\d+$/.test(rawValue)) {
    throw new UsageError(`${flagName} must be an integer between 0 and 65535, received: ${rawValue}`);
  }
  const value = Number(rawValue);
  if (value < 0 || value > 65535) {
    throw new UsageError(`${flagName} is out of range (0-65535): ${rawValue}`);
  }
  return value;
}

function splitFlag(arg) {
  const equalsIndex = arg.indexOf('=');
  if (equalsIndex === -1) {
    return { flag: arg, inlineValue: undefined };
  }
  return { flag: arg.slice(0, equalsIndex), inlineValue: arg.slice(equalsIndex + 1) };
}

function createValueReader(argv, state) {
  return (flag, inlineValue) => {
    if (inlineValue !== undefined) {
      if (inlineValue === '') {
        throw new UsageError(`${flag} requires a value`);
      }
      return inlineValue;
    }
    const next = argv[state.index + 1];
    if (next === undefined || next.startsWith('-')) {
      throw new UsageError(`${flag} requires a value`);
    }
    state.index += 1;
    return next;
  };
}

function readOptionalAttach(argv, state, inlineValue) {
  if (inlineValue !== undefined) {
    if (inlineValue === '') {
      throw new UsageError('--attach requires a port or URL');
    }
    return inlineValue;
  }
  if (looksLikeEndpoint(argv[state.index + 1] ?? '')) {
    state.index += 1;
    return argv[state.index];
  }
  return DEFAULT_ATTACH_ENDPOINT;
}

function readOptionalReloadTabs(argv, state, inlineValue) {
  if (inlineValue !== undefined) {
    if (inlineValue === '') {
      throw new UsageError('--reload-tabs cannot be empty');
    }
    return inlineValue;
  }
  const next = argv[state.index + 1];
  if (next !== undefined && !next.startsWith('-') && (next === 'auto' || next === 'all' || next.includes('://') || next.includes('*') || next.includes(','))) {
    state.index += 1;
    return next;
  }
  return 'auto';
}

function parseWatchArgs(argv) {
  const options = {
    command: 'watch',
    dir: null,
    attach: null,
    chrome: null,
    profile: null,
    fresh: false,
    headless: false,
    port: 0,
    urls: [],
    reloadTabs: null,
    logs: false,
    includePages: false,
    json: false,
    debounceMs: DEFAULT_DEBOUNCE_MS,
    help: false,
    version: false,
  };

  let positionalOnly = false;
  const state = { index: 0 };
  const requireValue = createValueReader(argv, state);

  for (state.index = 0; state.index < argv.length; state.index += 1) {
    const arg = argv[state.index];

    if (positionalOnly || !arg.startsWith('-') || arg === '-') {
      if (options.dir !== null) {
        throw new UsageError(`Only one extension directory may be specified; unexpected argument: ${arg}`);
      }
      options.dir = arg;
      continue;
    }

    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      options.version = true;
      continue;
    }
    if (arg === '--fresh') {
      options.fresh = true;
      continue;
    }
    if (arg === '--headless') {
      options.headless = true;
      continue;
    }
    if (arg === '--logs') {
      options.logs = true;
      continue;
    }
    if (arg === '--include-pages') {
      options.includePages = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }

    const { flag, inlineValue } = splitFlag(arg);
    switch (flag) {
      case '--chrome':
        options.chrome = requireValue(flag, inlineValue);
        break;
      case '--profile':
        options.profile = requireValue(flag, inlineValue);
        break;
      case '--debounce':
        options.debounceMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--debounce', 'ms');
        break;
      case '--port':
        options.port = parsePort(requireValue(flag, inlineValue), '--port');
        break;
      case '--url':
        options.urls.push(requireValue(flag, inlineValue));
        break;
      case '--reload-tabs':
        options.reloadTabs = readOptionalReloadTabs(argv, state, inlineValue);
        break;
      case '--attach':
        options.attach = readOptionalAttach(argv, state, inlineValue);
        break;
      default:
        throw new UsageError(`Unknown option: ${arg}`);
    }
  }

  if (options.help || options.version) {
    return options;
  }

  if (options.fresh && options.profile) {
    throw new UsageError('--fresh and --profile cannot be used together');
  }

  if (options.attach !== null) {
    const conflicts = ['chrome', 'profile', 'fresh', 'headless'].filter((key) => Boolean(options[key]));
    if (options.port) {
      conflicts.push('port');
    }
    if (conflicts.length > 0) {
      throw new UsageError(`--attach cannot be used with ${conflicts.map((key) => `--${key}`).join(', ')}`);
    }
  }

  if (!options.dir) {
    throw new UsageError('Missing extension directory');
  }

  return options;
}

function parseCheckArgs(argv) {
  const options = {
    command: 'check',
    dir: null,
    attach: null,
    chrome: null,
    profile: null,
    headless: true,
    urls: [],
    openPages: [],
    triggerAction: false,
    evalExpression: null,
    target: 'sw',
    waitMs: DEFAULT_CHECK_WAIT_MS,
    failOnConsoleError: true,
    json: false,
    help: false,
    version: false,
  };

  let positionalOnly = false;
  const state = { index: 0 };
  const requireValue = createValueReader(argv, state);

  for (state.index = 0; state.index < argv.length; state.index += 1) {
    const arg = argv[state.index];

    if (positionalOnly || !arg.startsWith('-') || arg === '-') {
      if (options.dir !== null) {
        throw new UsageError(`Only one extension directory may be specified; unexpected argument: ${arg}`);
      }
      options.dir = arg;
      continue;
    }

    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--headed' || arg === '--no-headless') {
      options.headless = false;
      continue;
    }
    if (arg === '--headless') {
      options.headless = true;
      continue;
    }
    if (arg === '--trigger-action') {
      options.triggerAction = true;
      continue;
    }
    if (arg === '--fail-on-console-error') {
      options.failOnConsoleError = true;
      continue;
    }
    if (arg === '--no-fail-on-console-error') {
      options.failOnConsoleError = false;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }

    const { flag, inlineValue } = splitFlag(arg);
    switch (flag) {
      case '--attach':
        options.attach = readOptionalAttach(argv, state, inlineValue);
        break;
      case '--chrome':
        options.chrome = requireValue(flag, inlineValue);
        break;
      case '--profile':
        options.profile = requireValue(flag, inlineValue);
        break;
      case '--url':
        options.urls.push(requireValue(flag, inlineValue));
        break;
      case '--open':
        options.openPages.push(requireValue(flag, inlineValue));
        break;
      case '--eval':
        options.evalExpression = requireValue(flag, inlineValue);
        break;
      case '--target':
        options.target = requireValue(flag, inlineValue);
        break;
      case '--wait':
        options.waitMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--wait', 'ms');
        break;
      default:
        throw new UsageError(`Unknown option: ${arg}`);
    }
  }

  if (options.help) {
    return options;
  }

  if (options.attach !== null) {
    const conflicts = ['chrome', 'profile'].filter((key) => Boolean(options[key]));
    if (conflicts.length > 0) {
      throw new UsageError(`--attach cannot be used with ${conflicts.map((key) => `--${key}`).join(', ')}`);
    }
  }

  if (!options.dir) {
    throw new UsageError('check command requires an extension directory');
  }

  return options;
}

function parseImperativeSubcommand(command, argv) {
  const options = {
    command,
    attach: null,
    profile: null,
    dir: null,
    ext: null,
    json: false,
    help: false,
    version: false,
    positionals: [],
    clearErrors: false,
    reloadTabs: null,
    waitMs: command === 'reload' ? DEFAULT_RELOAD_WAIT_MS : 0,
    follow: false,
    durationMs: DEFAULT_LOGS_DURATION_MS,
    includePages: false,
    target: command === 'eval' ? 'sw' : 'active',
    awaitPromise: true,
    timeoutMs: DEFAULT_EVAL_TIMEOUT_MS,
    area: 'local',
    summary: false,
    maxChars: command === 'data' ? DEFAULT_DATA_MAX_CHARS : 0,
    out: null,
    db: null,
    store: null,
    key: null,
    limit: DEFAULT_DATA_LIMIT,
    offset: 0,
    selector: null,
    maxText: DEFAULT_STATE_MAX_TEXT,
    maxElements: DEFAULT_STATE_MAX_ELEMENTS,
    includeShadow: true,
    waitLoad: true,
    fullPage: false,
  };

  let positionalOnly = false;
  const state = { index: 0 };
  const requireValue = createValueReader(argv, state);

  for (state.index = 0; state.index < argv.length; state.index += 1) {
    const arg = argv[state.index];

    if (positionalOnly || !arg.startsWith('-') || arg === '-') {
      options.positionals.push(arg);
      continue;
    }

    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--clear-errors' && (command === 'status' || command === 'logs')) {
      options.clearErrors = true;
      continue;
    }
    if ((arg === '-f' || arg === '--follow') && command === 'logs') {
      options.follow = true;
      continue;
    }
    if (arg === '--include-pages' && command === 'logs') {
      options.includePages = true;
      continue;
    }
    if (arg === '--no-await' && command === 'eval') {
      options.awaitPromise = false;
      continue;
    }
    if (arg === '--no-wait' && command === 'open') {
      options.waitLoad = false;
      continue;
    }
    if (arg === '--full-page' && command === 'screenshot') {
      options.fullPage = true;
      continue;
    }
    if (arg === '--summary' && command === 'storage') {
      options.summary = true;
      continue;
    }
    if (arg === '--no-shadow' && command === 'state') {
      options.includeShadow = false;
      continue;
    }

    const { flag, inlineValue } = splitFlag(arg);
    switch (flag) {
      case '--attach':
        options.attach = readOptionalAttach(argv, state, inlineValue);
        break;
      case '--profile':
        options.profile = requireValue(flag, inlineValue);
        break;
      case '--dir':
        options.dir = requireValue(flag, inlineValue);
        break;
      case '--ext':
        options.ext = requireValue(flag, inlineValue);
        break;
      case '--reload-tabs':
        if (command !== 'reload') throw new UsageError(`Unknown option: ${arg}`);
        options.reloadTabs = readOptionalReloadTabs(argv, state, inlineValue);
        break;
      case '--wait':
        if (command !== 'reload') throw new UsageError(`Unknown option: ${arg}`);
        options.waitMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--wait', 'ms');
        break;
      case '--duration':
        if (command !== 'logs') throw new UsageError(`Unknown option: ${arg}`);
        options.durationMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--duration', 'ms');
        break;
      case '--target':
        if (!['eval', 'action', 'screenshot', 'state'].includes(command)) throw new UsageError(`Unknown option: ${arg}`);
        options.target = requireValue(flag, inlineValue);
        break;
      case '--timeout':
        if (command !== 'eval') throw new UsageError(`Unknown option: ${arg}`);
        options.timeoutMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--timeout', 'ms');
        break;
      case '--area':
        if (command !== 'storage') throw new UsageError(`Unknown option: ${arg}`);
        options.area = requireValue(flag, inlineValue);
        break;
      case '--max-chars':
        if (!['storage', 'data'].includes(command)) throw new UsageError(`Unknown option: ${arg}`);
        options.maxChars = parseNonNegativeInt(requireValue(flag, inlineValue), '--max-chars');
        break;
      case '--out':
        if (!['storage', 'data', 'state'].includes(command)) throw new UsageError(`Unknown option: ${arg}`);
        options.out = requireValue(flag, inlineValue);
        break;
      case '--db':
        if (command !== 'data') throw new UsageError(`Unknown option: ${arg}`);
        options.db = requireValue(flag, inlineValue);
        break;
      case '--store':
        if (command !== 'data') throw new UsageError(`Unknown option: ${arg}`);
        options.store = requireValue(flag, inlineValue);
        break;
      case '--key':
        if (command !== 'data') throw new UsageError(`Unknown option: ${arg}`);
        options.key = requireValue(flag, inlineValue);
        break;
      case '--limit':
        if (command !== 'data') throw new UsageError(`Unknown option: ${arg}`);
        options.limit = parseNonNegativeInt(requireValue(flag, inlineValue), '--limit');
        if (options.limit < 1) {
          throw new UsageError('--limit must be a positive integer');
        }
        break;
      case '--offset':
        if (command !== 'data') throw new UsageError(`Unknown option: ${arg}`);
        options.offset = parseNonNegativeInt(requireValue(flag, inlineValue), '--offset');
        break;
      case '--selector':
        if (command !== 'state') throw new UsageError(`Unknown option: ${arg}`);
        options.selector = requireValue(flag, inlineValue);
        break;
      case '--max-text':
        if (command !== 'state') throw new UsageError(`Unknown option: ${arg}`);
        options.maxText = parseNonNegativeInt(requireValue(flag, inlineValue), '--max-text');
        break;
      case '--max-elements':
        if (command !== 'state') throw new UsageError(`Unknown option: ${arg}`);
        options.maxElements = parseNonNegativeInt(requireValue(flag, inlineValue), '--max-elements');
        break;
      default:
        throw new UsageError(`Unknown option: ${arg}`);
    }
  }

  if (options.help) {
    return options;
  }

  if (options.attach !== null && options.profile) {
    throw new UsageError('--attach and --profile cannot be used together');
  }

  if (['status', 'reload', 'logs', 'action', 'data', 'state'].includes(command)) {
    if (options.positionals.length > 1) {
      throw new UsageError(`${command} accepts at most one extension directory; unexpected argument: ${options.positionals[1]}`);
    }
    if (options.positionals.length === 1) {
      if (options.dir) {
        throw new UsageError('Cannot specify extension directory via both --dir and a positional argument');
      }
      options.dir = options.positionals[0];
    }
    if (command === 'data') {
      if (options.store && !options.db) {
        throw new UsageError('--store requires --db <name>');
      }
      if (options.key !== null && (!options.db || !options.store)) {
        throw new UsageError('--key requires both --db and --store');
      }
    }
  } else if (command === 'eval') {
    if (options.positionals.length === 0) {
      throw new UsageError('eval command requires a JavaScript expression');
    }
    options.expression = options.positionals.join(' ');
  } else if (command === 'open') {
    if (options.positionals.length !== 1) {
      throw new UsageError('open command requires exactly one URL or extension path');
    }
    options.url = options.positionals[0];
  } else if (command === 'screenshot') {
    if (options.positionals.length !== 1) {
      throw new UsageError('screenshot command requires exactly one output PNG file path');
    }
    options.outputPath = options.positionals[0];
  } else if (command === 'storage') {
    const [action, ...rest] = options.positionals;
    if (!action || !['get', 'set', 'remove', 'clear'].includes(action)) {
      throw new UsageError('storage action must be one of: get, set, remove, clear');
    }
    options.storageAction = action;
    options.storageArgs = rest;
    if (action === 'set' && rest.length !== 1 && rest.length !== 2) {
      throw new UsageError('Usage: storage set <json-object> or storage set <key> <value>');
    }
    if (action === 'remove' && rest.length === 0) {
      throw new UsageError('storage remove requires at least one key');
    }
    if (action === 'clear' && rest.length > 0) {
      throw new UsageError('storage clear does not accept positional arguments');
    }
  }

  return options;
}

export function parseArgs(argv) {
  const first = argv[0];
  if (first === 'help') {
    const topic = argv[1];
    if (topic && !SUBCOMMAND_HELP[topic]) {
      throw new UsageError(`Unknown subcommand: ${topic}`);
    }
    return {
      command: topic || 'watch',
      help: true,
      version: false,
      json: false,
    };
  }
  if (first && SUBCOMMANDS.has(first)) {
    const rest = argv.slice(1);
    if (first === 'watch') {
      return parseWatchArgs(rest);
    }
    if (first === 'check') {
      return parseCheckArgs(rest);
    }
    return parseImperativeSubcommand(first, rest);
  }
  return parseWatchArgs(argv);
}
