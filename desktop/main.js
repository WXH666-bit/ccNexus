import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  safeStorage,
  session,
  shell,
  Tray,
} from 'electron';
import electronUpdater from 'electron-updater';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopRuntime } from './runtime/index.js';
import { createDesktopChatController } from './runtime/chatController.js';
import { createNexusAgent } from './agent/controller.js';
import { createNexusConnection } from './agent/connection.js';
import { complete } from './agent/completions.js';
import { createDesktopSessionController } from './runtime/sessionController.js';
import { createAppUpdater } from './update/appUpdater.js';
import { configureUpdaterNetwork } from './update/updateNetwork.js';
import { hideDefaultApplicationMenu } from './runtime/windowMenu.js';
import { LocalConfigService } from './runtime/localConfigService.js';
import { createPromptEnhancementService } from './runtime/promptEnhancementService.js';
import { DesktopSessionService, visibleSessionMessages } from './runtime/sessionService.js';
import { createPromptEnhancementUsageStore } from './runtime/promptEnhancementUsageStore.js';
import { WorkspaceFileService } from './runtime/workspaceFiles.js';
import { AppearancePreferences } from './runtime/appearancePreferences.js';
import { McpStatusService } from './runtime/mcpStatusService.js';
import { createWebResearchService } from './runtime/webResearchService.js';
import {
  DEFAULT_WINDOW_CLOSE_BEHAVIOR,
  WINDOW_CLOSE_BEHAVIORS,
  WindowPreferences,
  shouldMinimizeToTray,
} from './runtime/windowPreferences.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { autoUpdater } = electronUpdater;
const preloadPath = path.join(__dirname, 'preload.cjs');
const indexHtml = path.resolve(__dirname, '../dist/index.html');
const desktopHomeDir = process.env.HOME || os.homedir() || process.cwd();
const appDataDirectory = path.join(desktopHomeDir, '.ccnexus');
const desktopStateFile = path.join(appDataDirectory, 'desktop-state.json');
const appearanceStateFile = path.join(appDataDirectory, 'appearance.json');
const appearanceBackgroundFile = path.join(appDataDirectory, 'chat-background');
const windowPreferencesFile = path.join(appDataDirectory, 'window-preferences.json');
const appIconPath = path.resolve(__dirname, app.isPackaged ? '../dist/ccnexus-logo.png' : '../public/ccnexus-logo.png');
const FALLBACK_TRAY_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const runtime = createDesktopRuntime({
  cwd: process.cwd(),
  provider: 'nexus',
});
const workspaceFiles = new WorkspaceFileService({ cwd: process.cwd(), stateFile: desktopStateFile });
const appearancePreferences = new AppearancePreferences({
  stateFile: appearanceStateFile,
  backgroundFile: appearanceBackgroundFile,
});
const windowPreferences = new WindowPreferences({ stateFile: windowPreferencesFile });
const localConfig = new LocalConfigService();
const mcpStatus = new McpStatusService();
const webResearch = createWebResearchService({
  env: process.env,
  fetch: (input, init) => net.fetch(input, { ...init, bypassCustomProtocolHandlers: true }),
});
const promptEnhancementUsageStore = createPromptEnhancementUsageStore({ homeDir: desktopHomeDir });
const nexusConnection = createNexusConnection(appDataDirectory, safeStorage);
const promptEnhancementService = createPromptEnhancementService({
  generate: complete,
  connection: nexusConnection,
  workspaceFiles,
});
const desktopSessions = new DesktopSessionService({
  homeDir: desktopHomeDir,
  cwd: process.cwd(),
  promptEnhancementUsage: promptEnhancementUsageStore,
});
const sessionController = createDesktopSessionController({
  sessions: desktopSessions,
});
const nexus = createNexusAgent({ sessions: desktopSessions, workspaceFiles, localConfig, connection: nexusConnection });
const chatController = createDesktopChatController({
  runtime,
  nexus,
  sessions: desktopSessions,
  localConfig,
  workspaceFiles,
});

