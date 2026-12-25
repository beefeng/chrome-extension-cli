import { CliError } from './errors.js';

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

export const SUBCOMMANDS = new Set([
  'watch',
  'check',
  'status',
  'reload',
  'logs',
  'eval',
  'storage',
  'data',
  'state',
  'open',
  'action',
  'screenshot',
]);

export const HELP_TEXT = `chrome-cli — Chrome 扩展开发调试与 AI Agent 自测闭环 CLI

用法:
  chrome-cli [选项] <扩展目录>                启动监听并在文件变化时自动重载（等同 watch）
  chrome-cli <子命令> [选项] [参数]           执行单次自测、状态检查、日志、求值等调试命令

子命令:
  watch <扩展目录>             加载扩展并监听文件变化自动重载（默认命令）
  check <扩展目录>             一键无头冒烟检查（加载、打开页面、采集错误/日志、可选 --eval 断言）
  status [扩展目录]            查看运行中扩展的状态、活跃目标、manifest/runtime 错误与警告
  reload [扩展目录]            手动触发一次扩展重载，可选自动刷新匹配标签页并返回错误检查结果
  logs [扩展目录]              采集或流式跟踪（-f）扩展 SW/页面/网页的 console 与未捕获异常
  eval <JS表达式>              在扩展 SW、扩展页或网页上下文中执行 JS 表达式并返回结果
  storage <动作> [参数]        读写扩展 chrome.storage（get / set / remove / clear）
  data [扩展目录]              渐进式查看扩展数据（默认轻量索引，支持 --db/--store 分页钻取）
  state [扩展目录]             采集页面结构化状态（文本/交互控件/Shadow DOM/存储索引，支持 --selector）
  open <URL|扩展相对路径>      在运行中的 Chrome 打开网页或扩展页（如 sidepanel.html）
  action [扩展目录]            触发当前/指定标签页上的扩展工具栏图标（Extensions.triggerAction）
  screenshot <输出PNG路径>     对扩展页或网页截图，供人工或视觉 Agent 检查 UI

watch 常用选项:
  --attach [端口|URL]          附加到已开启远程调试的现有 Chrome（默认 127.0.0.1:9222）
  --chrome <路径>              新开 Chrome 时使用的 Chrome/Chromium 可执行文件
  --profile <目录>             新开 Chrome 时使用的用户数据目录
  --fresh                      新开 Chrome 时使用临时配置目录，退出后删除
  --headless                   以无界面模式启动新 Chrome（适合 CI）
  --port <端口>                新开 Chrome 时固定远程调试端口（默认随机）
  --url <URL>                  启动后自动打开的页面（可重复传入）
  --reload-tabs [规则]         重载后自动刷新匹配标签页（默认 auto 按 content_scripts 匹配，或 all/模式）
  --logs                       监听期间实时输出扩展日志与异常
  --include-pages              配合 --logs 同时采集普通网页的 console/异常
  --debounce <毫秒>            文件变化后的去抖时间（默认 ${DEFAULT_DEBOUNCE_MS}）
  --json                       以 NDJSON 结构化输出事件
  -h, --help                   显示帮助（支持 chrome-cli <子命令> --help）
  -v, --version                显示版本

示例:
  chrome-cli ./dist --logs --reload-tabs
  chrome-cli check ./dist --url http://127.0.0.1:3000 --eval "Boolean(chrome.runtime.id)" --json
  chrome-cli status --json
  chrome-cli eval --target sw "await chrome.storage.local.get()" --json
  chrome-cli storage set '{"debug":true}'
  chrome-cli open sidepanel.html && chrome-cli screenshot --target sidepanel ./panel.png`;

