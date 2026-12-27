# ccNexus

点击语言标题展开或收起内容。 / Click a language heading to expand or collapse its content.

<details open>
<summary><strong>简体中文</strong></summary>

ccNexus 是面向 Windows 的桌面编程助手。新会话默认使用自研 Nexus Agent。
它直接调用 SenseNova，在本地管理对话、工具、权限与撤销。使用 Nexus 无需
安装 Claude Code、登录 Claude 或配置 `.claude`。

## 开始使用 Nexus

1. 打开项目，点击输入框下方的 **Nexus**，选择模型并输入 SenseNova API Key。
   默认模型为 `sensenova-6.9-flash`，也可输入该服务支持的其他模型 ID。
2. 输入任务。Agent 可以查找文件、搜索文本、读取 UTF-8 文件、新建文件和精确替换。
   启用自动任务计划后，当前步骤显示在输入框上方，打开 **审查 → 任务** 可查看完整计划。
   默认模式会询问写入权限，计划模式只读，编辑模式自动接受文件修改。
3. 运行单文件 `node --check`、`node --test` 或 `node` 脚本时每次都需要确认。
   审批窗口列出命令、额外只读文件和超时。输出实时显示，可点击停止。
   Node 权限限制文件读取、写入和子进程，网络仍可用。只在信任的项目中批准执行。
4. 点击 Git 图标或输入 `/changes` 在本地查看已暂存、未暂存和新增文件。
   该功能要求安装 Git 并直接打开带 `.git` 目录的仓库根目录。可在未暂存差异中
   撤销当前会话对单个文件的修改。暂存区保持原样。若文件已被其他程序修改，撤销会停止。
5. 点击笔记图标或输入 `/memory` 管理项目记忆。也可点击回复下方的 **存为记忆**，
   核对、编辑后保存。默认仅保存在本机。
6. 点击输入区的 token 数或输入 `/context`，查看最近一次调用和本会话的累计用量、
   缓存命中率及摘要用量。供应商未提供缓存数据时显示“未报告”。

## 模型代理

在输入框下方的 **Nexus** 旁点击 **代理**。首次使用时填写代理软件正在监听的端口或地址，
点 **保存并开启**。以后点击开关即可切换代理和直连。点击旁边的下拉箭头或打开
**设置 → 基础配置 → 模型代理** 可以修改地址。

- 只填 `7890` 等同于 `http://127.0.0.1:7890`。也支持 `主机:端口`、`https://主机:端口`
  和 `socks5://127.0.0.1:1080` 等地址。请使用实际端口，当前仅支持无需账号密码的代理。
- 默认直连。开关由你手动控制，切换模型或项目时保持原选择。下一轮聊天、规划、
  子代理和摘要沿用同一路径，AI 提示词增强在发起时读取设置。代理失败会报错，避免绕过代理直连。
- 地址和开关保存在本机 `~/.ccnexus/model-proxy.json`。仅影响模型请求，系统网络设置、
  网页搜索和应用更新保持原样。

## 按项目选择自动功能

打开 **设置 → Nexus 功能**，也可从 `/memory` 或 `/evolve` 右上角进入。
本页所有开关默认关闭，设置按项目保存，从下一轮生效。**全部关闭** 保留会话、记忆和待审复盘。

- **对话与协作** 可分别开启自动列出任务计划、自动分派子代理和子代理繁忙重试。
  手动使用 `/team` 或 `/goal` 只影响本轮，原有写入、合并和命令审批规则继续生效。
- **上下文与记忆** 可开启长会话自动摘要、自动检索项目记忆、统计记忆引用和记录未完会话。
  引用统计需要先开启检索。固定约定在 `/memory` 单独设置，升级会保留之前的选择。
- **任务复盘** 首次打开自主进化时同时开启成功流程提炼和未解决问题分析，之后可以单独调整。
  开启复盘不会自动开启记忆检索。

旧消息过长或图片过多时，默认只发送可容纳的最近完整轮次和当前输入，并提示省略的消息数。
启用 **长会话自动摘要** 后，Nexus 可以额外调用一次模型生成可展开的摘要，产生相应用量。
摘要只处理旧文本，图片以占位符代替，超长文本可能节选首尾。当前输入和本地完整历史
都会保留。重新打开会话可复用摘要，撤销摘要涵盖的修改会使相应摘要失效。

