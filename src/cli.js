import fsp from 'node:fs/promises';
import { HELP_TEXT, parseArgs, SUBCOMMAND_HELP } from './cli/args.js';
import { writeJson } from './cli/output.js';
import { runCheckCommand } from './commands/check.js';
import { runDataCommand, runStateCommand } from './commands/data-state.js';
import { runLogsCommand, runReloadCommand, runStatusCommand } from './commands/inspect.js';
import { runActionCommand, runEvalCommand, runOpenCommand, runScreenshotCommand } from './commands/interact.js';
import { runStorageCommand } from './commands/storage.js';
import { runWatchCommand } from './commands/watch.js';
import { CliError, EXIT_CODES, errorMessage } from './utils/errors.js';

const COMMAND_HANDLERS = {
  watch: runWatchCommand,
  check: runCheckCommand,
  status: runStatusCommand,
  reload: runReloadCommand,
  logs: runLogsCommand,
  eval: runEvalCommand,
  storage: runStorageCommand,
  data: runDataCommand,
  state: runStateCommand,
  open: runOpenCommand,
  action: runActionCommand,
  screenshot: runScreenshotCommand,
};

export async function readVersion() {
  try {
    const source = await fsp.readFile(new URL('../package.json', import.meta.url), 'utf8');
    return JSON.parse(source).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export async function main(argv = process.argv.slice(2)) {
  const wantsJson = argv.includes('--json');

  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    const message = errorMessage(error);
    if (wantsJson) {
      writeJson({ ok: false, code: error?.code || 'USAGE_ERROR', error: message });
    } else {
      console.error(`Error: ${message}\nRun \`chrome-extension-cli --help\` for usage.`);
    }
    return error?.exitCode ?? EXIT_CODES.USAGE;
  }

  if (options.help) {
    const text = SUBCOMMAND_HELP[options.command] || HELP_TEXT;
    process.stdout.write(`${text}\n`);
    return EXIT_CODES.OK;
  }
  if (options.version) {
    process.stdout.write(`chrome-extension-cli ${await readVersion()}\n`);
    return EXIT_CODES.OK;
  }

  const handler = COMMAND_HANDLERS[options.command];
  if (!handler) {
    const message = `Unknown subcommand: ${options.command}`;
    if (options.json) {
      writeJson({ ok: false, code: 'USAGE_ERROR', error: message });
    } else {
      console.error(`Error: ${message}`);
    }
    return EXIT_CODES.USAGE;
  }

  if (options.command === 'watch') {
    return handler(options);
  }

  try {
    return await handler(options);
  } catch (error) {
    const message = errorMessage(error);
    if (options.json) {
      writeJson({
        ok: false,
        code: error instanceof CliError ? error.code : 'RUNTIME_ERROR',
        error: message,
      });
    } else {
      console.error(`Error: ${message}`);
    }
    return error instanceof CliError ? error.exitCode : EXIT_CODES.ERROR;
  }
}