export const SUBCOMMAND_HELP = {
  watch: HELP_TEXT,
  check: `chrome-cli check — 一键无头加载扩展并校验错误、日志与自定义断言

用法:
  chrome-cli check [选项] <扩展目录>

选项:
  --attach [端口|URL]          附加到现有 Chrome 检查（默认新开临时无头 Chrome）
  --chrome <路径>              Chrome/Chromium 可执行文件路径
  --profile <目录>             使用指定配置目录（默认使用临时目录并在退出后删除）
  --headed                     以有界面模式运行（默认无头）
  --headless                   以无界面模式运行（默认）
  --url <URL>                  加载后打开的测试网页（可重复）
  --open <相对路径>            加载后打开的扩展页面，如 sidepanel.html、options.html（可重复）
  --trigger-action             在首个打开的测试网页上触发一次扩展图标点击
  --eval <表达式>              等待后在目标上下文中执行断言表达式（抛错或返回 false 判失败）
  --target <目标>              --eval 执行目标（默认 sw，可选 options/sidepanel/popup/active/URL子串）
  --wait <毫秒>                加载后观察日志与错误的等待时长（默认 ${DEFAULT_CHECK_WAIT_MS}）
  --no-fail-on-console-error   不把 console.error 视为检查失败（默认视作失败）
  --json                       以 JSON 格式输出完整检查报告`,

  status: `chrome-cli status — 查看扩展状态、活跃目标与 Chrome 错误记录

用法:
  chrome-cli status [选项] [扩展目录]

选项:
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现运行中的 chrome-cli 会话）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --ext <扩展ID>               显式指定扩展 ID
  --clear-errors               查看后清空 Chrome 记录的扩展错误
  --json                       以 JSON 格式输出`,

  reload: `chrome-cli reload — 对运行中的 Chrome 手动触发扩展重载并返回错误检查

用法:
  chrome-cli reload [选项] [扩展目录]

选项:
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --ext <扩展ID>               显式指定扩展 ID
  --reload-tabs [规则]         重载后自动刷新匹配网页（默认 auto，可选 all 或 URL 匹配模式）
  --wait <毫秒>                重载后等待收集错误的时间（默认 ${DEFAULT_RELOAD_WAIT_MS}）
  --json                       以 JSON 格式输出`,

  logs: `chrome-cli logs — 采集或实时跟踪扩展日志与异常

用法:
  chrome-cli logs [选项] [扩展目录]

选项:
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --ext <扩展ID>               显式指定扩展 ID
  -f, --follow                 持续跟踪日志直到 Ctrl+C
  --duration <毫秒>            非 follow 模式的采集时长（默认 ${DEFAULT_LOGS_DURATION_MS}，0 表示仅读当前错误）
  --include-pages              同时采集普通网页标签页的 console 与异常（便于调试 content script）
  --clear-errors               采集完成后清空 Chrome 记录的扩展错误
  --json                       输出 JSON（--follow 时为 NDJSON）`,

  eval: `chrome-cli eval — 在扩展 Service Worker、扩展页或网页中执行 JS 表达式

用法:
  chrome-cli eval [选项] <JS表达式>

选项:
  --target <目标>              执行目标：sw（默认）、options、sidepanel、popup、active、targetId 或 URL 子串
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --dir <扩展目录>             指定扩展目录以匹配会话/扩展
  --ext <扩展ID>               显式指定扩展 ID
  --no-await                   不自动等待 Promise 返回值
  --timeout <毫秒>             执行超时时间（默认 ${DEFAULT_EVAL_TIMEOUT_MS}）
  --json                       以 JSON 格式输出执行结果`,

  storage: `chrome-cli storage — 读写扩展 chrome.storage 数据

用法:
  chrome-cli storage get [键名...] [选项]
  chrome-cli storage set <JSON对象> [选项]
  chrome-cli storage set <键名> <值> [选项]
  chrome-cli storage remove <键名...> [选项]
  chrome-cli storage clear [选项]

选项:
  --area <区域>                storage 区域：local（默认）、sync、session、managed
  --summary                    get 时仅输出 key/类型/字节数/短预览索引（防止大数据刷屏）
  --max-chars <字符数>         get 时限制单个值的最大字符数，超出截断（0 表示不截断）
  --out <文件路径>             get 时将完整 JSON 写入文件而非直接输出到终端
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --dir <扩展目录>             指定扩展目录以匹配会话/扩展
  --ext <扩展ID>               显式指定扩展 ID
  --json                       以 JSON 格式输出`,

  data: `chrome-cli data — 渐进式获取扩展数据（自动唤醒休眠 SW，默认轻量索引防刷屏）

用法:
  chrome-cli data [选项] [扩展目录]
  chrome-cli data --db <库名> [--store <表名>] [选项]

选项:
  --db <数据库名>              钻取指定 IndexedDB 数据库（不传 --store 时列出表与记录数）
  --store <表名>               分页读取指定 IndexedDB objectStore 记录
  --key <主键>                 配合 --db 和 --store 精确读取单条记录
  --limit <条数>               分页读取上限（默认 ${DEFAULT_DATA_LIMIT}）
  --offset <偏移>              分页偏移量（默认 0）
  --max-chars <字符数>         钻取时单条记录最大字符数（默认 ${DEFAULT_DATA_MAX_CHARS}，0 表示不截断）
  --out <文件路径>             将完整 JSON 写入文件而非输出到终端
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --ext <扩展ID>               显式指定扩展 ID
  --json                       以 JSON 格式输出`,

  state: `chrome-cli state — 获取页面结构化状态快照（支持 Shadow DOM 穿透与区域聚焦）

用法:
  chrome-cli state [选项] [扩展目录]

选项:
  --target <目标>              页面目标：active（默认）、options、sidepanel、popup、targetId 或 URL 子串
  --selector <CSS选择器>       聚焦到指定元素子树（自动穿透 open Shadow DOM，支持 >>> 链式语法）
  --max-text <字符数>          可见文本摘要最大长度（默认 ${DEFAULT_STATE_MAX_TEXT}，0 表示不截断）
  --max-elements <数量>        交互元素最大返回数（默认 ${DEFAULT_STATE_MAX_ELEMENTS}）
  --no-shadow                  禁用 Shadow DOM 穿透
  --out <文件路径>             将完整 JSON 写入文件而非输出到终端
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --ext <扩展ID>               显式指定扩展 ID
  --json                       以 JSON 格式输出`,

  open: `chrome-cli open — 在运行中的 Chrome 打开网页或扩展页面

用法:
  chrome-cli open [选项] <URL|扩展相对路径>

选项:
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --dir <扩展目录>             指定扩展目录以匹配会话/扩展
  --ext <扩展ID>               显式指定扩展 ID
  --no-wait                    不等待页面加载完成即返回
  --json                       以 JSON 格式输出`,

  action: `chrome-cli action — 触发扩展工具栏图标点击（Extensions.triggerAction）

用法:
  chrome-cli action [选项] [扩展目录]

选项:
  --target <目标>              目标标签页：active（默认）、targetId 或 URL 子串
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --ext <扩展ID>               显式指定扩展 ID
  --json                       以 JSON 格式输出`,

  screenshot: `chrome-cli screenshot — 对扩展页面或网页截图（PNG）

用法:
  chrome-cli screenshot [选项] <输出PNG路径>

选项:
  --target <目标>              截图目标：active（默认）、options、sidepanel、popup、targetId 或 URL 子串
  --full-page                  截取整页（超出视口部分）
  --attach [端口|URL]          指定 Chrome 调试端点（省略时自动发现）
  --profile <目录>             通过配置目录定位运行中的 Chrome
  --dir <扩展目录>             指定扩展目录以匹配会话/扩展
  --ext <扩展ID>               显式指定扩展 ID
  --json                       以 JSON 格式输出`,
};