密钥经 Electron safeStorage 加密保存在本机 `~/.ccnexus/sensenova.json`。
任务、附件及工具结果会发给 SenseNova。会话和撤销记录以明文 JSONL 保存在
`~/.ccnexus/nexus/` 的工作区子目录中。请勿发送包含敏感信息的任务或附件。

## 项目记忆

- **固定约定** 启用后，从下一轮起，每轮都发给主代理和子代理。可以随时停用或清空。
- **记忆库** 可保存项目知识、经验和任务。开启自动检索后，仅本机的记录和已完成的任务仍不参与检索。
  选择 **主代理独用** 后，匹配时由主代理独立完成本轮，关闭分派。`/team`、`/goal` 和协作重试会跳过独用记忆。
  选择 **团队检索** 后，主代理可匹配，
  子代理也会按各自接到的任务单独匹配。每个代理最多使用 3 条，标题和正文共计最多 2,400 字符。
  本机按关键词检索，无需额外调用模型。匹配的内容计入请求输入，可在 `/context` 查看本轮引用的标题和代理。
- 开启 **记录未完会话** 后，**未完会话** 列出当前项目已记录的未完成计划、尚未完成的最新目标和最近一批仍有待办的协作任务。
  选择 **返回会话** 查看原对话，或 **存为任务** 后在其他会话中 **填入输入框**。
  填入后仍需自行发送。标记记忆里的任务为已完成不会更改原会话的计划。

固定约定和记忆库以明文保存在 `~/.ccnexus/nexus/<工作区标识>/` 的 `memory.json` 和
`memories.json`。请勿填写密钥。共享范围控制直接检索，模型可能在回复或分派任务时复述内容。
修改、删除或停用从下一轮生效，已经发出的内容和历史回复会保留。

## 复盘与经验复用

输入 `/evolve`，或在 **项目记忆 → 复盘待审** 查看当前项目的建议。启用自主进化后，复盘在任务结束时生成，
不单独调用模型。普通聊天、审批被拒和用户中止的操作不会自动生成复盘。

1. 有实际验证记录时，Nexus 会根据命令失败、修复后复测、文件修改和独立审查结果整理建议。
   `/goal` 的主代理也可以在收尾时提出可复用的步骤。模型建议可能有误，点击 **审查** 对照执行记录，
   或通过 **来源会话** 查看完整过程。
2. 编辑标题和内容，选择 **经验** 或 **流程**，核对共享范围后点击 **采纳并保存**。
   默认为 **仅本机**。开启自动检索并选择 **团队检索** 后，新目标和子代理可以在任务相关时参考这条记录。
   复用流程仍需核对当前文件、批准相应操作并重新验证。无需保留的建议可以直接忽略。
3. 启用 **统计记忆引用** 后，打开已采纳的记忆，可查看当前版本被引用的轮数和关联目标的完成、暂停次数。
   一轮内多个代理引用同一条记录只计一次。引用次数不能证明建议正确或有效。

待审复盘保存在对应会话的本地 JSONL 中，不参与模型检索。撤销涉及的修改会移除待审复盘。
删除会话会移除其待审内容和引用统计。已采纳的内容独立保存在项目记忆库，可自行修改、停用或删除。
这些数据均以明文保存在本机，请在采纳前检查敏感信息。

## 自主规划与执行

点击输入框上方的靶心按钮，或用 `/goal` 描述目标和验收条件。例如

```text
/goal 修复 utils.cjs 里的求和逻辑。用 node --test sum.test.cjs 复现问题，修复后用同一命令验证。保留现有接口。
```

- 主代理先确定交付类型和验收条件，再安排探索、开发、测试和审查。每批任务卡片显示依赖、
  状态和调整原因。点击 **工作台** 可查看每个角色的工具和结果。
- 开发代理在独立草稿中修改。你选择合并后，测试代理才会检查新代码。
  每条 Node 命令都需要批准。计划模式下只允许探索和审查。
- 合并代码后，独立审查代理会检查文件或差异，并对照实际修改和命令结果。
  测试失败后，改跑其他命令不能代替原命令。后续修改会使先前的测试结果失效。
  主代理可据此重新分配工作，但不能自动越过拒绝、取消或未选中的草稿。
