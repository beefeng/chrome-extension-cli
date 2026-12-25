# chrome-cli

Chrome 扩展开发调试与 **AI Agent 自测闭环** CLI：支持加载未打包扩展、内容级监听自动重载、一键无头冒烟校验、实时日志采集、上下文 JS 求值、`chrome.storage` 读写、工具栏图标触发与页面截图。

零运行时依赖，要求 Node.js 22+。已在 macOS + Google Chrome 159 上完成真实端到端验证。

## 核心能力

- **两种运行模式**：新开独立 Chrome 实例（默认），或 `--attach` 附加到已开启远程调试端口的现有 Chrome。
- **内容级监听与自动重载**：递归扫描扩展目录并比较 SHA-256，支持去抖、并发安全、重载后自动刷新匹配 content script 的网页标签页（`--reload-tabs`）。
- **AI Agent 自测闭环工具箱**：
  - `check`：一键无头加载扩展、打开测试页/扩展页、触发图标、采集 `manifestErrors` / `runtimeErrors` / 未捕获异常 / console 日志，并可执行 `--eval` 断言，按检查结果返回退出码 `0/1`。
  - `status` / `reload` / `logs` / `eval` / `storage` / `data` / `state` / `open` / `action` / `screenshot`：面向正在运行的 Chrome 会话的单次命令，支持**自动发现运行中的 `chrome-cli` 会话**、**MV3 Service Worker 休眠自动唤醒**，以及**渐进式输出预算控制**（防刷爆 AI 上下文），全部支持 `--json` 结构化输出。
- **配置隔离与兜底**：默认使用独立配置目录，不碰日常 Chrome 配置；支持 `--fresh` 临时目录、`--port` 固定调试端口；`fs.watch` 不可用时自动降级轮询。

## 环境要求

- Node.js >= 22
- Chrome 或 Chromium

> 官方 Chrome 137+ 已忽略 `--load-extension` 命令行参数，本工具通过 CDP `Extensions.loadUnpacked` 加载未打包扩展，并通过 `chrome://extensions` 的 `developerPrivate.reload` 执行重载。

## 安装与快速开始

```bash
# 全局安装
npm install --global .

# 或直接运行
node ./bin/chrome-cli.js ./dist
```

## AI Agent 扩展自测闭环工作流

### 模式 A：一键无头冒烟与断言（CI / 每次改完代码自检）

```bash
chrome-cli check ./dist \
  --url http://127.0.0.1:3000 \
  --open sidepanel.html \
  --trigger-action \
  --eval 'await chrome.storage.local.get()' \
  --target sw \
  --wait 1500 \
  --json
```

- 启动临时无头 Chrome，加载扩展、打开测试网页与扩展页面、触发工具栏图标、收集所有扩展上下文（SW / 扩展页 / 内容脚本）的日志与错误。
- 任一条件失败（扩展未启用、`manifestErrors`/`runtimeErrors` 非空、扩展未捕获异常、`console.error`、`--eval` 抛错或返回 `false`）时退出码为 `1`，全部通过返回 `0`，并在结束后自动关闭 Chrome 与临时配置。

### 模式 B：常驻会话 + 交互式自测命令（边改代码边验证）

