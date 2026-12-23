/**
 * Secure preload bridge (FRONTEND_INTEGRATION.md §9.1).
 *
 * Runs in a sandboxed renderer (contextIsolation + sandbox, no Node
 * integration) and exposes exactly one frozen object under
 * `window.ompStudio` (see {@link DESKTOP_BRIDGE_GLOBAL}):
 * `OmpStudioDesktopApi` with the fixed named methods bootstrap / query /
 * command / subscribe / close. Window chrome helpers (`ompStudioChrome`,
 * `ompStudioTerminal`) are separate frozen objects on named channels —
 * they are not Host transport.
 *
 * Hard guarantees:
 * - `ipcRenderer` is never exposed: it lives only inside this module's
 *   closure and the bridge adapter below.
 * - No generic `invoke(channel, payload)`: every call resolves to a fixed
 *   constant from `DESKTOP_IPC_CHANNELS` or a chrome channel constant.
 * - No arbitrary event forwarding: `ipcRenderer.on` binds only the fixed
 *   Host event channel and the terminal data/exit channels; unsubscribe
 *   removes the exact listener reference.
 * - No Node API or Host secret (token/endpoint/Runtime PID) leaks.
 */

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { MOBILE_ACCESS_CHANNELS, type MobileAccessApi } from '@tarness/transport-desktop'

import {
  createDesktopIpcBridge,
  DESKTOP_BRIDGE_GLOBAL,
  type DesktopIpcBridge,
} from './ipc-validation.js'
import {
  TERMINAL_IPC_CHANNELS,
  type OmpStudioTerminalApi,
  type TerminalDataEvent,
  type TerminalExitEvent,
} from './terminal-shared.js'
import { REMOTE_CHANNELS, type RemoteApi } from './remote/shared.js'
import { createOmpStudioChromeApi, subscribeChannel } from './chrome-api.js'
import { createPerfProfileApi } from './perf-profile-shared.js'
import { DESIGN_MODE_CHANNELS, type DesignModeApi } from './design-mode-shared.js'
import {
  CANVAS_IPC_CHANNELS,
  type CanvasBridgeApi,
  type CanvasWindowOpenMode,
} from './canvas-service-shared.js'
import { STORAGE_IPC_CHANNELS, type StorageBridgeApi } from './storage-ipc-shared.js'

/**
 * Electron `ipcRenderer.on` calls `(IpcRendererEvent, payload)`. The Host
 * bridge must see only the payload — cloning the IPC event throws
 * "envelope contains a non-JSON value". Wrap like the terminal channels
 * and keep a WeakMap so `removeListener` still matches by identity.
 */
const hostEventWrappers = new WeakMap<
  (event: unknown, ...args: readonly unknown[]) => void,
  (event: unknown, ...args: readonly unknown[]) => void
>()

const sender: DesktopIpcBridge = {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  on: (channel, listener) => {
    const wrapped = (_event: unknown, payload: unknown): void => {
      listener(payload)
    }
    hostEventWrappers.set(listener, wrapped)
    ipcRenderer.on(channel, wrapped)
  },
  removeListener: (channel, listener) => {
    const wrapped = hostEventWrappers.get(listener) ?? listener
    hostEventWrappers.delete(listener)
    ipcRenderer.removeListener(channel, wrapped)
  },
}

const api = createDesktopIpcBridge(sender)

