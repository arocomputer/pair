// Start and stop the terminal: the renderer on the alternate screen, the theme from the terminal's colours, the banners
// and the footer.
//
// `close()` stops the footer, then the renderer, and prints the chat and the exit banner on the screen the terminal had
// before. Ctrl-C clears a draft first; pressing it twice exits.
import path from "path"
import { buildKittyKeyboardFlags, createCliRenderer, type CliRenderer } from "@opentui/core"
import { isFallbackTitle } from "@opencode/util/session-title-fallback"
import { createSignal } from "solid-js"
import { setTerminalTitle } from "../base/renderer"
import { exitText } from "../transcript/splash"
import { resolveTheme } from "../chat/theme"
import type { CopyTarget } from "../chat/copy"
import type { Update } from "../chat/update"
import type {
  FooterApi,
  FormCancel,
  FormReply,
  SettingChange,
  Settings,
  Host,
  PermissionReply,
  QueuedPromptAction,
  Agent,
  Launch,
  Prompt,
  Reference,
  MiniConfig,
} from "../chat/types"
import { resolveSettings } from "./boot"
import { formatModelLabel } from "../chat/variant"

type CycleResult = {
  modelLabel?: string
  status?: string
  variant?: string | undefined
  variants?: string[]
}

export type LifecycleInput = {
  host: Host
  getDirectory: () => string
  findFiles: (query: string) => Promise<string[]>
  agents: Agent[]
  references: Reference[]
  sessionID: string
  sessionTitle?: string
  getSessionID?: () => string | undefined
  first: boolean
  history: Prompt[]
  agent: string | undefined
  model: Launch["model"]
  variant: string | undefined
  miniConfig: MiniConfig | Promise<MiniConfig>
  onSettingChange?: (change: SettingChange) => Promise<Settings>
  onPermissionReply: (input: PermissionReply) => void | Promise<void>
  onFormReply: (input: FormReply) => void | Promise<void>
  onFormCancel: (input: FormCancel) => void | Promise<void>
  onCycleVariant?: () => CycleResult | void
  onAgentSelect?: (agent: string) => void
  onModelSelect?: (model: NonNullable<Launch["model"]>) => CycleResult | void | Promise<CycleResult | void>
  onVariantSelect?: (variant: string | undefined) => CycleResult | void | Promise<CycleResult | void>
  onInterrupt?: () => void
  update?: Update
  onCopy?: (target: CopyTarget) => Promise<string | undefined>
  onQueuedPromptAction?: (action: QueuedPromptAction, inboxID: string) => Promise<void>
  onSubagentSelect?: (sessionID: string | undefined) => void
  onSubagentInterrupt?: (sessionID: string) => void
}

export type Lifecycle = {
  footer: FooterApi
  setTitle(title?: string): void
  // Forgets the chat for another session and starts it again with the splash.
  clearChat(): Promise<void>
  close(input: { showExit: boolean; sessionTitle?: string; sessionID?: string; history?: Prompt[] }): Promise<void>
}

// Leaves the alternate screen. closed rejects when the terminal is gone or the final flush times out; nothing is left to
// restore.
async function shutdown(renderer: CliRenderer): Promise<void> {
  if (!renderer.isDestroyed) renderer.destroy()
  await renderer.closed.catch(() => {})
}

function splashTitle(title: string | undefined, history: Prompt[]) {
  if (title && !isFallbackTitle(title)) return title
  return history.find((item) => item.text.trim().length > 0)?.text ?? title
}

function directoryLabel(directory: string, home: string) {
  const resolved = path.resolve(directory)
  const display =
    resolved === home ? "~" : resolved.startsWith(`${home}${path.sep}`) ? resolved.replace(home, "~") : resolved
  return display.replaceAll("\\", "/")
}

