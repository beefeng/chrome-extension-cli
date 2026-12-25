export const EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  INTERRUPTED: 130,
});

export class CliError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'CliError';
    this.exitCode = options?.exitCode ?? EXIT_CODES.ERROR;
    this.code = options?.code ?? 'CLI_ERROR';
  }
}

export class UsageError extends CliError {
  constructor(message, options) {
    super(message, { ...options, exitCode: EXIT_CODES.USAGE, code: 'USAGE_ERROR' });
    this.name = 'UsageError';
  }
}

export class CdpError extends Error {
  constructor(method, code, message, data) {
    super(`${method} failed${code != null ? ` (${code})` : ''}: ${message}`);
    this.name = 'CdpError';
    this.method = method;
    this.code = code;
    this.detail = message;
    this.data = data;
  }
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export function isMethodNotFound(error) {
  return error instanceof CdpError &&
    (error.code === -32601 || /wasn't found|not found|not available/i.test(error.detail ?? ''));
}
