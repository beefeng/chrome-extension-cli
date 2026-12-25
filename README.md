# chrome-extension-cli

Zero-dependency CLI for loading, hot-reloading, inspecting, and self-testing unpacked Chrome extensions—built for AI Agents and developers.

[![Release](https://img.shields.io/github/v/release/beefeng/chrome-extension-cli?style=flat-square)](https://github.com/beefeng/chrome-extension-cli/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/beefeng/chrome-extension-cli/ci.yml?style=flat-square&label=CI)](https://github.com/beefeng/chrome-extension-cli/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
[![npm downloads](https://img.shields.io/npm/dm/%40beefeng%2Fchrome-extension-cli?style=flat-square)](https://www.npmjs.com/package/@beefeng/chrome-extension-cli)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen?style=flat-square)](https://nodejs.org/)

![chrome-extension-cli terminal demo](./docs/demo-terminal.png)

<!-- Optional animated demo placeholder (GIF / VHS / asciinema):
![chrome-extension-cli animated demo](./docs/demo.gif)
-->

## Features

- **Works on modern Chrome (137+)**: Loads unpacked extensions via CDP `Extensions.loadUnpacked` and reloads via `chrome.developerPrivate.reload`—unaffected by Chrome's removal of `--load-extension`.
- **Content-hashed hot reload + tab refresh**: Watches directories by SHA-256 content diff (ignoring metadata-only touches and temp files), falls back to polling when `fs.watch` is unavailable, and refreshes matching content-script tabs via `--reload-tabs`.
- **One-shot headless smoke checks**: `check` boots an ephemeral headless Chrome, loads your extension, opens test URLs or extension pages, triggers toolbar actions, captures manifest/runtime/console errors, evaluates JS assertions, and exits `0` or `1` for CI.
- **Progressive inspection with MV3 Service Worker auto-wake**: `data`, `state`, `storage`, `eval`, `logs`, `action`, and `screenshot` auto-discover running sessions, silently wake idle MV3 Service Workers via CDP, and return bounded summaries first (`--summary`, `--max-chars`, `--selector`, `--out`) so large caches or host DOMs never flood terminal or LLM context.
- **Zero runtime dependencies**: Pure Node.js 22+ ESM using built-in `WebSocket`, `fetch`, and `node:test`.

---

## 1. Use with AI Agents

The recommended way to use this tool is through its bundled **Agent Skill** ([`skills/chrome-extension-cli/SKILL.md`](./skills/chrome-extension-cli/SKILL.md)), designed for Codex, Claude Code, Antigravity, Cursor, and other skill-enabled coding agents.

### Install the Skill

Using [Skills CLI](https://skills.sh):

```bash
npx skills add beefeng/chrome-extension-cli
```

### Use In Agents

- **Automatic activation**: Once installed, the skill activates automatically whenever you ask your agent to load, debug, inspect, or test a Chrome extension.
- **Manual invocation**: You can also invoke it explicitly by referencing the `chrome-extension-cli` skill in your prompt (for example, `Use chrome-extension-cli to check ./dist`).
- **First-time setup**: On first use, if `crx-cli` is not installed yet, the agent will prompt you to install `@beefeng/chrome-extension-cli` before proceeding.

---

## 2. Use with CLI

Use `crx-cli` (or the full binary name `chrome-extension-cli`) directly from your terminal or CI pipelines.

Requires **Node.js >= 22** and **Chrome** or **Chromium**.

### Installation

#### npm (Recommended)

```bash
npm install --global @beefeng/chrome-extension-cli
```

Installing globally registers both **`crx-cli`** (short alias) and **`chrome-extension-cli`**.

#### Run without installing (`npx`)

```bash
npx @beefeng/chrome-extension-cli ./dist
```

#### From source

```bash
git clone https://github.com/beefeng/chrome-extension-cli.git
cd chrome-extension-cli
npm install --global .
```

### Quick Start

#### Watch for changes and stream logs

```bash
crx-cli ./dist --logs --reload-tabs
```

```text
Loaded extension: Demo Extension v1.2.0 (bklfmfldjgichgijbnlkhopbddicfndp)
Extension dir:    ~/workspace/my-ext/dist
Chrome:           Chrome/159.0.0.0
Mode:             launch
Debug endpoint:   127.0.0.1:57146
Profile dir:      ~/.chrome-extension-cli/profiles/dist-f428466e
Auto-reload tabs: auto
Log stream:       enabled
Watching:         10 files for content changes (Ctrl+C to stop)
[08:11:05] [sw] [LOG] Demo Extension ready
[08:11:18] Content changed: background.js
[08:11:18] Reloaded: Demo Extension (reloaded 1 tab)
```

#### Run a one-shot headless smoke test

```bash
crx-cli check ./dist --open options.html --eval 'await chrome.storage.local.get()'
```

```text
PASS — Demo Extension v1.2.0 (bklfmfldjgichgijbnlkhopbddicfndp)
State: ENABLED | Service Workers: 1 | Extension pages: 1
Captured logs (1):
  [08:11:05] [sw] [LOG] Demo Extension ready
--eval (ok): {"syncEnabled":true,"theme":"dark"}
```

### Usage

```text
crx-cli [command] [flags]
# or full name:
chrome-extension-cli [command] [flags]
```

Run `crx-cli help [command]` or `crx-cli <command> --help` for full subcommand help.

#### Subcommands

| Command | Description |
| --- | --- |
| `watch <ext-dir>` *(default)* | Launch or attach to Chrome, load extension, and auto-reload on file content changes |
| `check <ext-dir>` | One-shot headless smoke test (load, open pages, collect logs/errors, optional `--eval` assertion) |
| `status [ext-dir]` | Show extension status, active targets (SW, extension pages, web tabs), and recorded errors |
| `reload [ext-dir]` | Manually reload the extension on a running Chrome and report post-reload errors |
| `logs [ext-dir]` | Collect (`--duration`) or stream (`-f`) console logs and uncaught exceptions |
| `eval <expression>` | Evaluate JavaScript in a Service Worker, extension page, or web tab (supports top-level `await`) |
| `storage <action> [args]` | Read or mutate `chrome.storage` (`get`, `set`, `remove`, `clear`) |
| `data [ext-dir]` | Progressively inspect extension data (lightweight storage/IndexedDB summary + paginated drill-down) |
| `state [ext-dir]` | Capture structured page state (visible text, interactive controls, Shadow DOM hosts, webStorage index) |
| `open <url\|ext-path>` | Open a web URL or relative extension page (e.g. `sidepanel.html`) in running Chrome |
| `action [ext-dir]` | Trigger the extension toolbar icon on a tab (`Extensions.triggerAction`) |
| `screenshot <out.png>` | Capture a PNG screenshot of an extension page or web tab |
| `help [command]` | Print global or subcommand help |

#### Watch Flags (`crx-cli [watch] <ext-dir>`)

| Option | Alias | Default | Description |
| --- | --- | --- | --- |
| `--attach [port\|url]` | — | `9222` (when flag set) | Attach to an existing Chrome with remote debugging enabled |
| `--chrome <path>` | — | auto-detect | Path to Chrome/Chromium executable |
| `--profile <dir>` | — | `~/.chrome-extension-cli/profiles/<name>-<hash>` | Dedicated Chrome user data directory (never Chrome's default profile) |
| `--fresh` | — | `false` | Launch Chrome with a temporary profile and delete it on exit |
| `--headless` | — | `false` | Launch Chrome with `--headless=new` |
| `--port <port>` | — | `0` (random) | Pin remote debugging port when launching Chrome |
| `--url <url>` | — | `[]` | Open URL(s) on startup (repeatable) |
| `--reload-tabs [rule]` | — | disabled (`auto` when set) | Reload matching web tabs after reload (`auto`, `all`, or URL/match pattern) |
| `--logs` | — | `false` | Stream extension console logs and uncaught exceptions |
| `--include-pages` | — | `false` | Include non-extension web page logs when `--logs` is enabled |
| `--debounce <ms>` | — | `200` | File change debounce delay in milliseconds |
| `--json` | — | `false` | Emit NDJSON structured events (`ready`, `change`, `reloaded`, `log`, etc.) |
| `--help` | `-h` | `false` | Show help |
| `--version` | `-v` | `false` | Show version |

#### Check Flags (`crx-cli check <ext-dir>`)

| Option | Alias | Default | Description |
| --- | --- | --- | --- |
| `--attach [port\|url]` | — | `null` | Check against an existing Chrome instead of launching a fresh headless instance |
| `--headed` | `--no-headless` | `false` | Run with a visible Chrome window instead of headless |
| `--url <url>` | — | `[]` | Open test web URL(s) after loading extension (repeatable) |
| `--open <rel-path>` | — | `[]` | Open extension page(s) such as `options.html` or `sidepanel.html` (repeatable) |
| `--trigger-action` | — | `false` | Trigger the extension toolbar icon on the first opened web tab |
| `--eval <expr>` | — | `null` | Evaluate assertion JS after waiting (fails on throw or `false`) |
| `--target <selector>` | — | `sw` | Target for `--eval` (`sw`, `options`, `sidepanel`, `popup`, `active`, targetId, URL substring) |
| `--wait <ms>` | — | `1500` | Observation window in milliseconds after load |
| `--no-fail-on-console-error` | — | `false` | Do not fail check on extension `console.error` calls |
| `--json` | — | `false` | Output full report as JSON |

#### Inspection & Control Flags (`status`, `reload`, `logs`, `eval`, `storage`, `data`, `state`, `open`, `action`, `screenshot`)

| Option | Alias | Default | Description |
| --- | --- | --- | --- |
| `--attach [port\|url]` | — | auto-discover | Explicit Chrome debugging endpoint (auto-discovers active sessions when omitted) |
| `--profile <dir>` | — | `null` | Resolve running Chrome from a profile directory |
| `--ext <id>` | — | auto-detect | Explicit extension ID when multiple unpacked extensions are loaded |
| `--target <selector>` | — | `sw` (`eval`) / `active` | Target context: `sw`, `options`, `sidepanel`, `popup`, `active`, targetId, or URL substring |
| `--selector <css>` | — | `null` | (`state`) Scope inspection to a DOM/Shadow DOM subtree (supports `>>>` shadow-piercing chains) |
| `--max-text <n>` | — | `2000` | (`state`) Max visible text characters (`0` = unlimited) |
| `--max-elements <n>` | — | `80` | (`state`) Max interactive elements returned |
| `--db <name>` / `--store <name>` / `--key <k>` | — | `null` | (`data`) Drill down into IndexedDB databases, paginated object stores (`--limit`, `--offset`), or single records |
| `--summary` / `--max-chars <n>` | — | `false` / `0` (`4000` in `data`) | Bound output size for `storage get` and `data` drill-downs |
| `--out <file>` | — | `null` | Write full JSON output to disk instead of stdout (`storage`, `data`, `state`) |
| `--follow` | `-f` | `false` | (`logs`) Stream logs continuously until `Ctrl+C` |
| `--duration <ms>` | — | `2000` | (`logs`) Collection window in milliseconds when not following |
| `--full-page` | — | `false` | (`screenshot`) Capture beyond the viewport |
| `--json` | — | `false` | Output machine-readable JSON (NDJSON for `logs -f`) |

#### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `CHROME_PATH` | auto-detect | Explicit path to Chrome/Chromium binary |
| `CHROME_EXTENSION_CLI_HOME` | `~/.chrome-extension-cli` | Base directory for managed profiles and session registry |
| `CHROME_EXTENSION_CLI_DEBUG` | `0` | Set to `1` to forward raw Chrome `stderr` to your terminal |

#### Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success (or `check` passed) |
| `1` | Runtime error, Chrome/CDP error, `check` failure, or `eval` exception |
| `2` | Invalid CLI usage (`USAGE_ERROR`; emits structured JSON when `--json` is passed) |
| `130` | Interrupted (`SIGINT` / `SIGTERM`) |

### CLI Examples

#### Pipe structured JSON output with `jq`

```bash
crx-cli data --json | jq '.storage.local.keys[] | {key, bytes, preview}'
```

```bash
crx-cli status --json | jq '{state: .extension.state, errors: (.extension.runtimeErrors | length)}'
```

#### Inspect Shadow DOM UI and capture a screenshot

```bash
crx-cli open sidepanel.html --json
crx-cli state --target http://127.0.0.1:3000 --selector "#ext-root >>> .panel" --json
crx-cli screenshot --target sidepanel /tmp/sidepanel.png --json
```

#### GitHub Actions CI smoke test

```yaml
name: Extension Smoke Check
on: [push, pull_request]

jobs:
  smoke-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci && npm run build
      - run: npx @beefeng/chrome-extension-cli check ./dist --open options.html --eval 'Boolean(chrome.runtime.id)' --json
```

#### Attach to an existing Chrome instance

Chrome 136+ disallows remote debugging on the default user profile; launch Chrome with a dedicated `--user-data-dir`:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.chrome-extension-cli/attach-profile"

crx-cli --attach 9222 ./dist --logs
```

---

## Contributing

Contributions are welcome. Keep runtime dependencies at zero and ensure all checks pass before opening a pull request:

```bash
# Static checks (syntax, entrypoints, relative imports, zero circular dependencies)
npm run lint

# Fast local check (lint + unit tests, no Chrome required)
npm run check

# Full suite (unit + real headless Chrome E2E tests)
npm test
```

## License

[MIT](./LICENSE)
