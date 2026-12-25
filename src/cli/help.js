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

export const HELP_TEXT = `chrome-cli — Chrome 扩展开发调试与 AI Agent 自测闭环 CLI

用法:
  chrome-cli [选项] <扩展目录>                启动监听并在文件变化时自动重载（等同 watch）
  chrome-cli <子命令> [选项] [参数]           执行单次自测、状态检查、日志、求值等调试命令
  chrome-cli help [子命令]                    显示全局或指定子命令的帮助信息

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
  -h, --help                   显示帮助（支持 chrome-cli help <子命令> 或 <子命令> --help）
  -v, --version                显示版本

示例:
  chrome-cli ./dist --logs --reload-tabs
  chrome-cli check ./dist --url http://127.0.0.1:3000 --eval "Boolean(chrome.runtime.id)" --json
  chrome-cli data --json
  chrome-cli state --target sidepanel --json
  chrome-cli eval --target sw "await chrome.storage.local.get()" --json`;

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
