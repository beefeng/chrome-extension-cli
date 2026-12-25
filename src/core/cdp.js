import { CdpError, CliError, errorMessage } from '../utils/errors.js';

function sanitizeWsUrl(value) {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return 'Chrome 调试端点';
  }
}

export class CdpClient {
  constructor(wsUrl, { timeoutMs = 10000 } = {}) {
    this.wsUrl = wsUrl;
    this.displayUrl = sanitizeWsUrl(wsUrl);
    this.defaultTimeoutMs = timeoutMs;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
    this.anyListeners = new Set();
    this.closed = false;
    this._onClose = null;
  }

  on(method, listener) {
    let listeners = this.eventListeners.get(method);
    if (!listeners) {
      listeners = new Set();
      this.eventListeners.set(method, listeners);
    }
    listeners.add(listener);
    return () => this.off(method, listener);
  }

  off(method, listener) {
    const listeners = this.eventListeners.get(method);
    if (!listeners) {
      return;
    }
    listeners.delete(listener);
    if (listeners.size === 0) {
      this.eventListeners.delete(method);
    }
  }

  onAny(listener) {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  get onClose() {
    return this._onClose;
  }

  set onClose(callback) {
    this._onClose = typeof callback === 'function' ? callback : null;
    if (this.closed && this._onClose) {
      queueMicrotask(() => this._onClose?.());
    }
  }

  async connect() {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      return this;
    }
    if (typeof WebSocket === 'undefined') {
      throw new CliError('当前 Node.js 不提供 WebSocket，请升级到 Node.js 22 或更高版本。');
    }

    await new Promise((resolve, reject) => {
      let socket;
      try {
        socket = new WebSocket(this.wsUrl);
      } catch (error) {
        reject(new CliError(`无效的 Chrome 调试地址：${errorMessage(error)}`));
        return;
      }
      this.socket = socket;

      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
        }
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('error', onError);
        socket.removeEventListener('close', onClose);
      };
      const onOpen = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new CliError(`无法连接 Chrome 调试端点：${this.displayUrl}`));
      };
      const onClose = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new CliError(`Chrome 调试连接已关闭：${this.displayUrl}`));
      };

      socket.addEventListener('open', onOpen);
      socket.addEventListener('error', onError);
      socket.addEventListener('close', onClose);
      timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        try {
          socket.close();
        } catch {
        }
        reject(new CliError(`连接 Chrome 调试端点超时：${this.displayUrl}`));
      }, 5000);
    });

    this.socket.addEventListener('message', (event) => this.handleMessage(event));
    this.socket.addEventListener('close', () => this.handleClose());
    this.socket.addEventListener('error', () => {});
    return this;
  }

  handleMessage(event) {
    let message;
    try {
      const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
      message = JSON.parse(text);
    } catch {
      return;
    }

    if (message.id === undefined) {
      if (typeof message.method === 'string') {
        const eventPayload = {
          method: message.method,
          params: message.params ?? {},
          sessionId: message.sessionId ?? null,
        };
        const listeners = this.eventListeners.get(message.method);
        if (listeners) {
          for (const listener of [...listeners]) {
            try {
              listener(eventPayload);
            } catch {
            }
          }
        }
        if (this.anyListeners.size > 0) {
          for (const listener of [...this.anyListeners]) {
            try {
              listener(eventPayload);
            } catch {
            }
          }
        }
      }
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(pending.timer);

    if (message.error) {
      pending.reject(new CdpError(pending.method, message.error.code, message.error.message, message.error.data));
    } else {
      pending.resolve(message.result ?? {});
    }
  }

  handleClose() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rejectPending(new CliError('Chrome 调试连接已关闭'));
    this._onClose?.();
  }

  send(method, params = {}, { sessionId, timeoutMs = this.defaultTimeoutMs } = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.closed) {
      return Promise.reject(new CliError(`Chrome 调试连接未打开：${this.displayUrl}`));
    }

    const id = this.nextId;
    this.nextId += 1;
    const payload = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CliError(`Chrome 调试请求超时：${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.socket.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new CliError(`向 Chrome 发送调试请求失败：${errorMessage(error)}`, { cause: error }));
      }
    });
  }

  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rejectPending(new CliError('Chrome 调试连接已关闭'));
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
      }
      this.socket = null;
    }
  }
}