let mainWindow = null;
let currentAppearance = { theme: 'dark' };
let currentWindowPreferences = { closeBehavior: DEFAULT_WINDOW_CLOSE_BEHAVIOR };
let tray = null;
let isQuitting = false;
let cleanupComplete = false;
let cleanupPromise = null;
const TITLE_BAR_HEIGHT = 42;
const BASE_WINDOW_WIDTH = 1280;
const BASE_WINDOW_MIN_WIDTH = 960;
const RESEARCH_RAIL_WIDTH = 48;
const TITLE_BAR_THEMES = {
  dark: { color: '#1e1f22', symbolColor: '#9aa0a6' },
  light: { color: '#ffffff', symbolColor: '#5f6368' },
};
const appUpdater = createAppUpdater({
  autoUpdater,
  isPackaged: app.isPackaged,
  currentVersion: app.getVersion(),
  emit: state => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:update-status', state);
    }
  },
});

function applyWindowTheme(theme) {
  const palette = theme === 'light' ? TITLE_BAR_THEMES.light : TITLE_BAR_THEMES.dark;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  mainWindow.setBackgroundColor(palette.color);
  if (typeof mainWindow.setTitleBarOverlay === 'function') {
    mainWindow.setTitleBarOverlay({ ...palette, height: TITLE_BAR_HEIGHT });
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(currentAppearance.theme);
    return;
  }

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar?.(false);
  mainWindow.show();
  mainWindow.focus();
}

async function resolveTrayIcon() {
  const brandIcon = nativeImage.createFromPath(appIconPath);
  if (!brandIcon.isEmpty()) return brandIcon;

  try {
    const icon = await app.getFileIcon(process.execPath, { size: 'small' });
    if (!icon.isEmpty()) return icon;
  } catch {
    // Fall back to a tiny data URL when the platform cannot resolve the app icon.
  }
  return nativeImage.createFromDataURL(FALLBACK_TRAY_ICON);
}

async function createTray() {
  if (tray) return tray;

  tray = new Tray(await resolveTrayIcon());
  tray.setToolTip('ccNexus');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 ccNexus', click: showMainWindow },
    { type: 'separator' },
    { label: '退出 ccNexus', click: () => requestApplicationQuit() },
  ]));
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
  return tray;
}

function createMainWindow(initialTheme = currentAppearance.theme) {
  const palette = initialTheme === 'light' ? TITLE_BAR_THEMES.light : TITLE_BAR_THEMES.dark;
  const window = new BrowserWindow({
    width: BASE_WINDOW_WIDTH + RESEARCH_RAIL_WIDTH,
    height: 900,
    minWidth: BASE_WINDOW_MIN_WIDTH + RESEARCH_RAIL_WIDTH,
    minHeight: 640,
    title: 'ccNexus',
    icon: appIconPath,
    backgroundColor: palette.color,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: palette.color,
      symbolColor: palette.symbolColor,
      height: TITLE_BAR_HEIGHT,
    },
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath,
      sandbox: true,
    },
  });
  mainWindow = window;
  window.on('close', (event) => {
    if (!shouldMinimizeToTray({
      closeBehavior: currentWindowPreferences.closeBehavior,
      isQuitting,
    })) return;

    event.preventDefault();
    window.hide();
    window.setSkipTaskbar?.(true);
  });
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
    }
  });
  applyWindowTheme(initialTheme);

  const devUrl = 'http://127.0.0.1:5000/chat';
  if (app.isPackaged) {
    window.loadFile(indexHtml, { hash: '/chat' });
  } else {
    window.loadURL(devUrl);
  }
}

function requestApplicationQuit() {
  isQuitting = true;
  app.quit();
}

