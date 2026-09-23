# ccNexus

点击语言标题展开或收起内容。 / Click a language heading to expand or collapse its content.

<details open>
<summary><strong>简体中文</strong></summary>

ccNexus 是一个面向 Windows 的 Electron 桌面客户端，用于操作 Claude
Code。它提供聊天、会话历史、工作区文件、进程管理、供应商模式、权限控制、
MCP/Skills 管理和用量统计等功能。

## 架构

ccNexus 仅支持桌面模式，不提供独立的浏览器界面、Express broker 或
WebSocket broker。

```text
Electron 主进程
  ├─ BrowserWindow + 原生标题栏
  ├─ preload.cjs contextBridge
  └─ desktop/runtime/
       └─ daemonBridge.js
            └─ desktop/daemon/ccnexus-daemon.js
                 └─ Claude Agent SDK 持久化 query

React/Vite renderer
  └─ window.ccNexusDesktop 类型化 IPC API
```

- `desktop/main.js` 负责 Electron 生命周期、窗口、托盘、菜单、更新和 IPC
  handler。
- `desktop/preload.cjs` 只暴露经过审核的 `window.ccNexusDesktop` API。Renderer
  不能直接访问 Node.js、文件系统、子进程或 Claude SDK。
- `desktop/runtime/` 负责工作区、会话、文件、供应商、进程、提示词增强和聊天
  控制。
- `desktop/daemon/` 通过 NDJSON 协议运行持久化的 Claude Agent SDK query 进程。
- `src/` 是由 Electron 加载的 React/Vite renderer。
- `server/` 只包含桌面运行时复用的 Claude 历史、协议、请求选项和工具辅助
  模块，不是独立的服务器入口。
- `_ccgui/ccgui-src` 是行为和数据流的本地参考实现。

## 主要功能

- 流式聊天、图片附件，以及按工作区隔离的会话历史、搜索、收藏、重命名、删除和导出。
- 模型、Agent、思考强度、权限模式、流式输出和长上下文模式控制。
- 项目文件浏览、AI 文件变更跟踪与撤销，以及相关 Node.js 进程管理。
- Claude Code CLI 登录、本地设置与供应商切换，以及受控的 MCP/Skills 管理。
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
- Node.js 20 或更高版本
- pnpm
- 已安装并完成认证的 Claude Code CLI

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

直接调试 daemon：

```powershell
pnpm desktop:daemon
```

## 验证

根据修改范围先运行聚焦测试，再运行完整协议测试、类型检查、构建和补丁格式
检查：

```powershell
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
- 除非真实的 runtime signature 或进程启动条件发生变化，否则复用 daemon 的
  持久化 SDK query。
- 上下文和缓存计算必须使用真实 assistant usage，不能用聚合的 result usage 或
  renderer 估算值替代。
- 修改聊天、会话、输入、usage、进程、权限或状态行为前，先检查对应的
  `_ccgui/ccgui-src` 实现。

</details>

<details>
<summary><strong>English</strong></summary>

ccNexus is an Electron desktop client for Windows that lets you work with Claude
Code. It provides chat, session history, workspace files, process management,
provider modes, permission controls, MCP/Skills management, and usage statistics.

## Architecture

ccNexus is a desktop-only application. It does not provide a standalone browser
interface, Express broker, or WebSocket broker.

```text
Electron main process
  ├─ BrowserWindow + native title bar
  ├─ preload.cjs contextBridge
  └─ desktop/runtime/
       └─ daemonBridge.js
            └─ desktop/daemon/ccnexus-daemon.js
                 └─ Persistent Claude Agent SDK query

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
- `desktop/daemon/` runs persistent Claude Agent SDK query processes over NDJSON.
- `src/` contains the React/Vite renderer loaded by Electron.
- `server/` contains shared helpers for Claude history, protocols, request
  options, and tools used by the desktop runtime. It is not a standalone server
  entry point.
- `_ccgui/ccgui-src` is the local reference implementation for behavior and data
  flow.

## Features

- Streaming chat, image attachments, and workspace-isolated session history,
  search, favorites, renaming, deletion, and export.
- Controls for models, agents, reasoning effort, permission modes, streaming
  output, and long-context mode.
- Project file browsing, tracking and undoing AI file changes, and management of
  related Node.js processes.
- Claude Code CLI login, local settings and provider switching, and controlled
  MCP/Skills management.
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
- Node.js 20 or later
- pnpm
- Claude Code CLI installed and authenticated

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

To debug the daemon directly:

```powershell
pnpm desktop:daemon
```

## Validation

Run focused tests for the changes first, followed by the full protocol test suite,
type checking, the build, and a patch whitespace check:

```powershell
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
- Reuse the daemon's persistent SDK query unless the actual runtime signature or
  process launch conditions change.
- Calculate context usage and cache statistics from real assistant usage, never
  from aggregated result usage or renderer estimates.
- Before changing chat, session, input, usage, process, permission, or status
  behavior, check the corresponding `_ccgui/ccgui-src` implementation.

</details>