```bash
# 1. 启动监听会话（后台或独立终端），开启日志流、自动刷新标签页与 NDJSON 事件流
chrome-cli ./dist --logs --reload-tabs --url http://127.0.0.1:3000 --json

# 2. 以下所有命令会自动发现运行中的 chrome-cli 会话（也可用 --attach <端口> 显式指定）

# 查看扩展状态、活跃 SW/页面、manifest 与 runtime 错误
chrome-cli status --json

# 渐进式查看扩展数据（自动唤醒休眠 SW，默认仅返回轻量索引防刷屏）
chrome-cli data --json
# 按需分页钻取 IndexedDB，或导出完整 JSON 到文件
chrome-cli data --db my-db --store sessions --limit 10 --offset 0 --max-chars 2000 --json
chrome-cli data --db my-db --store sessions --key 1 --json

# 写入/读取/清理 chrome.storage（支持 --summary 索引、--max-chars 截断、--out 落盘）
chrome-cli storage set '{"debug":true,"endpoint":"http://127.0.0.1:8787"}' --json
chrome-cli storage get --summary --json
chrome-cli storage get endpoint --max-chars 1000 --json
chrome-cli storage get --out ./storage-dump.json --json

# 获取页面结构化状态（可见文本、交互控件、Shadow DOM 宿主、密码脱敏、webStorage 索引）
chrome-cli state --target sidepanel --json
# 用 --selector 聚焦到扩展注入的 Shadow DOM 子树（支持 >>> 链式穿透）
chrome-cli state --target test-page --selector "#agent-root >>> .panel" --max-text 1000 --json

# 在 Service Worker、扩展页或业务网页中执行 JS（支持顶层 await）
chrome-cli eval --target sw 'await chrome.storage.local.get()' --json
chrome-cli eval --target test-page 'document.querySelector("#agent-root")?.textContent' --json

# 打开扩展页或业务网页，触发扩展图标，截图供视觉检查
chrome-cli open sidepanel.html --json
chrome-cli action --target test-page --json
chrome-cli screenshot --target sidepanel ./sidepanel.png --json

# 手动重载并自动刷新匹配标签页，获取最新错误状态
chrome-cli reload --reload-tabs auto --json

# 采集 2 秒日志或持续跟踪（-f）
chrome-cli logs --duration 2000 --include-pages --json
chrome-cli logs -f --include-pages
```

## 子命令一览

| 子命令 | 用途 | 常用选项 |
| --- | --- | --- |
| `watch <目录>`（默认） | 启动或附加 Chrome，监听文件内容变化自动重载 | `--attach` `--port` `--profile` `--fresh` `--headless` `--url` `--reload-tabs` `--logs` `--include-pages` `--debounce` `--json` |
| `check <目录>` | 一键无头冒烟检查（加载、日志/错误采集、可选 `--eval` 断言） | `--attach` `--headed` `--url` `--open` `--trigger-action` `--eval` `--target` `--wait` `--no-fail-on-console-error` `--json` |
| `status [目录]` | 查看扩展状态、活跃目标与 Chrome 错误/警告 | `--attach` `--profile` `--ext` `--clear-errors` `--json` |
| `reload [目录]` | 手动触发扩展重载并返回最新错误检查 | `--attach` `--profile` `--ext` `--reload-tabs` `--wait` `--json` |
| `logs [目录]` | 采集或持续跟踪（`-f`）扩展与网页 console / 异常 | `--attach` `--profile` `--ext` `-f/--follow` `--duration` `--include-pages` `--clear-errors` `--json` |
| `eval <表达式>` | 在目标上下文执行 JS（支持顶层 `await`） | `--target`（默认 `sw`） `--no-await` `--timeout` `--attach` `--dir` `--ext` `--json` |
| `storage <动作>` | 读写 `chrome.storage`（`get` / `set` / `remove` / `clear`） | `--area` `--summary` `--max-chars` `--out` `--attach` `--dir` `--ext` `--json` |
| `data [目录]` | 渐进式查看扩展数据（默认轻量索引，自动唤醒休眠 SW，支持 IndexedDB 分页钻取） | `--db` `--store` `--key` `--limit` `--offset` `--max-chars` `--out` `--attach` `--ext` `--json` |
| `state [目录]` | 获取页面结构化状态（文本/交互控件/Shadow DOM 穿透/密码脱敏/webStorage 索引） | `--target` `--selector` `--max-text` `--max-elements` `--no-shadow` `--out` `--attach` `--ext` `--json` |
| `open <URL\|路径>` | 打开网页或扩展相对路径（如 `options.html`） | `--no-wait` `--attach` `--dir` `--ext` `--json` |
| `action [目录]` | 触发标签页上的扩展工具栏图标（`Extensions.triggerAction`） | `--target`（默认 `active`） `--attach` `--profile` `--ext` `--json` |
| `screenshot <PNG>` | 对扩展页或网页截图保存为 PNG | `--target`（默认 `active`） `--full-page` `--attach` `--dir` `--ext` `--json` |