- 每次最多 3 批、共 6 个子代理，自动审查也占名额。每次决策和子代理调用都可能消耗额度。
  点击 token 数或输入 `/context` 可查看规划和执行用量。
- 缺少证据或预算不足时，目标会暂停。已合并的修改仍可查看和撤销。
  从历史记录或已开启的 **项目记忆 → 未完会话** 返回原对话，补充信息后重新用 `/goal` 发起任务。
  打开历史不会自动执行。普通协作的 `/retry-team` 不会重放目标中的旧批次。

## 多智能体协作

点击输入框上方的多人图标，或输入 `/team` 加任务，例如
`/team 并行梳理登录流程和异常处理。等两项都完成，再根据两份报告审查测试覆盖。`
普通对话默认由主代理独立完成。开启自动分派后，可用 `/solo` 加任务关闭本轮分派。

- 探索和审查代理只读，最多 3 个并行。计划模式只开放这两种角色。
  测试代理单独运行，每次运行 Node 命令都要先获得批准。
- 点击协作卡片中的 **工作台** 查看任务依赖图。点击节点可查看模型、用量、
  工具记录、文件和结果，运行中可以停止单项任务。
- `/team` 中，最多 3 个开发代理可以在各自的内存草稿中并行修改文件。
  `Read`、`Glob` 和 `Grep` 可查看自己的修改，Git 工具查看磁盘上的项目。
  普通对话由主代理决定是否启用独立草稿，未启用时开发代理依次编辑项目。
- 在 **审查开发草稿** 中选择任务并查看文件差异。即使已启用自动接受编辑，
  草稿仍需点击 **合并所选** 才能写入项目。两个方案涉及同一路径时只能选一个。
  文件内容发生变化会阻止对应草稿合并，依赖未合并任务的测试不会执行。
  退出应用会丢弃未合并的草稿内容，重新打开会话后可重试未完成的任务。
- 主代理每批最多分派 4 项，每轮总共 6 项。每个子代理最多请求模型 8 次、调用工具
  16 次，不能继续分派。子代理共享当前工作区，各自接收分派任务、
  已启用的固定约定、命中的团队记忆和直接前置任务的报告。主代理写进任务的对话信息也会发给相应子代理。
- 在 **Nexus → 子代理模型** 为每个角色选择或填写 SenseNova 模型 ID。
  留空则跟随主模型。各角色共用同一密钥。重试时采用当前设置，已完成的报告保留原模型记录。
- 协作卡片中的 `← #1、#2` 表示等待第 1、2 项完成。前置任务失败或停止时，
  依赖它的任务显示为「受阻」，独立任务可以继续。拒绝审批会停止整轮。
- 任务中断后，可在原会话点击 **重试未完成项**，或单独发送 `/retry-team`
  继续最近一个未完成的批次。已经完成的任务复用原报告，未完成项从任务开头重试，
  编辑和命令重新审批。已撤销过该批次的修改时，请重新分派。
- 开启 **子代理繁忙重试** 后，服务返回 429、502、503 或 504 时，每个子代理在请求次数上限内最多自动重试一次。
  网络中断、命令失败和权限拒绝不会触发该机制。
- 点击协作卡片里的停止按钮可取消单项，输入框的停止按钮结束整轮。打开
  **审查 → 子代理** 可查看工具记录，开发代理的文件编辑可在父会话撤销。
  子代理调用会产生额外用量，已计入 `/context` 会话合计并单列。使用多个模型时，
  还会分模型显示有用量记录的请求次数和 Token 总数。

主代理、子代理和提示词增强直接连接 SenseNova。安装和打包均无需 Claude Agent SDK。
旧 Claude 会话保留为只读历史，新任务不会自动发送这些历史记录。

## 架构

ccNexus 仅支持桌面模式，不提供独立的浏览器界面、Express broker 或
WebSocket broker。

```text
Electron 主进程
  ├─ BrowserWindow + 原生标题栏
  ├─ preload.cjs contextBridge
  ├─ desktop/agent/ → SenseNova + 本地工具 + 工作区会话
  └─ desktop/runtime/ → 工作区、会话与 IPC 路由

React/Vite renderer
  └─ window.ccNexusDesktop 类型化 IPC API
```

