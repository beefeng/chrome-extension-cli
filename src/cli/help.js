export const DEFAULT_DEBOUNCE_MS = 200;
export const DEFAULT_ATTACH_ENDPOINT = '9222';
export const DEFAULT_CHECK_WAIT_MS = 1500;
export const DEFAULT_LOGS_DURATION_MS = 2000;
export const DEFAULT_RELOAD_WAIT_MS = 300;
export const DEFAULT_EVAL_TIMEOUT_MS = 15000;
export const DEFAULT_DATA_LIMIT = 10;
export const DEFAULT_DATA_MAX_CHARS = 4000;
export const DEFAULT_STATE_MAX_TEXT = 2000;
export const DEFAULT_STATE_MAX_ELEMENTS = 80;

export const HELP_TEXT = `chrome-extension-cli (alias: crx-cli) — Chrome extension dev & AI Agent self-testing CLI

Usage:
  crx-cli [options] <ext-dir>                      Launch/attach Chrome and auto-reload on file changes (watch)
  crx-cli <command> [options] [args]               Run smoke checks, inspection, logs, eval, or debugging commands
  crx-cli help [command]                           Show global or subcommand help
  (Full command name: chrome-extension-cli)

Commands:
  watch <ext-dir>              Load an unpacked extension and auto-reload on content changes (default)
  check <ext-dir>              One-shot headless smoke test (load, open pages, collect errors/logs, optional --eval)
  status [ext-dir]             Show extension status, active targets, and manifest/runtime errors
  reload [ext-dir]             Reload the extension on a running Chrome with optional tab refresh
  logs [ext-dir]               Collect or stream (-f) console logs and uncaught exceptions
  eval <expression>            Evaluate JS in a Service Worker, extension page, or web tab (top-level await supported)
  storage <action> [args]      Read/write chrome.storage (get / set / remove / clear)
  data [ext-dir]               Progressively inspect extension data (summary index + IndexedDB drill-down)
  state [ext-dir]              Capture structured page state (text, interactive elements, Shadow DOM, webStorage)
  open <url|ext-path>          Open a URL or extension page (e.g. sidepanel.html) in running Chrome
  action [ext-dir]             Trigger the extension toolbar icon on a tab (Extensions.triggerAction)
  screenshot <out.png>         Capture a PNG screenshot of an extension page or web tab

Watch Options:
  --attach [port|url]          Attach to an existing Chrome with remote debugging (default: 127.0.0.1:9222)
  --chrome <path>              Path to Chrome/Chromium executable when launching a new instance
  --profile <dir>              Dedicated user data directory when launching Chrome
  --fresh                      Use a temporary profile directory and remove it on exit
  --headless                   Launch Chrome in headless mode (--headless=new)
  --port <port>                Pin remote debugging port when launching Chrome (default: random)
  --url <url>                  Open URL(s) after loading the extension (repeatable)
  --reload-tabs [rule]         Reload matching web tabs after extension reload (default: auto, or all/pattern)
  --logs                       Stream extension console logs and exceptions while watching
  --include-pages              Include non-extension web page logs when --logs is enabled
  --debounce <ms>              File change debounce delay in milliseconds (default: ${DEFAULT_DEBOUNCE_MS})
  --json                       Emit machine-readable NDJSON events
  -h, --help                   Show help (also: chrome-extension-cli help <command>)
  -v, --version                Show version

Examples:
  chrome-extension-cli ./dist --logs --reload-tabs
  chrome-extension-cli check ./dist --url http://127.0.0.1:3000 --eval "Boolean(chrome.runtime.id)" --json
  chrome-extension-cli data --json
  chrome-extension-cli state --target sidepanel --json
  chrome-extension-cli eval --target sw "await chrome.storage.local.get()" --json`;

