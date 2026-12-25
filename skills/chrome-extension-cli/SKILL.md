---
name: chrome-extension-cli
description: >-
  Use this skill whenever an AI Agent needs to load, hot-reload, smoke-test, debug, or inspect
  an unpacked Chrome extension (MV3/MV2) using `crx-cli` (`@beefeng/chrome-extension-cli`).
  Activate for verifying extension builds, catching manifest/runtime/Service Worker/content-script
  errors, inspecting chrome.storage or IndexedDB, checking extension UI or injected Shadow DOM
  page state, triggering toolbar actions, capturing UI screenshots, or running an automated
  edit-reload-verify self-testing loop.
---

# Chrome Extension Debug & Self-Testing (`crx-cli`)

Use `crx-cli` (provided by `@beefeng/chrome-extension-cli`) to run a deterministic, closed-loop Chrome extension debugging and verification workflow without writing ad-hoc CDP/WebSocket scripts.

Always pass `--json` so stdout returns machine-parseable JSON (or NDJSON in streaming modes). Inspect exit codes: `0` success/pass, `1` runtime or check failure, `2` invalid CLI usage.

## 1. Preflight Check (Verify CLI Installation)

Before running any workflow, check that `crx-cli` is installed and Node.js >= 22 is available:

```bash
command -v crx-cli && crx-cli --version
```

- **Expected**: exit code `0` and version `>= 0.3.0` (required for `data`, `state`, and MV3 Service Worker auto-wake).
- **If `crx-cli` is not installed** (or `command -v crx-cli` fails):
  1. Do **not** silently install global software without user approval.
  2. Inform the user that `crx-cli` (`@beefeng/chrome-extension-cli`) is required and share the installation options below:
     - **npm global install (recommended)**:
       ```bash
       npm install --global @beefeng/chrome-extension-cli
       ```
     - **Run without global install (`npx`)**:
       ```bash
       npx @beefeng/chrome-extension-cli --version
       ```
     - **Install from source**:
       ```bash
       git clone https://github.com/beefeng/chrome-extension-cli.git
       cd chrome-extension-cli
       npm install --global .
       ```
  3. Ask the user whether they want you to run the installation or run via `npx @beefeng/chrome-extension-cli` for this session.
- **If `crx-cli` is outdated (`< 0.3.0`)**: ask the user to upgrade via `npm install --global @beefeng/chrome-extension-cli@latest`.
- Do not guess flag names—run `crx-cli help <subcommand>` or read [references/commands.md](./references/commands.md) when exact options are needed.

## 2. Choose the Execution Mode

| Goal | Command |
| --- | --- |
| Fast headless smoke test / CI verification after a build | `crx-cli check <extDir> ... --json` |
| Iterative edit-reload-inspect debugging loop | Start `crx-cli watch <extDir> --logs --reload-tabs --json` (or reuse an existing Chrome via auto-discovery / `--attach <port>`), then run imperative subcommands |
| Inspect an already running `crx-cli` Chrome session | Run `status`, `data`, `state`, `eval`, `storage`, `open`, `action`, `screenshot`, `reload`, or `logs` directly (auto-discovers the active session) |

## 3. Core Closed-Loop Workflows

### A. One-Shot Headless Verification (`check`)

Run after building the extension `dist/` directory to verify zero errors and assert behavior in a clean ephemeral headless Chrome:

```bash
crx-cli check <extDir> \
  --url http://127.0.0.1:3000 \
  --open options.html \
  --open sidepanel.html \
  --trigger-action \
  --eval 'await chrome.storage.local.get()' \
  --target sw \
  --wait 1500 \
  --json
```

Check the JSON report:
- `ok === true` and `reasons === []`
- `manifestErrors`, `runtimeErrors` are empty
- `logs` contains no unexpected extension exceptions or `console.error`
- `eval.ok === true` and `eval.value` matches expectations (`--eval` returning `false` or throwing fails the check with exit code `1`)

### B. Interactive Debugging Loop Against a Running Session