contextBridge.exposeInMainWorld(DESKTOP_BRIDGE_GLOBAL, api)
const remoteApi: RemoteApi = {
  wslDistributions: () => ipcRenderer.invoke(REMOTE_CHANNELS.wslDistributions),
  ensureWsl: distro => ipcRenderer.invoke(REMOTE_CHANNELS.ensureWsl, distro),
  list: () => ipcRenderer.invoke(REMOTE_CHANNELS.list),
  save: profile => ipcRenderer.invoke(REMOTE_CHANNELS.save, profile),
  remove: id => ipcRenderer.invoke(REMOTE_CHANNELS.remove, id),
  connect: (id, credentials) => ipcRenderer.invoke(REMOTE_CHANNELS.connect, id, credentials),
  approveDeployment: id => ipcRenderer.invoke(REMOTE_CHANNELS.approve, id),
  retryNetwork: id => ipcRenderer.invoke(REMOTE_CHANNELS.retryNetwork, id),
  installRuntime: id => ipcRenderer.invoke(REMOTE_CHANNELS.installRuntime, id),
  disconnect: id => ipcRenderer.invoke(REMOTE_CHANNELS.disconnect, id),
  select: id => ipcRenderer.invoke(REMOTE_CHANNELS.select, id),
  openContext: (id, scope) => ipcRenderer.invoke(REMOTE_CHANNELS.openContext, id, scope),
  closeContext: (id, contextId) => ipcRenderer.invoke(REMOTE_CHANNELS.closeContext, id, contextId),
  bootstrap: (id, contextId) => ipcRenderer.invoke(REMOTE_CHANNELS.bootstrap, id, contextId),
  query: (id, request, contextId) => ipcRenderer.invoke(REMOTE_CHANNELS.query, id, request, contextId),
  command: async (id, request, contextId) => {
    const result = await ipcRenderer.invoke(REMOTE_CHANNELS.command, id, request, contextId)
    if (!result.ok) throw result.error
    return result.accepted
  },
  directories: (id, path) => ipcRenderer.invoke(REMOTE_CHANNELS.directories, id, path),
  register: (id, path) => ipcRenderer.invoke(REMOTE_CHANNELS.register, id, path),
  onEvent: listener => subscribeChannel(ipcRenderer, REMOTE_CHANNELS.event, listener),
  onChanged: listener => subscribeChannel(ipcRenderer, REMOTE_CHANNELS.changed, listener),
}
contextBridge.exposeInMainWorld('ompStudioRemote', Object.freeze(remoteApi))
contextBridge.exposeInMainWorld('ompStudioChrome', createOmpStudioChromeApi(ipcRenderer, webUtils))
contextBridge.exposeInMainWorld('ompStudioMobileAccess', Object.freeze({
  status: () => ipcRenderer.invoke(MOBILE_ACCESS_CHANNELS.status),
  start: (ip, workspaceId) => ipcRenderer.invoke(MOBILE_ACCESS_CHANNELS.start, ip, workspaceId),
  stop: () => ipcRenderer.invoke(MOBILE_ACCESS_CHANNELS.stop),
  pair: () => ipcRenderer.invoke(MOBILE_ACCESS_CHANNELS.pair),
  revoke: () => ipcRenderer.invoke(MOBILE_ACCESS_CHANNELS.revoke),
  exportCertificate: () => ipcRenderer.invoke(MOBILE_ACCESS_CHANNELS.exportCertificate),
} satisfies MobileAccessApi))
// P0-6: read-only GPU/low-spec profile. `cached` is read synchronously at
// preload time (sendSync) so the Renderer can pick its first-paint policy
// without waiting for an IPC round-trip; there is no write method.
contextBridge.exposeInMainWorld(
  'ompStudioPerf',
  createPerfProfileApi({
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    sendSync: channel => ipcRenderer.sendSync(channel),
    on: (channel, listener) => {
      ipcRenderer.on(channel, listener)
    },
    removeListener: (channel, listener) => {
      ipcRenderer.removeListener(channel, listener)
    },
  }),
)

import { TMUX_IPC_CHANNELS, type TmuxTopology } from './tmux/tmux-shared.js'