async function cleanupApplication() {
  try { appUpdater.dispose(); } catch { /* ignore */ }
  try { await promptEnhancementService.dispose(); } catch { /* ignore */ }
  try { await webResearch.dispose(); } catch { /* ignore */ }
  try { chatController.dispose(); } catch { /* ignore */ }
  try { await runtime.shutdown(); } catch (error) {
    console.error('[desktop] runtime shutdown failed:', error);
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
}

async function switchWorkspace(nextPath) {
  const previousWorkspace = workspaceFiles.getWorkspace();
  const workspace = await workspaceFiles.setWorkspace(nextPath);
  if (workspace.cwd !== previousWorkspace.cwd) {
    chatController.resetForWorkspaceChange();
    await runtime.setCwd(workspace.cwd);
    desktopSessions.setCwd(workspace.cwd);
  }
  return workspace;
}

function normalizeWebResearchActivity(activity = {}) {
  const success = activity.status === 'success';
  return {
    id: activity.requestId,
    type: activity.operation === 'search' ? 'api' : 'fetch',
    label: activity.label,
    query: activity.operation === 'search' ? activity.label : undefined,
    url: activity.operation === 'fetchContent' ? activity.url || activity.label : undefined,
    provider: activity.provider,
    startTime: activity.startedAt,
    endTime: activity.finishedAt || undefined,
    status: activity.status === 'running' ? null : success ? 200 : 0,
    error: activity.error,
    cacheHit: activity.cacheHit === true,
  };
}

function normalizeWebResearchState(state = {}) {
  return {
    ...state,
    providers: (state.providers || []).map(provider => ({
      ...provider,
      label: provider.id === 'auto' ? '自动选择' : provider.label,
    })),
    activity: (state.activity || []).map(normalizeWebResearchActivity),
  };
}

ipcMain.handle('desktop:get-runtime-info', () => ({
  appName: app.name,
  appVersion: app.getVersion(),
  isPackaged: app.isPackaged,
  cwd: workspaceFiles.getWorkspace().cwd,
}));

ipcMain.handle('desktop:get-update-state', () => appUpdater.getState());
ipcMain.handle('desktop:check-for-updates', () => appUpdater.checkForUpdates());
ipcMain.handle('desktop:download-update', () => appUpdater.downloadUpdate());
ipcMain.handle('desktop:install-update', () => appUpdater.installUpdate());

ipcMain.handle('desktop:get-appearance-preferences', async () => {
  currentAppearance = await appearancePreferences.get();
  return currentAppearance;
});

ipcMain.handle('desktop:set-theme', async (_event, theme) => {
  currentAppearance = await appearancePreferences.setTheme(theme);
  applyWindowTheme(currentAppearance.theme);
  return currentAppearance;
});

ipcMain.handle('desktop:save-appearance-preferences', async (_event, preferences = {}) => {
  currentAppearance = await appearancePreferences.update(preferences);
  return currentAppearance;
});

ipcMain.handle('desktop:choose-appearance-background', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择聊天背景图片',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
  });

  if (result.canceled || !result.filePaths.length) {
    return { canceled: true, preferences: await appearancePreferences.get() };
  }

  try {
    currentAppearance = await appearancePreferences.importBackground(result.filePaths[0]);
    return { canceled: false, preferences: currentAppearance };
  } catch (error) {
    return {
      canceled: false,
      preferences: await appearancePreferences.get(),
      error: error instanceof Error ? error.message : '无法读取背景图片',
    };
  }
});

ipcMain.handle('desktop:clear-appearance-background', async () => {
  currentAppearance = await appearancePreferences.clearBackground();
  return currentAppearance;
});

ipcMain.handle('desktop:get-window-preferences', () => currentWindowPreferences);

ipcMain.handle('desktop:set-window-preferences', async (_event, preferences = {}) => {
  currentWindowPreferences = await windowPreferences.update(preferences);
  return currentWindowPreferences;
});

ipcMain.handle('desktop:open-external', async (_event, args = {}) => {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid external URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Only credential-free HTTP(S) URLs can be opened');
  }
  await shell.openExternal(parsed.href);
  return { opened: true };
});

ipcMain.handle('desktop:open-project', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '打开项目',
    properties: ['openDirectory'],
  });

  if (result.canceled || !result.filePaths.length) {
    return { canceled: true };
  }

  const projectPath = result.filePaths[0];
  const workspace = await switchWorkspace(projectPath);
  return { canceled: false, path: workspace.cwd, ...workspace };
});

ipcMain.handle('desktop:get-workspace', () => workspaceFiles.getWorkspace());

ipcMain.handle('desktop:get-active-session', async () => ({
  sessionId: await workspaceFiles.getActiveSessionId(),
}));

ipcMain.handle('desktop:set-active-session', async (_event, args = {}) => ({
  sessionId: await workspaceFiles.setActiveSessionId(args.sessionId ?? null),
}));

ipcMain.handle('desktop:set-workspace', async (_event, args = {}) => {
  const requestedPath = typeof args === 'string' ? args : args.path;
  return await switchWorkspace(requestedPath);
});

ipcMain.handle('desktop:list-files', async (_event, args = {}) => workspaceFiles.listTree(args));

ipcMain.handle('desktop:read-file', async (_event, args = {}) => workspaceFiles.readFile(args));

ipcMain.handle('desktop:save-file', async (_event, args = {}) => workspaceFiles.saveFile(args));

ipcMain.handle('desktop:scan-files', async (_event, args = {}) => workspaceFiles.scanFiles(args));

ipcMain.handle('desktop:get-providers', async () => localConfig.getProviders());

