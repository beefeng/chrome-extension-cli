export class CliError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'CliError';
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