function looksLikeEndpoint(value) {
  return /^\d+$/.test(value) ||
    /^(?:https?|wss?):\/\//i.test(value) ||
    /^[^\s/:]+:\d+$/.test(value);
}

function parseNonNegativeInt(rawValue, flagName, unitLabel = '') {
  if (!/^\d+$/.test(rawValue)) {
    const suffix = unitLabel ? `（${unitLabel}）` : '';
    throw new CliError(`${flagName} 必须是非负整数${suffix}，收到：${rawValue}`);
  }
  const value = Number(rawValue);
  if (!Number.isSafeInteger(value)) {
    throw new CliError(`${flagName} 数值过大：${rawValue}`);
  }
  return value;
}

function parsePort(rawValue, flagName = '--port') {
  if (!/^\d+$/.test(rawValue)) {
    throw new CliError(`${flagName} 必须是 0-65535 之间的整数，收到：${rawValue}`);
  }
  const value = Number(rawValue);
  if (value < 0 || value > 65535) {
    throw new CliError(`${flagName} 超出有效范围（0-65535）：${rawValue}`);
  }
  return value;
}

function splitFlag(arg) {
  const equalsIndex = arg.indexOf('=');
  if (equalsIndex === -1) {
    return { flag: arg, inlineValue: undefined };
  }
  return { flag: arg.slice(0, equalsIndex), inlineValue: arg.slice(equalsIndex + 1) };
}