ipcMain.handle('desktop:nexus-connection', () => nexusConnection.info());
ipcMain.handle('desktop:nexus-model-proxy', (event, settings) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口管理模型代理');
  }
  return settings === undefined ? nexusConnection.proxy.read() : nexusConnection.proxy.save(settings);
});
ipcMain.handle('desktop:nexus-git', (event, input) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口审查项目变更');
  }
  return nexus.reviewGit(input);
});
ipcMain.handle('desktop:nexus-features', async (event, change) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口管理 Nexus 功能');
  }
  const store = desktopSessions.nexus;
  const snapshot = change === undefined ? await store.features.read() : await store.features.save(change);
  if (store !== desktopSessions.nexus) throw new Error('工作区已切换，请重新打开功能设置');
  return snapshot;
});
ipcMain.handle('desktop:nexus-memory', async (event) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口读取项目记忆');
  }
  const store = desktopSessions.nexus;
  const memory = await store.memoryOverview();
  if (store !== desktopSessions.nexus) throw new Error('工作区已切换');
  return memory;
});
ipcMain.handle('desktop:review-nexus-reflection', async (event, input) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口审查项目复盘');
  }
  const store = desktopSessions.nexus;
  const result = await store.reviewReflection(input);
  if (store !== desktopSessions.nexus) throw new Error('工作区已切换');
  return result;
});
ipcMain.handle('desktop:edit-nexus-memory-card', async (event, input) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口管理记忆库');
  }
  const store = desktopSessions.nexus;
  const result = await store.library.edit(input);
  if (store !== desktopSessions.nexus) throw new Error('工作区已切换');
  return result;
});
ipcMain.handle('desktop:save-nexus-memory', (event, input) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口保存项目记忆');
  }
  return desktopSessions.nexus.saveMemory(input);
});
ipcMain.handle('desktop:save-nexus-connection', (event, args) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('仅允许主窗口配置 Nexus');
  }
  return nexusConnection.save(args);
});

ipcMain.handle('desktop:switch-provider', async (event, args = {}) => {
  const before = await localConfig.getProviders();
  const result = await localConfig.switchProvider(args.providerId);
  const changed = before.currentProviderId !== result.provider?.id;
  if (changed) {
    await chatController.resetForProviderChange();
    if (!event.sender.isDestroyed()) {
      event.sender.send('desktop:chat-message', { type: 'status', status: 'idle' });
    }
  }
  return {
    ...result,
    changed,
    previousProviderId: before.currentProviderId || null,
  };
});

ipcMain.handle('desktop:get-agents', async (_event, managedOnly) => localConfig.listAgents(workspaceFiles.getWorkspace().cwd, managedOnly === true));

ipcMain.handle('desktop:get-agent', async (_event, args = {}) => localConfig.getAgent(args.name, workspaceFiles.getWorkspace().cwd));

ipcMain.handle('desktop:save-agent', async (_event, args = {}) => localConfig.saveAgent(args));

ipcMain.handle('desktop:delete-agent', async (_event, args = {}) => localConfig.deleteAgent(args.id));

ipcMain.handle('desktop:set-selected-agent', async (_event, args = {}) => localConfig.setSelectedAgent(args.id));

ipcMain.handle('desktop:export-agents', async () => localConfig.exportAgents());

ipcMain.handle('desktop:import-agents', async (_event, args = {}) => localConfig.importAgents(args));

ipcMain.handle('desktop:get-mcp-servers', async () => localConfig.listMcpServers(workspaceFiles.getWorkspace().cwd));

ipcMain.handle('desktop:save-mcp-server', async (_event, args = {}) => localConfig.saveMcpServer({
  ...args,
  cwd: workspaceFiles.getWorkspace().cwd,
}));

ipcMain.handle('desktop:delete-mcp-server', async (_event, args = {}) => localConfig.deleteMcpServer({
  ...args,
  cwd: workspaceFiles.getWorkspace().cwd,
}));

ipcMain.handle('desktop:toggle-mcp-server', async (_event, args = {}) => localConfig.toggleMcpServer({
  ...args,
  cwd: workspaceFiles.getWorkspace().cwd,
}));

ipcMain.handle('desktop:get-mcp-status', async () => {
  const snapshot = await localConfig.getMcpServerRuntimeSnapshot(workspaceFiles.getWorkspace().cwd);
  return mcpStatus.getStatuses(snapshot);
});