- `desktop/main.js` 负责 Electron 生命周期、窗口、托盘、菜单、更新和 IPC
  handler。
- `desktop/preload.cjs` 只暴露经过审核的 `window.ccNexusDesktop` API。Renderer
  不能直接访问 Node.js、文件系统、子进程或 Claude SDK。
- `desktop/runtime/` 负责工作区、会话、文件、供应商、进程、提示词增强和聊天
  控制。
- `desktop/agent/team.js` 管理子任务调度、工具权限与结果汇总。
- `desktop/agent/drafts.js` 管理开发代理的独立文件视图、冲突检查和合并。
- `src/` 是由 Electron 加载的 React/Vite renderer。
- `server/` 只包含桌面运行时复用的 Claude 历史、协议、请求选项和工具辅助
  模块，不是独立的服务器入口。
- `_ccgui/ccgui-src` 是行为和数据流的本地参考实现。

## 主要功能

- 流式聊天、图片附件，以及按工作区隔离的会话历史、搜索、收藏、重命名、删除和导出。
- 模型、智能体角色、权限模式、多智能体协作及上下文压缩。
- 项目文件浏览、AI 文件变更跟踪与撤销，以及相关 Node.js 进程管理。
- 旧 Claude 历史和受控的 MCP/Skills 管理独立于 Nexus 运行时。
- 上下文用量、Token、成本和缓存统计，以及任务、工具调用与权限状态展示。
- 原生 Windows 标题栏、系统托盘、主题、自定义背景和应用更新。

## HTML 文件预览

在左侧工作区文件树中选择 `.html` 或 `.htm` 文件，右侧会默认展示页面预览。
通过顶部的“源码”切换到编辑模式，修改后可保存，或切回“预览”查看当前草稿。
预览工具栏的刷新按钮会重新运行页面，并重新读取引用的本地资源。

预览支持内联样式、脚本，以及直接引用的工作区图片、CSS 和 JavaScript 文件。
页面在隔离环境中运行，不开放网络请求或桌面 API；依赖远程 CDN、后端接口、
模块导入或 CSS 相对资源的页面可能无法完整显示。无法加载的直接引用资源会显示数量提示。

## 调整界面布局

拖动面板边界上的短手柄，可以调整左右侧栏宽度、最近任务区域高度、输入区域高度，
以及设置导航宽度。拖动时显示位置参考线，松手后应用尺寸，避免长对话和 HTML 动画在拖动时反复重排。
尺寸会保存在 ccNexus 的本地界面状态中；窗口变小时会自动限制尺寸。
手柄支持方向键微调、Shift + 方向键快速调整，双击或按 Home / Enter 恢复默认。
手柄、分隔线与选中状态跟随深色/浅色主题，也保留自定义背景的透出效果。

## 环境要求

- Windows
- Node.js 22.14 或更高版本，推荐 Node.js 24
- pnpm
- Nexus 使用 SenseNova API Key。

## 开发

安装依赖，并同时启动 Vite renderer 和 Electron：

```powershell
pnpm install
pnpm desktop:dev
```

开发模式下，renderer 由 `http://127.0.0.1:5000` 提供并由 Electron 加载。
如果只启动 Electron 主进程，需要先在另一个终端启动 Vite：

```powershell
pnpm exec vite --port 5000 --host 127.0.0.1
pnpm desktop:host
```

## 验证

根据修改范围先运行聚焦测试，再运行完整协议测试、类型检查、构建和补丁格式
检查：

```powershell
node --test tests\nexus-agent.test.mjs
node tests\context-usage.test.mjs
node tests\claude-history.test.mjs
node tests\assistant-turn.test.mjs
node tests\chat-protocol.test.mjs
node tests\chat-view-session-restore.test.mjs
node tests\desktop-chat-ipc.test.mjs
node tests\desktop-session-ipc.test.mjs
node tests\desktop-config-ipc.test.mjs
node tests\desktop-usage-statistics.test.mjs
node tests\markdown-table.test.mjs
node tests\file-changes-management.test.mjs
node tests\desktop-titlebar.test.mjs

pnpm test:protocol
pnpm exec tsc --noEmit
pnpm build
git diff --check
```