1. **Start or connect**:
   - New Chrome with auto-reload & tab refresh:
     ```bash
     crx-cli watch <extDir> --headless --fresh --logs --reload-tabs auto --url <testUrl> --json
     ```
     Wait for the NDJSON event with `"event": "ready"` (includes `port`, `wsUrl`, and `extension.id`). Use headed mode (omit `--headless`) when the user wants to watch or interact visually.
   - Existing Chrome (must be launched with `--remote-debugging-port=<port>` and a non-default `--user-data-dir`):
     ```bash
     crx-cli --attach 9222 <extDir>
     ```
2. **Check status and errors**:
   ```bash
   crx-cli status --json
   crx-cli logs --duration 2000 --include-pages --json
   ```
3. **Inspect extension data progressively (protect context budget)**:
   - Always start with the lightweight summary first—never dump unknown huge storage or IndexedDB tables blindly:
     ```bash
     crx-cli data --json
     crx-cli storage get --summary --json
     ```
   - Sleeping MV3 Service Workers are woken automatically (`context.wokenServiceWorker: true`).
   - Drill down only into the keys or IndexedDB stores you need:
     ```bash
     crx-cli storage get <key> --max-chars 2000 --json
     crx-cli data --db <dbName> --store <storeName> --limit 10 --offset 0 --max-chars 2000 --json
     crx-cli data --db <dbName> --store <storeName> --key <key> --json
     ```
   - For large raw payloads that need script inspection, export to a file instead of stdout:
     ```bash
     crx-cli storage get --out /tmp/ext-storage.json --json
     ```
4. **Inspect extension UI or injected content-script page state**:
   - Open an extension page (relative paths resolve to `chrome-extension://<id>/...`) or a test URL:
     ```bash
     crx-cli open sidepanel.html --json
     crx-cli open http://127.0.0.1:3000 --json
     ```
   - Capture structured page state (text, interactive elements, Shadow DOM hosts, password-masked inputs, webStorage index):
     ```bash
     crx-cli state --target sidepanel --max-text 2000 --max-elements 60 --json
     ```
   - Focus into an injected Shadow DOM UI subtree to avoid host-page DOM noise (supports `>>>` shadow-piercing chains):
     ```bash
     crx-cli state --target 127.0.0.1:3000 --selector "#my-ext-root >>> .panel" --json
     ```
   - Capture a visual PNG screenshot when verifying layout/styling:
     ```bash
     crx-cli screenshot --target sidepanel /tmp/sidepanel.png --json
     ```
5. **Drive interactions, mutate state, and verify reload**:
   ```bash
   crx-cli storage set '{"debug":true}' --json
   crx-cli action --target 127.0.0.1:3000 --json
   crx-cli eval --target sw 'await chrome.storage.local.get("debug")' --json
   crx-cli reload --reload-tabs auto --json
   ```
   After editing and rebuilding extension files, `watch` reloads automatically (or call `crx-cli reload --reload-tabs auto --json`), then re-run `status` / `logs` / `eval` / `state` to confirm the fix.

## 4. Guardrails & Troubleshooting

- **Always use progressive disclosure for data/DOM**: Start with `crx-cli data --json`, `crx-cli storage get --summary`, or scoped `crx-cli state --selector` so large caches or host pages do not overflow context.
- **Target resolution**: `--target` accepts `sw`, `options`, `sidepanel`, `popup`, `active`, an exact `targetId`, or any URL/title substring.
- **Top-level `await` in `eval`**: Supported automatically unless `--no-await` is passed.
- **Multiple running Chrome sessions**: If auto-discovery reports multiple active sessions, pass `--attach <port>` or the extension directory to disambiguate.
- **Chrome 136+ profile restriction**: Never pass Chrome's default daily user profile to `--profile`; use `--fresh` or a dedicated directory (e.g., `~/.chrome-extension-cli/attach-profile`).
- **Content script updates**: Reloading an extension invalidates content scripts on already-open tabs; use `--reload-tabs auto` (matches `manifest.json` `content_scripts[].matches`) or `--reload-tabs all` so updated content scripts re-inject.
- **Cleanup**: Stop any background `watch` process you started once testing is done unless the user asked to keep the Chrome session open.

For the full option matrix, JSON output shapes, and error recovery details, read [references/commands.md](./references/commands.md).