const terminalApi: OmpStudioTerminalApi = {
  persistent: true,
  list: () => ipcRenderer.invoke('tarness:shared-terminals:list'),
  onSessions: listener => subscribeChannel(ipcRenderer, 'tarness:shared-terminals', listener),
  tmuxSessions(input) { return ipcRenderer.invoke(TMUX_IPC_CHANNELS.sessions, input) },
  tmuxAttach(input) { return ipcRenderer.invoke(TMUX_IPC_CHANNELS.attach, input) },
  tmuxCommand(input) { return ipcRenderer.invoke(TMUX_IPC_CHANNELS.command, input) },
  tmuxDetach(connectionId) { return ipcRenderer.invoke(TMUX_IPC_CHANNELS.detach, { connectionId }) },
  onTmux(listener) { return subscribeChannel<TmuxTopology>(ipcRenderer, TMUX_IPC_CHANNELS.topology, listener) },
  recordingStart(input) { return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.recordingStart, input) },
  recordingStop(id) { return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.recordingStop, { id }) },
  recordingStatus(id) { return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.recordingStatus, { id }) },
  create(size) {
    return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.create, size ?? {}) as ReturnType<
      OmpStudioTerminalApi['create']
    >
  },
  write(id, data) {
    return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.write, { id, data }) as Promise<void>
  },
  resize(id, cols, rows) {
    return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.resize, { id, cols, rows }) as Promise<void>
  },
  rebind(input) {
    return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.rebind, input) as Promise<void>
  },
  dispose(id) {
    return ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.dispose, { id }) as Promise<void>
  },
  onData(listener) {
    return subscribeChannel<TerminalDataEvent>(ipcRenderer, TERMINAL_IPC_CHANNELS.data, listener)
  },
  onExit(listener) {
    return subscribeChannel<TerminalExitEvent>(ipcRenderer, TERMINAL_IPC_CHANNELS.exit, listener)
  },
  ack(id, bytes) {
    // Fire-and-forget: an ACK is a credit, not a state change. A window that
    // closed mid-write must not produce an unhandled rejection.
    void ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.ack, { id, bytes }).catch(() => undefined)
  },
}

contextBridge.exposeInMainWorld('ompStudioTerminal', Object.freeze(terminalApi))