测试使用 Node.js 原生 test runner，位于 `tests/` 目录。需要模拟 Claude 配置
的测试和诊断必须使用隔离的临时目录，不要写入真实用户配置目录。

## 打包

```powershell
pnpm desktop:pack
pnpm desktop:dist
```

`desktop:pack` 生成未打包的 Windows 应用，`desktop:dist` 生成 NSIS 安装包，
输出位于 `release/`。Windows 安装包必须使用
`ccNexus-Setup-<version>.exe` 命名；更新元数据和对应的 `.exe.blockmap` 也必须
使用完全一致的文件名。

## 项目规范

- 保持 preload IPC 边界足够窄，Renderer 的能力必须通过
  `window.ccNexusDesktop` 使用。
- Claude 配置、供应商文件、凭据、OAuth 数据和项目 `.claude` 内容默认只读。
  MCP/Skills 管理是受控例外，写入时必须保留无关字段并校验路径。
- 保持会话和工作区隔离，拒绝来自旧会话的历史、SDK、usage、权限和工具事件。
- 子代理不得跨工作区或跨会话读取任务。主进程必须校验会话、轮次、批次和代理 ID。
- 上下文和缓存计算必须使用真实 assistant usage，不能用聚合的 result usage 或
  renderer 估算值替代。
- 修改聊天、会话、输入、usage、进程、权限或状态行为前，先检查对应的
  `_ccgui/ccgui-src` 实现。

</details>

<details>
<summary><strong>English</strong></summary>

ccNexus is a desktop coding assistant for Windows. New chats default to Nexus
Agent, which calls SenseNova directly and manages its own conversations, tools,
permissions and undo history. Nexus runs without Claude Code, Claude credentials
or a `.claude` directory.

## Getting started with Nexus

1. Open a workspace, click **Nexus** under the composer and enter a SenseNova API
   key. Choose a model or enter its ID. The default is `sensenova-6.9-flash`.
2. Ask the agent to find, search, read, create or edit UTF-8 files. Default mode
   asks before writes. Plan mode is read-only. Edit mode accepts file changes.
   With automatic task lists enabled, the current step appears above the
   composer. Open **Review → Tasks** for the full plan.
3. Each single-file `node --check`, `node --test` or `node` script requires
   approval. Review the command, extra readable files and timeout. Output
   streams in the chat and Stop cancels execution. Node restricts file access
   and child processes. Networking is still available. Only run trusted code.
4. Click the Git icon or type `/changes` to inspect staged, unstaged and
   untracked files locally. Install Git and open a repository root with a
   `.git` directory. Undo reverts this session's edits to the selected file,
   leaves the index alone and stops if the file changed externally.
5. Select the notebook icon or type `/memory` to manage project memory.
   Use **存为记忆** below a reply to review and save its text. New entries
   are local by default.
6. Click the token count or type `/context` to compare the last call with
   session totals, including cache hits and summary usage. Missing cache data
   is marked as unreported.

## Model proxy

Click **Proxy** beside **Nexus** under the composer. Enter the port or address
of a running proxy and choose **Save and enable**. Use the switch to return to
a direct connection. Edit the address using the arrow or **Settings → Basic →
Model proxy**.

- A port such as `7890` means `http://127.0.0.1:7890`. You can also enter
  `host:port`, `https://host:port` or `socks5://127.0.0.1:1080`. Use a proxy
  that requires no username or password.
- The switch defaults to off and retains its last value across models and
  projects. A turn uses one route for chat, planning, workers and summaries.
  Prompt enhancement reads the route when started. Proxy failures stop the
  request without a direct retry.
- Settings live in `~/.ccnexus/model-proxy.json`. System networking, web
  research and updates keep their existing routes.

## Choosing automatic features per project

Open **Settings → Nexus features** or follow the link from `/memory` or
`/evolve`. All switches on this page start off. Changes apply to the next turn
in this project. **Turn all off** keeps sessions, memories and pending drafts.

- **Chat and collaboration** controls task lists, delegation and busy worker
  retries. Explicit `/team` and `/goal` requests still work for a single turn.
  Existing approvals for edits, merges and commands remain in effect.
- **Context and memory** controls summaries, recall, reference counts and
  unfinished work. Counting requires recall. Pinned notes keep their separate
  switch in `/memory` and retain the user's previous choice.
