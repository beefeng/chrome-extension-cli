# `crx-cli` Command & Schema Reference

Read this reference when exact flags, target selectors, or JSON output fields are needed. (`crx-cli` is the short alias for `chrome-extension-cli` from `@beefeng/chrome-extension-cli`.)

## Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success (for `check`, extension loaded cleanly with zero errors and passing `--eval`) |
| `1` | Runtime error, CDP/Chrome failure, `check` failure, or `eval` uncaught exception |
| `2` | Invalid CLI arguments (`USAGE_ERROR`; when `--json` is present, stdout receives `{"ok":false,"code":"USAGE_ERROR","error":"..."}`) |
| `130` | Interrupted by repeated `SIGINT`/`SIGTERM` |

## Session Discovery Order

For imperative subcommands (`status`, `reload`, `logs`, `eval`, `storage`, `data`, `state`, `open`, `action`, `screenshot`), Chrome is resolved in order:

1. `--attach <port|host:port|http://...|ws://...>`
2. `--profile <dir>` (reads `<dir>/DevToolsActivePort`)
3. Positional or `--dir <extDir>` matched against active sessions in `~/.chrome-extension-cli/sessions/` or its default managed profile
4. Single active session auto-discovered in `~/.chrome-extension-cli/sessions/` or `~/.chrome-extension-cli/profiles/*/DevToolsActivePort`
5. Fallback probe of `127.0.0.1:9222`

Override state directory via `CHROME_EXTENSION_CLI_HOME=<dir>` (useful for isolated test runs).

## Subcommands Reference

### `watch` (default command)

```bash
crx-cli [watch] [options] <extDir>
```

