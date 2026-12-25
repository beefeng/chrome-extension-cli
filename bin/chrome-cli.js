#!/usr/bin/env node

import { main } from '../src/cli.js';
import { EXIT_CODES, errorMessage } from '../src/utils/errors.js';

const major = Number(process.versions.node.split('.')[0]);
if (Number.isFinite(major) && major < 22) {
  console.error(`错误：chrome-cli 需要 Node.js >= 22，当前版本为 v${process.versions.node}。`);
  process.exit(EXIT_CODES.ERROR);
}

// Gracefully exit on broken pipes (e.g. `chrome-cli status --json | head -n 5`)
process.stdout.on('error', (error) => {
  if (error?.code === 'EPIPE') {
    process.exit(EXIT_CODES.OK);
  }
});

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(`错误：${errorMessage(error)}`);
  process.exitCode = EXIT_CODES.ERROR;
}