- **Task reflections** enables both successful workflows and unresolved
  issues on first use. You can then adjust them separately. Automatic recall
  remains independent.

When history exceeds local limits, Nexus sends the latest complete turns
that fit plus the current input and reports how many messages it omitted.
With automatic summaries enabled, Nexus can make an additional model call
to summarize earlier turns. This consumes tokens. The summary input
uses placeholders for images and may include only the beginning and end of very
long transcripts. The current input and full local history stay intact. Reopening
a chat reuses its summary. Undoing a covered change invalidates that summary.

Electron safeStorage encrypts the key in `~/.ccnexus/sensenova.json`. SenseNova
receives messages, attachments and tool output. Conversation and undo records
are plain JSONL under a per-workspace directory in `~/.ccnexus/nexus/`. Keep
sensitive data out of tasks and attachments.

## Project memory

- Enable **固定约定** to include a pinned note in every coordinator and worker
  request starting on the next turn. Disable it or clear the text at any time.
- **记忆库** stores project facts, lessons and tasks. Automatic recall skips
  local-only entries and completed tasks. A match on **主代理独用** disables
  delegation for that turn. Explicit teams, goals and retries skip these entries.
  With **团队检索**, the coordinator and workers independently match
  entries to their own assignments. Each agent gets up to three matches with
  a combined limit of 2,400 characters for titles and text. Local keyword
  search makes no model calls. Matches consume input tokens. Use `/context`
  to see which entries each agent received on the latest turn.
- With indexing enabled, **未完会话** lists recorded open plan steps, a pending latest goal and the most
  recent unfinished batch in each session. **返回会话** reopens the conversation. **存为任务**
  creates an editable task that **填入输入框** can insert into another chat.
  Review and send it manually. Completing the saved task leaves the original
  session's plan unchanged.

Pinned notes and entries are plain text in `memory.json` and `memories.json`
under `~/.ccnexus/nexus/<workspace-id>/`. Keep secrets out of both files.
Sharing controls automatic retrieval. Models may repeat details in replies
or assignments. Changes apply on the next turn and leave existing messages
and requests intact.

## Reviewing and reusing lessons

Type `/evolve` or open **项目记忆 → 复盘待审** to review suggestions in this
workspace. With self-improvement enabled, Nexus derives drafts from failed checks, successful reruns,
published changes and independent reviews. The coordinator can also propose
a reusable method in its closing `/goal` decision. This adds no separate
model request. Plain conversation, denied approvals and cancelled work do
not produce drafts.

Use **审查** to compare a suggestion with recorded actions. The original
session is available through **来源会话**. Edit a draft as a lesson or workflow,
choose its scope and select **采纳并保存**. New entries default to local use.
Enable automatic recall and select **团队检索** for relevant goals and workers to consult the entry on
future turns. A workflow cannot execute tools, grant permission or skip
checks. Use **忽略** to dismiss a suggestion.

Pending drafts are plain text in the source session's JSONL header. They
are excluded from recall. Undoing the source edit removes a pending draft.
Deleting a session removes its pending items and usage counts. Approved
entries remain in the workspace library. Check for sensitive data before
approval. Optional reference counts show distinct turns and related goal outcomes for
the current version. They do not establish that a workflow was effective.

## Autonomous planning and execution

Click the target icon or start a message with `/goal`. Describe the desired result
and how to verify it. For example, try this in a project with the named files.

```text
/goal Fix addition in utils.cjs. Reproduce the failure with node --test sum.test.cjs and run the same check after the fix. Keep the public API intact.
```

The coordinator sets acceptance criteria, assigns specialists and revises
the next batch based on observed results. The task cards show the plan,
dependencies, changes in direction and review verdict. Open **工作台** to
inspect individual assignments.

Developers use private drafts. You approve merges and each Node command.
Testers wait for developers, and an independent reviewer inspects merged
files or diffs alongside the actual edits and command results. Failed checks
must pass on the same command. Later edits invalidate earlier checks.
Plan mode permits read-only analysis. Declining approval or stopping a task
prevents automatic replanning.

Each goal has up to three batches and six specialists including automatic
reviews. Decisions and worker calls consume tokens. Use `/context` to inspect
usage. A paused goal retains approved edits and the normal undo controls.
Reopen it from history or the optional **项目记忆 → 未完会话** list and submit a new `/goal`
when ready. Loading history never executes work, and `/retry-team` excludes
goal batches.