function createValueReader(argv, state) {
  return (flag, inlineValue) => {
    if (inlineValue !== undefined) {
      if (inlineValue === '') {
        throw new CliError(`${flag} 需要一个值`);
      }
      return inlineValue;
    }
    const next = argv[state.index + 1];
    if (next === undefined || next.startsWith('-')) {
      throw new CliError(`${flag} 需要一个值`);
    }
    state.index += 1;
    return next;
  };
}

function readOptionalAttach(argv, state, inlineValue) {
  if (inlineValue !== undefined) {
    if (inlineValue === '') {
      throw new CliError('--attach 需要一个端口或 URL');
    }
    return inlineValue;
  }
  if (looksLikeEndpoint(argv[state.index + 1] ?? '')) {
    state.index += 1;
    return argv[state.index];
  }
  return DEFAULT_ATTACH_ENDPOINT;
}

function readOptionalReloadTabs(argv, state, inlineValue) {
  if (inlineValue !== undefined) {
    if (inlineValue === '') {
      throw new CliError('--reload-tabs 不能为空');
    }
    return inlineValue;
  }
  const next = argv[state.index + 1];
  if (next !== undefined && !next.startsWith('-') && (next === 'auto' || next === 'all' || next.includes('://') || next.includes('*') || next.includes(','))) {
    state.index += 1;
    return next;
  }
  return 'auto';
}

function parseWatchArgs(argv) {
  const options = {
    command: 'watch',
    dir: null,
    attach: null,
    chrome: null,
    profile: null,
    fresh: false,
    headless: false,
    port: 0,
    urls: [],
    reloadTabs: null,
    logs: false,
    includePages: false,
    json: false,
    debounceMs: DEFAULT_DEBOUNCE_MS,
    help: false,
    version: false,
  };

  let positionalOnly = false;
  const state = { index: 0 };
  const requireValue = createValueReader(argv, state);

  for (state.index = 0; state.index < argv.length; state.index += 1) {
    const arg = argv[state.index];

    if (positionalOnly || !arg.startsWith('-') || arg === '-') {
      if (options.dir !== null) {
        throw new CliError(`只能指定一个扩展目录，多余的参数：${arg}`);
      }
      options.dir = arg;
      continue;
    }

    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      options.version = true;
      continue;
    }
    if (arg === '--fresh') {
      options.fresh = true;
      continue;
    }
    if (arg === '--headless') {
      options.headless = true;
      continue;
    }
    if (arg === '--logs') {
      options.logs = true;
      continue;
    }
    if (arg === '--include-pages') {
      options.includePages = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }

    const { flag, inlineValue } = splitFlag(arg);

    switch (flag) {
      case '--chrome':
        options.chrome = requireValue(flag, inlineValue);
        break;
      case '--profile':
        options.profile = requireValue(flag, inlineValue);
        break;
      case '--debounce':
        options.debounceMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--debounce');
        break;
      case '--port':
        options.port = parsePort(requireValue(flag, inlineValue), '--port');
        break;
      case '--url':
        options.urls.push(requireValue(flag, inlineValue));
        break;
      case '--reload-tabs':
        options.reloadTabs = readOptionalReloadTabs(argv, state, inlineValue);
        break;
      case '--attach':
        options.attach = readOptionalAttach(argv, state, inlineValue);
        break;
      default:
        throw new CliError(`未知参数：${arg}`);
    }
  }

  if (options.help || options.version) {
    return options;
  }

  if (options.fresh && options.profile) {
    throw new CliError('--fresh 与 --profile 不能同时使用');
  }

  if (options.attach !== null) {
    const conflicts = ['chrome', 'profile', 'fresh', 'headless'].filter((key) => Boolean(options[key]));
    if (options.port) {
      conflicts.push('port');
    }
    if (conflicts.length > 0) {
      throw new CliError(`--attach 不能与 ${conflicts.map((key) => `--${key}`).join('、')} 同时使用`);
    }
  }

  if (!options.dir) {
    throw new CliError('缺少扩展目录');
  }

  return options;
}

