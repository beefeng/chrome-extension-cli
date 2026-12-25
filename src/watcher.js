import fs from 'node:fs';
import path from 'node:path';
import { diffSnapshots, isIgnoredRelativePath, scanExtension } from './snapshot.js';

export class ExtensionWatcher {
  constructor(rootDir, {
    debounceMs = 200,
    baseline = null,
    onChange,
    onError,
    onFallback,
    pollIntervalMs = 250,
    watchImpl = fs.watch,
  } = {}) {
    this.rootDir = rootDir;
    this.debounceMs = debounceMs;
    this.baseline = baseline;
    this.onChange = onChange;
    this.onError = onError;
    this.onFallback = onFallback;
    this.pollIntervalMs = pollIntervalMs;
    this.watchImpl = watchImpl;
    this.fsWatcher = null;
    this.pollTimer = null;
    this.timer = null;
    this.scanning = false;
    this.needsRescan = false;
    this.closed = false;
    this.started = false;
  }

  async start() {
    if (this.started) {
      return;
    }
    this.started = true;

    if (!this.baseline) {
      this.baseline = await scanExtension(this.rootDir);
    }

    try {
      const watcher = this.watchImpl(this.rootDir, { recursive: true }, (_eventType, filename) => {
        if (this.closed) {
          return;
        }
        if (filename) {
          const relativePath = path.normalize(String(filename)).replaceAll('\\', '/');
          if (isIgnoredRelativePath(relativePath)) {
            return;
          }
        }
        this.scheduleChangeScan();
      });
      this.fsWatcher = watcher;
      watcher.on('error', (error) => {
        if (this.closed || this.fsWatcher !== watcher) {
          return;
        }
        this.closeFsWatcher();
        this.startPollingFallback(error);
      });
    } catch (error) {
      this.startPollingFallback(error);
    }

    this.scheduleChangeScan(0);
  }

  startPollingFallback(error) {
    if (this.closed || this.pollTimer) {
      return;
    }
    this.onFallback?.(error);
    this.pollTimer = setInterval(() => {
      if (this.closed || this.scanning) {
        return;
      }
      this.flush().catch((error) => this.reportError(error));
    }, Math.max(25, this.pollIntervalMs));
  }

  closeFsWatcher() {
    if (!this.fsWatcher) {
      return;
    }
    try {
      this.fsWatcher.close();
    } catch {
    }
    this.fsWatcher = null;
  }

  scheduleChangeScan(delay = this.debounceMs) {
    if (this.closed) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }

    const effectiveDelay = this.scanning ? 0 : Math.max(0, delay);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch((error) => this.reportError(error));
    }, effectiveDelay);
  }

  async flush() {
    if (this.closed) {
      return;
    }
    if (this.scanning) {
      this.needsRescan = true;
      return;
    }

    this.scanning = true;
    let retry = false;

    try {
      let nextSnapshot;
      try {
        nextSnapshot = await scanExtension(this.rootDir);
      } catch (error) {
        if (!this.closed) {
          this.reportError(error);
          retry = true;
        }
        return;
      }

      if (this.closed) {
        return;
      }

      const diff = diffSnapshots(this.baseline, nextSnapshot);
      if (!diff.changed) {
        return;
      }

      this.baseline = nextSnapshot;

      if (this.onChange) {
        try {
          await this.onChange(diff, nextSnapshot);
        } catch (error) {
          if (!this.closed) {
            this.reportError(error);
          }
        }
      }
    } finally {
      this.scanning = false;
      if (!this.closed && (this.needsRescan || retry)) {
        this.needsRescan = false;
        this.scheduleChangeScan(retry ? Math.max(this.debounceMs, 100) : 0);
      }
    }
  }

  reportError(error) {
    if (this.onError) {
      this.onError(error);
    }
  }

  async close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.closeFsWatcher();
  }
}