ipcMain.handle('desktop:get-mcp-tools', async (_event, args = {}) => {
  const snapshot = await localConfig.getMcpServerRuntimeSnapshot(workspaceFiles.getWorkspace().cwd);
  const server = snapshot.servers.find(item => item.id === args.id
    && (!args.scope || item.scope === args.scope));
  if (!server) {
    return {
      id: String(args.id || ''),
      scope: args.scope === 'project' ? 'project' : 'global',
      serverType: null,
      tools: [],
      error: 'MCP server not found or disabled',
    };
  }
  return mcpStatus.getTools(server);
});

ipcMain.handle('desktop:get-mcp-server-for-edit', async (_event, args = {}) => localConfig.getMcpServerForEdit({
  ...args,
  cwd: workspaceFiles.getWorkspace().cwd,
}));

ipcMain.handle('desktop:get-skills', async () => localConfig.listSkills(workspaceFiles.getWorkspace().cwd));

ipcMain.handle('desktop:import-skills', async (_event, args = {}) => {
  const scope = args.scope === 'local' ? 'local' : 'global';
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: scope === 'local' ? '导入项目 Skill' : '导入全局 Skill',
    properties: ['openDirectory', 'multiSelections'],
  });
  if (selection.canceled) return { canceled: true, success: false, count: 0, total: 0, imported: [] };
  return localConfig.importSkills({
    sourcePaths: selection.filePaths,
    scope,
    cwd: workspaceFiles.getWorkspace().cwd,
  });
});

ipcMain.handle('desktop:delete-skill', async (_event, args = {}) => localConfig.deleteSkill({
  ...args,
  cwd: workspaceFiles.getWorkspace().cwd,
}));

ipcMain.handle('desktop:toggle-skill', async (_event, args = {}) => localConfig.toggleSkill({
  ...args,
  cwd: workspaceFiles.getWorkspace().cwd,
}));

ipcMain.handle('desktop:open-skill', async (_event, args = {}) => {
  const result = await localConfig.openSkill({
    skillPath: args.path,
    cwd: workspaceFiles.getWorkspace().cwd,
  });
  const error = await shell.openPath(result.path);
  return error ? { ...result, success: false, error } : result;
});

ipcMain.handle('desktop:get-commands', async () => localConfig.listCommands());

ipcMain.handle('desktop:get-prompts', async (_event, managedOnly) => managedOnly === true
  ? localConfig.listPrompts(true)
  : localConfig.listPrompts());

ipcMain.handle('desktop:save-prompt', async (_event, args = {}) => localConfig.savePrompt(args));

ipcMain.handle('desktop:delete-prompt', async (_event, args = {}) => localConfig.deletePrompt(args.name));

ipcMain.handle('desktop:get-sessions', async () => desktopSessions.getSessions({
  protectedSessionIds: chatController.getActiveSessionIds(),
}));

ipcMain.handle('desktop:load-session', async (_event, args = {}) => sessionController.loadSession(args.sessionId));

ipcMain.handle('desktop:load-subagent-history', async (event, args = {}) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('仅允许主窗口读取子代理记录');
  return nexus.history(args);
});

ipcMain.handle('desktop:rename-session', async (_event, args = {}) => desktopSessions.renameSession(args.sessionId, args.title));

ipcMain.handle('desktop:toggle-favorite-session', async (_event, args = {}) => desktopSessions.toggleFavoriteSession(args.sessionId));