function parseCheckArgs(argv) {
  const options = {
    command: 'check',
    dir: null,
    attach: null,
    chrome: null,
    profile: null,
    headless: true,
    urls: [],
    openPages: [],
    triggerAction: false,
    evalExpression: null,
    target: 'sw',
    waitMs: DEFAULT_CHECK_WAIT_MS,
    failOnConsoleError: true,
    json: false,
    help: false,
    version: false,
  };

  let positionalOnly = false;
  const state = { index: 0 };
  const requireValue = createValueReader(argv, state);

  for (state.index = 0; state.index < argv.length; state.index += 1) {
    const arg = argv[state.index];

    if (positionalOnly || !arg.startsWith('-') || arg === '-') {
      if (options.dir !== null) {
        throw new CliError(`只能指定一个扩展目录，多余的参数：${arg}`);
      }
      options.dir = arg;
      continue;
    }

    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--headed' || arg === '--no-headless') {
      options.headless = false;
      continue;
    }
    if (arg === '--headless') {
      options.headless = true;
      continue;
    }
    if (arg === '--trigger-action') {
      options.triggerAction = true;
      continue;
    }
    if (arg === '--fail-on-console-error') {
      options.failOnConsoleError = true;
      continue;
    }
    if (arg === '--no-fail-on-console-error') {
      options.failOnConsoleError = false;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }

    const { flag, inlineValue } = splitFlag(arg);
    switch (flag) {
      case '--attach':
        options.attach = readOptionalAttach(argv, state, inlineValue);
        break;
      case '--chrome':
        options.chrome = requireValue(flag, inlineValue);
        break;
      case '--profile':
        options.profile = requireValue(flag, inlineValue);
        break;
      case '--url':
        options.urls.push(requireValue(flag, inlineValue));
        break;
      case '--open':
        options.openPages.push(requireValue(flag, inlineValue));
        break;
      case '--eval':
        options.evalExpression = requireValue(flag, inlineValue);
        break;
      case '--target':
        options.target = requireValue(flag, inlineValue);
        break;
      case '--wait':
        options.waitMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--wait');
        break;
      default:
        throw new CliError(`未知参数：${arg}`);
    }
  }

  if (options.help) {
    return options;
  }

  if (options.attach !== null) {
    const conflicts = ['chrome', 'profile'].filter((key) => Boolean(options[key]));
    if (conflicts.length > 0) {
      throw new CliError(`--attach 不能与 ${conflicts.map((key) => `--${key}`).join('、')} 同时使用`);
    }
  }

  if (!options.dir) {
    throw new CliError('check 命令缺少扩展目录');
  }

  return options;
}