## Multi-agent collaboration

Click the people icon or enter `/team` followed by a task such as
`/team Trace sign-in and error handling in parallel. Once both finish, review test coverage using both reports.`
Ordinary chats use a single agent by default. If automatic delegation is
enabled, prefix a task with `/solo` to disable it for that turn.

- Up to three explorers and reviewers can read the project concurrently.
  Plan mode allows only these roles. Testers run exclusively and request
  approval for each Node command.
- Open **工作台** on the team card to view dependencies, model usage, files
  and tool logs. Select a node to inspect or stop its assignment.
- In `/team`, up to three independent developers can work in private in-memory
  drafts. Read, Glob and Grep include each worker's edits. Git tools inspect
  the on-disk project. Ordinary chats may opt into drafts. Otherwise developers
  edit the project sequentially.
- Inspect diffs in **审查开发草稿**. Select proposals and click **合并所选**
  to apply them, even in accept-edits mode. Overlapping paths require a choice.
  A changed file blocks its proposal. Dependent checks wait for a successful
  merge. Unmerged drafts disappear on exit. Reopen the session to retry.
- A batch has up to four assignments, with six per turn. Each specialist has
  up to eight model requests and sixteen tool calls. Specialists cannot
  delegate. They share the workspace. Each receives
  its assignment, any context the coordinator selects, the enabled pinned note,
  matching team entries and reports from its direct prerequisites.
- In **Nexus → 子代理模型**, enter a SenseNova model ID per role or leave it
  blank to inherit the main model. All roles share the same API key. Retries
  use the current settings. Reused reports retain their original model IDs.
- On the team card, `← #1, #2` means that both tasks must succeed first.
  Failed or cancelled prerequisites block their dependants. Independent work
  continues unless approval is denied, which stops the turn.
- In the original session, click **重试未完成项** to retry that batch, or
  send `/retry-team` to resume the most recent unfinished batch. Completed
  reports are reused. Unfinished assignments start again with fresh approvals
  for edits and commands. After undoing an edit, request a new batch.
- With busy worker retries enabled, each worker may retry one rejected model request for HTTP 429, 502, 503 or
  504 within its call limit. Network interruptions, command failures and
  permission denials never trigger this retry.
- Stop one assignment on its card or stop the whole turn in the composer.
  **Review → Subagents** shows tool records. Undo edits in the parent chat.
  `/context` includes extra agent requests in session totals and breaks out
  their token usage. When several models are used, the dialog groups requests
  with reported usage and token totals by model.

The coordinator, specialists and prompt enhancer use SenseNova directly.
Installation and packaging require no Claude Agent SDK. Existing Claude
chats remain readable. Their history is never forwarded automatically.

## Architecture

ccNexus is a desktop-only application. It does not provide a standalone browser
interface, Express broker, or WebSocket broker.

```text
Electron main process
  ├─ BrowserWindow + native title bar
  ├─ preload.cjs contextBridge
  ├─ desktop/agent/ → SenseNova + local tools + workspace sessions
  └─ desktop/runtime/ → workspace, sessions and IPC routing

React/Vite renderer
  └─ window.ccNexusDesktop typed IPC API
```

- `desktop/main.js` manages the Electron lifecycle, windows, system tray, menus,
  updates, and IPC handlers.
- `desktop/preload.cjs` exposes only the reviewed `window.ccNexusDesktop` API.
  The renderer cannot access Node.js, the filesystem, child processes, or the
  Claude SDK directly.
- `desktop/runtime/` manages workspaces, sessions, files, providers, processes,
  prompt enhancement, and chat control.
- `desktop/agent/team.js` schedules specialists, scopes their tools and collects reports.
- `desktop/agent/drafts.js` manages per-developer file views, conflicts and merges.
- `src/` contains the React/Vite renderer loaded by Electron.
- `server/` contains shared helpers for Claude history, protocols, request
  options, and tools used by the desktop runtime. It is not a standalone server
  entry point.
- `_ccgui/ccgui-src` is the local reference implementation for behavior and data
  flow.

## Features

- Streaming chat, image attachments, and workspace-isolated session history,
  search, favorites, renaming, deletion, and export.