运行 `chrome-cli <子命令> --help` 可查看每个子命令的完整参数说明。

## 附加到现有 Chrome（`--attach`）

自 Chrome 136 起，Chrome 不允许对默认用户配置目录开启远程调试，需指定独立 `--user-data-dir`：

```bash
# macOS
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.chrome-cli/attach-profile"

# 附加监听
chrome-cli --attach 9222 ./dist
```

退出监听时不会关闭现有 Chrome，仅关闭由 CLI 创建的临时后台 `chrome://extensions` 页面。

## 监听与重载规则

- 递归监听扩展目录并按 SHA-256 比较内容，仅修改 mtime 不触发重载。
- 默认忽略 `.git`、`.hg`、`.svn`、`.idea`、`.vscode`、`node_modules`、`.DS_Store`、`Thumbs.db`、`*~`、`.#*`、`*.swp`、`*.swo`、`*.swx`、`*.tmp`。
- 重载失败（如 `manifest.json` 暂时语法错误）不会退出监听，修复文件后自动恢复。
- 配合 `--reload-tabs`（默认 `auto`，读取 `manifest.json` 的 `content_scripts[].matches`）可在重载扩展后自动刷新匹配网页，使最新 content script 立即生效。

## 开发与测试

```bash
# 静态检查（语法、包入口、相对导入与循环依赖校验）
npm run lint

# 快速校验（静态检查 + 单元测试，不需要 Chrome）
npm run check

# 单元测试（不需要 Chrome）
npm run test:unit

# 端到端测试（启动真实无头 Chrome，覆盖 watch / attach / check / Agent 自测闭环）
npm run test:e2e

# 全部测试
npm test
```

环境变量：
- `CHROME_PATH`：覆盖默认 Chrome/Chromium 路径。
- `CHROME_CLI_HOME`：覆盖配置与会话目录（默认 `~/.chrome-cli`）。
- `CHROME_CLI_DEBUG=1`：将 Chrome 的 stderr 直接输出到终端。

目录结构：

```text
bin/
  chrome-cli.js                    # 可执行入口（Node >=22 校验、EPIPE 保护）
scripts/
  check.mjs                        # 零依赖静态检查（语法/入口/导入/无循环依赖）
src/
  cli.js                           # 顶层命令路由与退出码规范
  cli/
    args.js                        # 参数解析（含 help 子命令）
    help.js                        # 全局与各子命令帮助文本
    output.js                      # JSON/NDJSON 输出、--out 落盘与日志/错误格式化
  commands/
    context.js                     # 扩展目录校验与运行中会话上下文封装
    watch.js                       # watch 监听与自动重载
    check.js                       # 一键无头冒烟检查
    inspect.js                     # status / reload / logs
    interact.js                    # eval / open / action / screenshot
    storage.js                     # storage 读写与预算保护
    data-state.js                  # data / state 渐进式采集
  core/
    cdp.js                         # 轻量 CDP WebSocket 客户端（请求响应 + 事件订阅）
    chrome.js                      # Chrome 定位、启动、匹配模式、配置隔离与清理
    session.js                     # 运行中会话注册与自动发现
    extension-controller.js        # 扩展加载/重载/错误/SW 唤醒/storage/action/标签页刷新
  inspectors/
    target-inspector.js            # 日志采集器、目标解析、JS 求值、开页与截图
    data-inspector.js              # 扩展数据（storage/IndexedDB/runtime）渐进采集
    page-state-inspector.js        # 页面状态（Shadow DOM 穿透与子树聚焦）渐进采集
  watch/
    snapshot.js                    # 目录扫描、SHA-256 哈希与差异计算
    watcher.js                     # 文件监听、去抖与轮询降级
  utils/
    errors.js                      # EXIT_CODES、CliError、UsageError、CdpError
    fs.js                          # 路径规范化、~ 展开、sleep 等公共工具
    budget.js                      # 键值摘要索引、字节统计与递归截断预算控制
test/
  unit/                            # 单元测试
  e2e/                             # 真实 Chrome 端到端测试（共享 helpers.js）
```