// Boots the renderer on the alternate screen and constructs the Footer, which draws all of it.
export async function createLifecycle(input: LifecycleInput): Promise<Lifecycle> {
  const footerTask = import("../footer/footer")
  const miniConfig = await input.miniConfig
  const miniSettings = resolveSettings(miniConfig)
  const mono = miniSettings.mono
  const renderer = await createCliRenderer({
    stdin: input.host.terminal.stdin,
    targetFps: 30,
    maxFps: 60,
    // OpenCode's `mouse` setting: off leaves the wheel and selection to the terminal.
    useMouse: miniConfig.mouse,
    autoFocus: false,
    openConsoleOnError: false,
    exitOnCtrlC: false,
    useKittyKeyboard: mono
      ? { disambiguate: false, alternateKeys: false, events: false, allKeysAsEscapes: false, reportText: false }
      : { events: input.host.platform === "win32" },
    screenMode: "alternate-screen",
    consoleMode: "disabled",
  })
  const [session, setSession] = createSignal({ id: input.sessionID, title: input.sessionTitle })
  const setTitle = (title?: string) => {
    setSession({ id: input.getSessionID?.() ?? input.sessionID, title })
    if (input.host.platform !== "linux") return
    if (!title || isFallbackTitle(title)) return setTerminalTitle(renderer, "Pair")
    setTerminalTitle(renderer, `OC | ${title.length > 40 ? title.slice(0, 37) + "…" : title}`)
  }
  setTitle(input.sessionTitle)
  const theme = await resolveTheme(renderer, miniConfig.theme, mono)
  renderer.setBackgroundColor(theme.background)
  const banner = () => ({
    version: input.host.version,
    detail: directoryLabel(input.getDirectory(), input.host.paths.home),
  })
  const animate = !mono && miniConfig.animations !== false
  const startup = miniSettings.splash === "show" && animate ? banner() : undefined

  const { Footer } = await footerTask
  let closed = false
  let sigintRegistered = false
  let detachSigintListener: (() => void) | undefined

  const footer = new Footer(renderer, {
    session,
    directory: input.getDirectory,
    findFiles: input.findFiles,
    agents: input.agents,
    references: input.references,
    agent: input.agent,
    modelLabel: input.model ? formatModelLabel(input.model, input.variant) : "Default model",
    model: input.model,
    variant: input.variant,
    first: input.first,
    history: input.history,
    theme,
    splash: miniSettings.splash === "show" && !startup ? banner() : undefined,
    startup,
    miniConfig,
    miniSettings: {
      current: miniSettings,
      update: input.onSettingChange,
    },
    onMonoChange: (mono) => {
      if (mono) {
        renderer.disableKittyKeyboard()
        return
      }
      renderer.enableKittyKeyboard(buildKittyKeyboardFlags({ events: input.host.platform === "win32" }))
    },
    onPermissionReply: input.onPermissionReply,
    onFormReply: input.onFormReply,
    onFormCancel: input.onFormCancel,
    onCycleVariant: input.onCycleVariant,
    onAgentSelect: input.onAgentSelect,
    onModelSelect: input.onModelSelect,
    onVariantSelect: input.onVariantSelect,
    onInterrupt: input.onInterrupt,
    update: input.update,
    onCopy: input.onCopy,
    onQueuedPromptAction: input.onQueuedPromptAction,
    onEditorOpen: async ({ value }) => {
      if (closed || renderer.isDestroyed) {
        return
      }

      await renderer.idle().catch(() => {})
      detachSigint()
      const detachIgnore = input.host.signals.sigint.subscribe(() => {})
      try {
        return await input.host.editor.open({
          value,
          cwd: input.getDirectory(),
          renderer,
          stdin: input.host.terminal.stdin,
        })
      } finally {
        detachIgnore()
        attachSigint()
      }
    },
    subscribeThemeSignal: input.host.signals.sigusr2.subscribe,
    onSubagentSelect: input.onSubagentSelect,
    onSubagentInterrupt: input.onSubagentInterrupt,
  })

  const sigint = () => {
    footer.requestExit()
  }

  const attachSigint = () => {
    if (closed || sigintRegistered) {
      return
    }

    detachSigintListener = input.host.signals.sigint.subscribe(sigint)
    sigintRegistered = true
  }

  const detachSigint = () => {
    if (!sigintRegistered) {
      return
    }

    detachSigintListener?.()
    detachSigintListener = undefined
    sigintRegistered = false
  }

  attachSigint()

  const close = async (next: { showExit: boolean; sessionTitle?: string; sessionID?: string; history?: Prompt[] }) => {
    if (closed) {
      return
    }

    closed = true
    detachSigint()
    const theme = footer.currentTheme().splash
    const settings = footer.currentSettings()
    let chat = ""
    try {
      footer.finishStartup()
      footer.close()
      await footer.idle().catch(() => {})
      chat = footer.chatText()
    } finally {
      footer.destroy()
      if (input.host.platform === "linux") setTerminalTitle(renderer, "")
      await shutdown(renderer)
      // The chat stays in the terminal's history, as if it had printed there all along.
      input.host.stdout.write(chat)
      if (next.showExit && settings.splash === "show")
        input.host.stdout.write(
          exitText({
            title: splashTitle(next.sessionTitle ?? input.sessionTitle, next.history ?? input.history),
            session_id: next.sessionID || input.getSessionID?.() || input.sessionID,
            theme,
            mono: settings.mono,
          }),
        )
    }
  }

  return {
    footer,
    setTitle,
    async clearChat() {
      if (closed || renderer.isDestroyed || footer.isClosed) throw new Error("runtime closed")
      footer.clear(footer.currentSettings().splash === "show" ? banner() : undefined)
    },
    close,
  }
}