ipcMain.handle('desktop:export-session', async (_event, args = {}) => {
  const sessionId = args.sessionId;
  const history = await desktopSessions.loadSession(sessionId);
  const sessions = await desktopSessions.listSessions();
  const session = sessions.find((item) => item.id === sessionId) || {
    id: sessionId,
    title: `Session ${String(sessionId || '').slice(0, 8)}`,
    updatedAt: Date.now(),
  };
  const safeTitle = String(args.title || session.title || session.id || 'session')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .trim()
    .slice(0, 120) || 'session';
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出会话',
    defaultPath: `${safeTitle}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  await fs.writeFile(result.filePath, JSON.stringify({
    session,
    messages: visibleSessionMessages(history.messages),
  }, null, 2), 'utf8');
  return { canceled: false, path: result.filePath };
});

ipcMain.handle('desktop:delete-session', async (_event, args = {}) => {
  const broadcast = (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:chat-message', payload);
    }
  };
  await chatController.abortSession(args.sessionId);
  const result = await desktopSessions.deleteSession(args.sessionId);
  broadcast({ type: 'session_deleted', sessionId: args.sessionId });
  broadcast({ type: 'status', status: 'idle', reason: 'abort-complete', sessionId: args.sessionId });
  return result;
});

ipcMain.handle('desktop:get-processes', () => runtime.buildProcessSnapshot());
ipcMain.handle('desktop:get-usage-statistics', async (_event, args = {}) => desktopSessions.getUsageStatistics(args));
ipcMain.handle('desktop:get-context-usage', async (_event, args = {}) => chatController.getContextUsage({ ...args, engine: 'nexus' }));
ipcMain.handle('desktop:enhance-prompt', async (_event, args = {}) => (
  promptEnhancementService.enhance(args)
));
ipcMain.handle('desktop:cancel-prompt-enhancement', async (_event, args = {}) => ({
  cancelled: await promptEnhancementService.cancel(args.requestId),
  requestId: args.requestId,
}));

ipcMain.handle('desktop:web-research-search', async (_event, args = {}) => {
  const result = await webResearch.search(args);
  const answer = result.answer || result.results.map((item, index) => (
    `[${index + 1}] ${item.snippet || item.title}\n${item.url}`
  )).join('\n\n');
  return {
    ...result,
    query: String(args.query || '').trim(),
    answer,
    errors: (result.errors || []).map(error => ({
      provider: error.provider,
      error: error.message || String(error),
    })),
  };
});

ipcMain.handle('desktop:web-research-fetch', async (_event, args = {}) => {
  const result = await webResearch.fetchContent(args);
  const content = String(result.content || '');
  return {
    ...result,
    content,
    wordCount: content.trim() ? content.trim().split(/\s+/u).length : 0,
    truncated: false,
  };
});

ipcMain.handle('desktop:web-research-content', async (_event, args = {}) => {
  const result = await webResearch.getContent(args);
  const content = String(result.content || '');
  return {
    ...result,
    content,
    wordCount: content.trim() ? content.trim().split(/\s+/u).length : 0,
    truncated: result.hasMore === true,
  };
});

ipcMain.handle('desktop:web-research-state', async () => {
  return normalizeWebResearchState(webResearch.getState());
});

ipcMain.handle('desktop:web-research-cancel', async (_event, args = {}) => ({
  cancelled: await webResearch.cancel(args.requestId),
  requestId: args.requestId,
}));

ipcMain.handle('desktop:stop-process', (_event, args = {}) => {
  const pid = Number(args.pid);
  return runtime.stopProcess({ pid, id: args.id });
});

ipcMain.handle('desktop:restart-process', (_event, args = {}) => {
  const pid = Number(args.pid);
  return runtime.restartDaemon({ pid, id: args.id });
});

ipcMain.on('desktop:chat-command', (event, message = {}) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return;
  const emit = (payload) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('desktop:chat-message', payload);
    }
  };
  void chatController.handle({ ...message, engine: 'nexus' }, emit).catch(error => {
    emit({ type: 'error', message: error.message, sessionId: message.sessionId, turnId: message.turnId });
  });
});

app.whenReady().then(async () => {
  hideDefaultApplicationMenu(Menu);
  const appearance = await appearancePreferences.load();
  currentAppearance = appearance;
  currentWindowPreferences = await windowPreferences.load();
  const workspace = await workspaceFiles.restoreWorkspace();
  await runtime.setCwd(workspace.cwd);
  desktopSessions.setCwd(workspace.cwd);
  await createTray();
  createMainWindow(appearance.theme);
  const updaterSession = session.fromPartition('electron-updater', { cache: false });
  const updaterNetwork = await configureUpdaterNetwork({ updaterSession });
  if (!updaterNetwork.configured && updaterNetwork.error) {
    console.warn('[app-updater] network configuration failed:', updaterNetwork.error);
  }
  appUpdater.initialize();
  void appUpdater.checkForUpdates();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (
    !tray || currentWindowPreferences.closeBehavior === WINDOW_CLOSE_BEHAVIORS.EXIT
  )) requestApplicationQuit();
});

app.on('before-quit', (event) => {
  if (cleanupComplete) return;
  event.preventDefault();
  isQuitting = true;
  if (cleanupPromise) return;

  cleanupPromise = cleanupApplication();
  void cleanupPromise.then(() => {
    cleanupComplete = true;
    app.quit();
  }, () => {
    cleanupComplete = true;
    app.quit();
  });
});