- Model selection, role and permission controls, delegation and context compression.
- Project file browsing, tracking and undoing AI file changes, and management of
  related Node.js processes.
- Legacy history and MCP/Skills management remain separate from Nexus execution.
- Context usage, token, cost, and cache statistics, along with task, tool call,
  and permission status.
- Native Windows title bar, system tray, themes, custom backgrounds, and app
  updates.

## HTML File Preview

Select an `.html` or `.htm` file in the workspace file tree on the left to open
its page preview on the right. Use **Source** (源码) at the top to edit the file,
then save your changes or switch back to **Preview** (预览) to view the current
draft. The refresh button reruns the page and reloads its referenced local assets.

The preview supports inline styles and scripts, as well as directly referenced
workspace images, CSS, and JavaScript files. Pages run in an isolated environment
without network requests or desktop API access. Pages that rely on remote CDNs,
backend APIs, module imports, or relative assets inside CSS may not display fully.
A count indicates directly referenced assets that could not be loaded.

## Adjusting the Layout

Drag the short handles along panel boundaries to resize the left and right
sidebars, recent tasks area, input area, and settings navigation. A guide line
appears while dragging; the size is applied when you release the handle to avoid
repeated layout work in long conversations and animated HTML previews.

Sizes are saved in ccNexus's local UI state and constrained automatically when
the window becomes smaller. Use arrow keys for fine adjustments, Shift + arrow
keys for larger steps, or double-click the handle or press Home / Enter to restore
the default. Handles, dividers, and selected states follow the light or dark theme
while allowing custom backgrounds to remain visible.

## Requirements

- Windows
- Node.js 22.14 or later, preferably Node.js 24
- pnpm
- A SenseNova API key for Nexus.

## Development

Install dependencies and start the Vite renderer and Electron together:

```powershell
pnpm install
pnpm desktop:dev
```

In development, Electron loads the renderer from `http://127.0.0.1:5000`.
To start the Electron main process separately, first start Vite in another terminal:

```powershell
pnpm exec vite --port 5000 --host 127.0.0.1
pnpm desktop:host
```

## Validation

Run focused tests for the changes first, followed by the full protocol test suite,
type checking, the build, and a patch whitespace check:

```powershell
node --test tests\nexus-agent.test.mjs
node tests\context-usage.test.mjs
node tests\claude-history.test.mjs
node tests\assistant-turn.test.mjs
node tests\chat-protocol.test.mjs
node tests\chat-view-session-restore.test.mjs
node tests\desktop-chat-ipc.test.mjs
node tests\desktop-session-ipc.test.mjs
node tests\desktop-config-ipc.test.mjs
node tests\desktop-usage-statistics.test.mjs
node tests\markdown-table.test.mjs
node tests\file-changes-management.test.mjs
node tests\desktop-titlebar.test.mjs

pnpm test:protocol
pnpm exec tsc --noEmit
pnpm build
git diff --check
```

Tests use the native Node.js test runner and live in `tests/`. Tests and diagnostics
that need mock Claude configuration must use isolated temporary directories and
must not write to real user configuration directories.

## Packaging

```powershell
pnpm desktop:pack
pnpm desktop:dist
```

`desktop:pack` creates an unpacked Windows application. `desktop:dist` creates an
NSIS installer. Both write their output to `release/`. Windows installers must be
named `ccNexus-Setup-<version>.exe`; update metadata and the corresponding
`.exe.blockmap` must reference exactly the same installer filename.

## Project Guidelines

- Keep the preload IPC surface narrow. Renderer capabilities must go through
  `window.ccNexusDesktop`.
- Claude configuration, provider files, credentials, OAuth data, and project
  `.claude` content are read-only by default. MCP/Skills management is a controlled
  exception: writes must preserve unrelated fields and validate paths.
- Keep sessions and workspaces isolated. Reject history, SDK, usage, permission,
  and tool events from stale sessions.
- Scope specialist activity by workspace, session, turn, batch and agent IDs.
- Calculate context usage and cache statistics from real assistant usage, never
  from aggregated result usage or renderer estimates.
- Before changing chat, session, input, usage, process, permission, or status
  behavior, check the corresponding `_ccgui/ccgui-src` implementation.

</details>