Options:
- `--attach [endpoint]`: Attach to existing Chrome (default `9222`); conflicts with `--chrome`, `--profile`, `--fresh`, `--headless`, `--port`
- `--chrome <path>`: Chrome/Chromium executable (or `CHROME_PATH` env var)
- `--profile <dir>`: Dedicated user data dir (never Chrome's default profile)
- `--fresh`: Ephemeral temp profile deleted on exit
- `--headless`: Run `--headless=new`
- `--port <0-65535>`: Pin remote debugging port (default `0` random)
- `--url <url>`: Repeatable URL to open after extension loads
- `--reload-tabs [auto|all|<pattern>]`: Auto-reload matching web tabs after extension reload (`auto` uses `manifest.json` `content_scripts[].matches`)
- `--logs`: Stream extension console/exception logs
- `--include-pages`: Also capture non-extension web page console/exceptions with `--logs`
- `--debounce <ms>`: File change debounce (default `200`)
- `--json`: Emit NDJSON events (`ready`, `change`, `reloaded`, `reload_error`, `log`, `watch_error`, `watch_fallback`, `chrome_exited`, `disconnected`, `error`)

### `check`

```bash
crx-cli check [options] <extDir>
```

Options:
- `--attach [endpoint]`, `--chrome <path>`, `--profile <dir>`
- `--headed` / `--headless` (default headless)
- `--url <url>` (repeatable), `--open <relPath>` (repeatable)
- `--trigger-action`: Click extension toolbar action on the first opened web tab
- `--eval <expr>` + `--target <selector>` (default `sw`): Fails if throws or strictly returns `false`
- `--wait <ms>`: Observation window (default `1500`)
- `--no-fail-on-console-error`: Ignore extension `console.error` (still fails on `manifestErrors`, `runtimeErrors`, uncaught exceptions)
- `--json`: Outputs `{ ok, reasons, extension, targets, manifestErrors, runtimeErrors, runtimeWarnings, installWarnings, logs, eval }`

### `status`

```bash
crx-cli status [--attach ...] [--profile ...] [--ext <id>] [--clear-errors] [--json] [extDir]
```

JSON fields: `browser`, `extension` (`id`, `name`, `version`, `state`, `enabled`, `views`, `manifestErrors`, `runtimeErrors`, `runtimeWarnings`, `installWarnings`), `targets` (`serviceWorkers`, `extensionPages`, `webPages`), `clearedErrors`.

### `reload`

```bash
crx-cli reload [--reload-tabs [auto|all|<pattern>]] [--wait <ms>] [--json] [extDir]
```

Triggers `developerPrivate.reload`, optionally reloads matching tabs, waits `--wait` ms (default `300`), and returns `{ ok, durationMs, extension, reloadedTabs, serviceWorkers, manifestErrors, runtimeErrors, runtimeWarnings }`.

### `logs`

```bash
crx-cli logs [-f|--follow] [--duration <ms>] [--include-pages] [--clear-errors] [--json] [extDir]
```

- Non-follow (default `--duration 2000`): collects live logs for duration + returns current `manifestErrors` / `runtimeErrors` / `logs`.
- `-f` / `--follow`: streams until `SIGINT`/`SIGTERM` (NDJSON when `--json`).

### `eval`

```bash
crx-cli eval [--target <selector>] [--no-await] [--timeout <ms>] [--dir <extDir>] [--ext <id>] [--json] <expression>
```

- Auto-wakes sleeping MV3 SW when `--target sw`.
- Supports top-level `await` automatically.
- JSON fields: `{ target, ok, type, subtype, value, description, exception }`.

### `storage`

```bash
crx-cli storage get [key...] [--area local|sync|session|managed] [--summary] [--max-chars <n>] [--out <file>] [--json]
crx-cli storage set <jsonObject> [--area ...] [--json]
crx-cli storage set <key> <value> [--area ...] [--json]
crx-cli storage remove <key...> [--area ...] [--json]
crx-cli storage clear [--area ...] [--json]
```

Auto-wakes sleeping MV3 SW. Uses CDP `Extensions.*StorageItems` on the extension target session with automatic fallback to `chrome.storage[area]`.

### `data`

```bash
# Layer 1: Lightweight summary (default)
crx-cli data [--out <file>] [--json] [extDir]

# Layer 2: IndexedDB drill-down
crx-cli data --db <dbName> [--store <storeName>] [--key <key>] [--limit 10] [--offset 0] [--max-chars 4000] [--out <file>] [--json]
```

- Summary returns `{ mode: "summary", extension, context: { type, url, wokenServiceWorker }, storage: { local, sync, session, managed }, indexedDB: { supported, databases }, runtime: { alarms, permissions, tabsCount } }`.
- Store drill-down returns `{ mode: "indexeddb-store", db, store, totalCount, offset, limit, hasMore, items }`.
- Record drill-down returns `{ mode: "indexeddb-record", db, store, key, found, value, truncated, originalBytes }`.

### `state`

```bash
crx-cli state [--target <selector>] [--selector <css>] [--max-text 2000] [--max-elements 80] [--no-shadow] [--out <file>] [--json] [extDir]
```

JSON fields:
- `target`: `{ targetId, type, url, title }`
- `page`: `{ url, title, readyState, visibilityState, viewport, activeElement }`
- `scope`: `{ selector, resolvedSelector, includeShadow, matched }`
- `shadowHosts`: open Shadow DOM hosts found in scope (`selector`, `tag`, `id`, `childCount`, `textPreview`)
- `text`, `textLength`, `textTruncated`
- `interactiveElements`, `totalInteractiveCount`, `elementsTruncated` (each with `tag`, `role`, `type`, `id`, `name`, `text`, `value` [passwords masked as `"***"`], `checked`, `disabled`, `inShadow`, `selector`, `rect`)
- `webStorage`: `{ localStorage, sessionStorage }` (key/bytes/preview index only)

### `open`, `action`, `screenshot`

```bash
crx-cli open [--no-wait] [--json] <url-or-ext-rel-path>
crx-cli action [--target <active|targetId|url-substr>] [--json] [extDir]
crx-cli screenshot [--target <active|options|sidepanel|popup|url-substr>] [--full-page] [--json] <output.png>
```

- `open`: relative paths (e.g. `sidepanel.html`) expand to `chrome-extension://<id>/<path>`.
- `action`: resolves the matching `tab` target ID automatically before calling `Extensions.triggerAction`.
- `screenshot`: writes a PNG file and returns `{ ok, target, outputPath, bytes }`.