function parseImperativeSubcommand(command, argv) {
  const options = {
    command,
    attach: null,
    profile: null,
    dir: null,
    ext: null,
    json: false,
    help: false,
    version: false,
    positionals: [],
    // Command-specific defaults
    clearErrors: false,
    reloadTabs: null,
    waitMs: command === 'reload' ? DEFAULT_RELOAD_WAIT_MS : 0,
    follow: false,
    durationMs: DEFAULT_LOGS_DURATION_MS,
    includePages: false,
    target: command === 'eval' ? 'sw' : 'active',
    awaitPromise: true,
    timeoutMs: DEFAULT_EVAL_TIMEOUT_MS,
    area: 'local',
    summary: false,
    maxChars: command === 'data' ? DEFAULT_DATA_MAX_CHARS : 0,
    out: null,
    db: null,
    store: null,
    key: null,
    limit: DEFAULT_DATA_LIMIT,
    offset: 0,
    selector: null,
    maxText: DEFAULT_STATE_MAX_TEXT,
    maxElements: DEFAULT_STATE_MAX_ELEMENTS,
    includeShadow: true,
    waitLoad: true,
    fullPage: false,
  };

  let positionalOnly = false;
  const state = { index: 0 };
  const requireValue = createValueReader(argv, state);

  for (state.index = 0; state.index < argv.length; state.index += 1) {
    const arg = argv[state.index];

    if (positionalOnly || !arg.startsWith('-') || arg === '-') {
      options.positionals.push(arg);
      continue;
    }

    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--clear-errors' && (command === 'status' || command === 'logs')) {
      options.clearErrors = true;
      continue;
    }
    if ((arg === '-f' || arg === '--follow') && command === 'logs') {
      options.follow = true;
      continue;
    }
    if (arg === '--include-pages' && command === 'logs') {
      options.includePages = true;
      continue;
    }
    if (arg === '--no-await' && command === 'eval') {
      options.awaitPromise = false;
      continue;
    }
    if (arg === '--no-wait' && command === 'open') {
      options.waitLoad = false;
      continue;
    }
    if (arg === '--full-page' && command === 'screenshot') {
      options.fullPage = true;
      continue;
    }
    if (arg === '--summary' && command === 'storage') {
      options.summary = true;
      continue;
    }
    if (arg === '--no-shadow' && command === 'state') {
      options.includeShadow = false;
      continue;
    }

    const { flag, inlineValue } = splitFlag(arg);
    switch (flag) {
      case '--attach':
        options.attach = readOptionalAttach(argv, state, inlineValue);
        break;
      case '--profile':
        options.profile = requireValue(flag, inlineValue);
        break;
      case '--dir':
        options.dir = requireValue(flag, inlineValue);
        break;
      case '--ext':
        options.ext = requireValue(flag, inlineValue);
        break;
      case '--reload-tabs':
        if (command !== 'reload') throw new CliError(`未知参数：${arg}`);
        options.reloadTabs = readOptionalReloadTabs(argv, state, inlineValue);
        break;
      case '--wait':
        if (command !== 'reload') throw new CliError(`未知参数：${arg}`);
        options.waitMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--wait');
        break;
      case '--duration':
        if (command !== 'logs') throw new CliError(`未知参数：${arg}`);
        options.durationMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--duration');
        break;
      case '--target':
        if (!['eval', 'action', 'screenshot', 'state'].includes(command)) throw new CliError(`未知参数：${arg}`);
        options.target = requireValue(flag, inlineValue);
        break;
      case '--timeout':
        if (command !== 'eval') throw new CliError(`未知参数：${arg}`);
        options.timeoutMs = parseNonNegativeInt(requireValue(flag, inlineValue), '--timeout', '毫秒');
        break;
      case '--area':
        if (command !== 'storage') throw new CliError(`未知参数：${arg}`);
        options.area = requireValue(flag, inlineValue);
        break;
      case '--max-chars':
        if (!['storage', 'data'].includes(command)) throw new CliError(`未知参数：${arg}`);
        options.maxChars = parseNonNegativeInt(requireValue(flag, inlineValue), '--max-chars');
        break;
      case '--out':
        if (!['storage', 'data', 'state'].includes(command)) throw new CliError(`未知参数：${arg}`);
        options.out = requireValue(flag, inlineValue);
        break;
      case '--db':
        if (command !== 'data') throw new CliError(`未知参数：${arg}`);
        options.db = requireValue(flag, inlineValue);
        break;
      case '--store':
        if (command !== 'data') throw new CliError(`未知参数：${arg}`);
        options.store = requireValue(flag, inlineValue);
        break;
      case '--key':
        if (command !== 'data') throw new CliError(`未知参数：${arg}`);
        options.key = requireValue(flag, inlineValue);
        break;
      case '--limit':
        if (command !== 'data') throw new CliError(`未知参数：${arg}`);
        options.limit = parseNonNegativeInt(requireValue(flag, inlineValue), '--limit');
        if (options.limit < 1) {
          throw new CliError('--limit 必须是正整数');
        }
        break;
      case '--offset':
        if (command !== 'data') throw new CliError(`未知参数：${arg}`);
        options.offset = parseNonNegativeInt(requireValue(flag, inlineValue), '--offset');
        break;
      case '--selector':
        if (command !== 'state') throw new CliError(`未知参数：${arg}`);
        options.selector = requireValue(flag, inlineValue);
        break;
      case '--max-text':
        if (command !== 'state') throw new CliError(`未知参数：${arg}`);
        options.maxText = parseNonNegativeInt(requireValue(flag, inlineValue), '--max-text');
        break;
      case '--max-elements':
        if (command !== 'state') throw new CliError(`未知参数：${arg}`);
        options.maxElements = parseNonNegativeInt(requireValue(flag, inlineValue), '--max-elements');
        break;
      default:
        throw new CliError(`未知参数：${arg}`);
    }
  }

  if (options.help) {
    return options;
  }

  if (options.attach !== null && options.profile) {
    throw new CliError('--attach 与 --profile 不能同时使用');
  }

  // Validate command-specific positional arguments
  if (['status', 'reload', 'logs', 'action', 'data', 'state'].includes(command)) {
    if (options.positionals.length > 1) {
      throw new CliError(`${command} 最多接受一个扩展目录参数，多余的参数：${options.positionals[1]}`);
    }
    if (options.positionals.length === 1) {
      if (options.dir) {
        throw new CliError('不能同时通过 --dir 和位置参数指定扩展目录');
      }
      options.dir = options.positionals[0];
    }
    if (command === 'data') {
      if (options.store && !options.db) {
        throw new CliError('使用 --store 时必须同时指定 --db <数据库名>');
      }
      if (options.key !== null && (!options.db || !options.store)) {
        throw new CliError('使用 --key 时必须同时指定 --db 与 --store');
      }
    }
  } else if (command === 'eval') {
    if (options.positionals.length === 0) {
      throw new CliError('eval 命令缺少要执行的 JS 表达式');
    }
    options.expression = options.positionals.join(' ');
  } else if (command === 'open') {
    if (options.positionals.length !== 1) {
      throw new CliError('open 命令需要且仅需要一个 URL 或扩展相对路径');
    }
    options.url = options.positionals[0];
  } else if (command === 'screenshot') {
    if (options.positionals.length !== 1) {
      throw new CliError('screenshot 命令需要且仅需要一个输出 PNG 文件路径');
    }
    options.outputPath = options.positionals[0];
  } else if (command === 'storage') {
    const [action, ...rest] = options.positionals;
    if (!action || !['get', 'set', 'remove', 'clear'].includes(action)) {
      throw new CliError('storage 子命令动作必须是 get、set、remove 或 clear');
    }
    options.storageAction = action;
    options.storageArgs = rest;
    if (action === 'set' && rest.length !== 1 && rest.length !== 2) {
      throw new CliError('storage set 用法：storage set <JSON对象> 或 storage set <键名> <值>');
    }
    if (action === 'remove' && rest.length === 0) {
      throw new CliError('storage remove 至少需要一个键名');
    }
    if (action === 'clear' && rest.length > 0) {
      throw new CliError('storage clear 不接受额外的位置参数');
    }
  }

  return options;
}

export function parseArgs(argv) {
  const first = argv[0];
  if (first && SUBCOMMANDS.has(first)) {
    const rest = argv.slice(1);
    if (first === 'watch') {
      return parseWatchArgs(rest);
    }
    if (first === 'check') {
      return parseCheckArgs(rest);
    }
    return parseImperativeSubcommand(first, rest);
  }
  return parseWatchArgs(argv);
}