export const SUBCOMMAND_HELP = {
  watch: HELP_TEXT,
  check: `chrome-extension-cli check — One-shot headless smoke test and assertion runner

Usage:
  chrome-extension-cli check [options] <ext-dir>

Options:
  --attach [port|url]          Check against an existing Chrome instead of launching a fresh headless instance
  --chrome <path>              Path to Chrome/Chromium executable
  --profile <dir>              Use a specific profile directory (default: temporary profile removed on exit)
  --headed                     Launch Chrome with a visible window (default: headless)
  --headless                   Launch Chrome in headless mode (default)
  --url <url>                  Open a test web URL after loading the extension (repeatable)
  --open <rel-path>            Open an extension page such as sidepanel.html or options.html (repeatable)
  --trigger-action             Trigger the extension toolbar icon on the first opened web tab
  --eval <expression>          Evaluate an assertion expression after waiting (fails on throw or false)
  --target <target>            Target for --eval (default: sw; also options/sidepanel/popup/active/URL substring)
  --wait <ms>                  Observation window in milliseconds after load (default: ${DEFAULT_CHECK_WAIT_MS})
  --no-fail-on-console-error   Do not fail the check on extension console.error logs
  --json                       Output full check report as JSON`,

  status: `chrome-extension-cli status — Inspect extension status, active targets, and Chrome errors

Usage:
  chrome-extension-cli status [options] [ext-dir]

Options:
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --ext <id>                   Explicit extension ID
  --clear-errors               Clear Chrome-recorded extension errors after reading
  --json                       Output JSON`,

  reload: `chrome-extension-cli reload — Trigger an on-demand extension reload and check for errors

Usage:
  chrome-extension-cli reload [options] [ext-dir]

Options:
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --ext <id>                   Explicit extension ID
  --reload-tabs [rule]         Reload matching web tabs after reload (default: auto, or all/URL pattern)
  --wait <ms>                  Wait time in ms after reload before checking errors (default: ${DEFAULT_RELOAD_WAIT_MS})
  --json                       Output JSON`,

  logs: `chrome-extension-cli logs — Collect or stream extension console logs and uncaught exceptions

Usage:
  chrome-extension-cli logs [options] [ext-dir]

Options:
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --ext <id>                   Explicit extension ID
  -f, --follow                 Stream logs continuously until Ctrl+C
  --duration <ms>              Collection duration in ms when not following (default: ${DEFAULT_LOGS_DURATION_MS}; 0 = errors only)
  --include-pages              Include non-extension web page console logs and exceptions
  --clear-errors               Clear Chrome-recorded extension errors after reading
  --json                       Output JSON (NDJSON with --follow)`,

  eval: `chrome-extension-cli eval — Evaluate a JavaScript expression in an extension or page context

Usage:
  chrome-extension-cli eval [options] <expression>

Options:
  --target <target>            Target context: sw (default), options, sidepanel, popup, active, targetId, or URL substring
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --dir <ext-dir>              Extension directory for session/extension matching
  --ext <id>                   Explicit extension ID
  --no-await                   Do not await returned Promises
  --timeout <ms>               Evaluation timeout in ms (default: ${DEFAULT_EVAL_TIMEOUT_MS})
  --json                       Output JSON`,

  storage: `chrome-extension-cli storage — Read and write chrome.storage data

Usage:
  chrome-extension-cli storage get [keys...] [options]
  chrome-extension-cli storage set <json-object> [options]
  chrome-extension-cli storage set <key> <value> [options]
  chrome-extension-cli storage remove <keys...> [options]
  chrome-extension-cli storage clear [options]

Options:
  --area <area>                Storage area: local (default), sync, session, managed
  --summary                    For get: return lightweight key/type/bytes/preview index only
  --max-chars <n>              For get: truncate values larger than n chars (0 = unlimited)
  --out <file>                 For get: write full JSON output to a file instead of stdout
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --dir <ext-dir>              Extension directory for session/extension matching
  --ext <id>                   Explicit extension ID
  --json                       Output JSON`,

  data: `chrome-extension-cli data — Progressively inspect extension data (auto-wakes idle MV3 Service Workers)

Usage:
  chrome-extension-cli data [options] [ext-dir]
  chrome-extension-cli data --db <name> [--store <name>] [options]

Options:
  --db <name>                  Drill into an IndexedDB database (lists stores and counts when --store is omitted)
  --store <name>               Paginate records from an IndexedDB object store
  --key <key>                  Fetch a single record by primary key (requires --db and --store)
  --limit <n>                  Page size for IndexedDB cursor reads (default: ${DEFAULT_DATA_LIMIT})
  --offset <n>                 Pagination offset (default: 0)
  --max-chars <n>              Max chars per record value during drill-down (default: ${DEFAULT_DATA_MAX_CHARS}; 0 = unlimited)
  --out <file>                 Write full JSON output to a file instead of stdout
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --ext <id>                   Explicit extension ID
  --json                       Output JSON`,

  state: `chrome-extension-cli state — Capture structured page state (Shadow DOM aware)

Usage:
  chrome-extension-cli state [options] [ext-dir]

Options:
  --target <target>            Target page: active (default), options, sidepanel, popup, targetId, or URL substring
  --selector <css>             Scope inspection to a subtree (auto-pierces open Shadow DOM; supports >>> chains)
  --max-text <n>               Max visible text characters (default: ${DEFAULT_STATE_MAX_TEXT}; 0 = unlimited)
  --max-elements <n>           Max interactive elements returned (default: ${DEFAULT_STATE_MAX_ELEMENTS})
  --no-shadow                  Disable Shadow DOM piercing
  --out <file>                 Write full JSON output to a file instead of stdout
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --ext <id>                   Explicit extension ID
  --json                       Output JSON`,

  open: `chrome-extension-cli open — Open a web URL or extension page in running Chrome

Usage:
  chrome-extension-cli open [options] <url|ext-path>

Options:
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --dir <ext-dir>              Extension directory for session/extension matching
  --ext <id>                   Explicit extension ID
  --no-wait                    Return immediately without waiting for page load
  --json                       Output JSON`,

  action: `chrome-extension-cli action — Trigger the extension toolbar icon (Extensions.triggerAction)

Usage:
  chrome-extension-cli action [options] [ext-dir]

Options:
  --target <target>            Target tab: active (default), targetId, or URL substring
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --ext <id>                   Explicit extension ID
  --json                       Output JSON`,

  screenshot: `chrome-extension-cli screenshot — Capture a PNG screenshot of an extension page or web tab

Usage:
  chrome-extension-cli screenshot [options] <output.png>

Options:
  --target <target>            Target page: active (default), options, sidepanel, popup, targetId, or URL substring
  --full-page                  Capture full page beyond the viewport
  --attach [port|url]          Chrome debugging endpoint (auto-discovers active session if omitted)
  --profile <dir>              Locate running Chrome via its profile directory
  --dir <ext-dir>              Extension directory for session/extension matching
  --ext <id>                   Explicit extension ID
  --json                       Output JSON`,
};