const designModeApi: DesignModeApi = {
  pick: input => ipcRenderer.invoke(DESIGN_MODE_CHANNELS.pick, input),
  cancel: input => ipcRenderer.invoke(DESIGN_MODE_CHANNELS.cancel, input),
}
contextBridge.exposeInMainWorld('ompStudioDesignMode', Object.freeze(designModeApi))
contextBridge.exposeInMainWorld('ompStudioCanvas', Object.freeze({
  status: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.status),
  mcpEndpoint: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.mcpEndpoint),
  attach: (input: Parameters<CanvasBridgeApi['attach']>[0]) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.attach, input),
  setBounds: (surfaceId: string, bounds: Parameters<CanvasBridgeApi['setBounds']>[1]) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.setBounds, { surfaceId, bounds }),
  setVisible: (surfaceId: string, visible: boolean) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.setVisible, { surfaceId, visible }),
  detach: (surfaceId: string) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.detach, { surfaceId }),
  park: (surfaceId?: string) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.park, surfaceId),
  navigate: (mode: CanvasWindowOpenMode = 'new', surfaceId?: string) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.navigate, surfaceId ? { mode, surfaceId } : mode),
  reload: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.reload),
  targets: (session: string, surface?: string) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.targets, [session, surface]),
  refreshModels: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.refreshModels),
  setTheme: (theme: Parameters<CanvasBridgeApi['setTheme']>[0]) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.setTheme, theme),
  getAgentState: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.getAgentState),
  mutateAgent: (input: Parameters<CanvasBridgeApi['mutateAgent']>[0]) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.mutateAgent, input),
  revealSkillRoot: (scope?: 'user' | 'project') => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.revealSkillRoot, scope ?? 'user'),
  listProjects: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.listProjects),
  agentChatState: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.agentChatState),
  agentChatModels: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.agentChatModels),
  sendAgentMessage: (text: string) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.agentChatSend, text),
  stopAgentMessage: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.agentChatStop),
  resetAgentConversation: () => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.agentChatReset),
  selectAgentModel: (model: string) => ipcRenderer.invoke(CANVAS_IPC_CHANNELS.agentChatSelectModel, model),
  onAgentChatState: (listener: (state: import('./canvas-service-shared.js').CanvasAgentChatState) => void) => {
    if (typeof listener !== 'function') return () => undefined
    const wrapped = (_event: unknown, state: unknown): void => {
      if (state && typeof state === 'object') listener(state as import('./canvas-service-shared.js').CanvasAgentChatState)
    }
    ipcRenderer.on(CANVAS_IPC_CHANNELS.agentChatEvent, wrapped)
    return () => { ipcRenderer.removeListener(CANVAS_IPC_CHANNELS.agentChatEvent, wrapped) }
  },
  onAgentPanel: (listener: (panel: import('./canvas-service-shared.js').CanvasAgentPanelKind) => void) => {
    if (typeof listener !== 'function') return () => undefined
    const wrapped = (_event: unknown, panel: unknown): void => {
      listener(panel === 'plugins' ? 'plugins' : 'agent')
    }
    ipcRenderer.on(CANVAS_IPC_CHANNELS.agentPanel, wrapped)
    return () => { ipcRenderer.removeListener(CANVAS_IPC_CHANNELS.agentPanel, wrapped) }
  },
} satisfies CanvasBridgeApi))
contextBridge.exposeInMainWorld('ompStudioStorage', Object.freeze({
  snapshot: () => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.snapshot),
  chooseDirectory: (id: Parameters<StorageBridgeApi['chooseDirectory']>[0]) => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.choose, id),
  setDirectory: (id: Parameters<StorageBridgeApi['setDirectory']>[0], path: string) => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.setDirectory, { id, path }),
  restoreDefault: (id: Parameters<StorageBridgeApi['restoreDefault']>[0]) => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.restoreDefault, id),
  usage: () => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.usage, {}),
  clearCache: (ids: Parameters<StorageBridgeApi['clearCache']>[0]) => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.clearCache, { ids }),
  optimizeMemory: () => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.optimizeMemory, {}),
  getMemoryPolicy: () => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.getMemoryPolicy, {}),
  setMemoryPolicy: (patch: Parameters<StorageBridgeApi['setMemoryPolicy']>[0]) => ipcRenderer.invoke(STORAGE_IPC_CHANNELS.setMemoryPolicy, patch),
  onMemoryOptimized: (listener: Parameters<StorageBridgeApi['onMemoryOptimized']>[0]) =>
    subscribeChannel(ipcRenderer, STORAGE_IPC_CHANNELS.memoryOptimized, listener),
  onMemoryRelease: (listener: Parameters<StorageBridgeApi['onMemoryRelease']>[0]) =>
    subscribeChannel(ipcRenderer, STORAGE_IPC_CHANNELS.releaseMemory, () => listener()),
} satisfies StorageBridgeApi))

contextBridge.exposeInMainWorld('ompStudioWebAccess', Object.freeze({
  status: () => ipcRenderer.invoke('tarness:web-access', 'status'),
  takeControl: () => ipcRenderer.invoke('tarness:web-access', 'take'),
  pair: () => ipcRenderer.invoke('tarness:web-access', 'pair'),
  revoke: (id: string) => ipcRenderer.invoke('tarness:web-access', 'revoke', { id }),
  rename: (id: string, name: string) => ipcRenderer.invoke('tarness:web-access', 'rename', { id, name }),
  listen: (ip?: string) => ipcRenderer.invoke('tarness:web-access', 'listen', { ip }),
  exportCertificate: () => ipcRenderer.invoke('tarness:web-access', 'certificate'),
  onControl: (listener: (state: unknown) => void) => subscribeChannel(ipcRenderer, 'tarness:web-control', listener),
}))
