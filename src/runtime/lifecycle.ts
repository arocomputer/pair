// Start and stop the terminal: the renderer, the theme from the terminal's colours, the banners and the footer.
//
// Mini has a screen of its own, unless the `fullscreen` setting is off: then the chat prints into the terminal, with the
// footer below it. `close()` stops the footer, then the renderer, and prints the exit banner. Full screen also prints the
// chat then, on the screen the terminal had before. Ctrl-C clears a draft first; pressing it twice exits.
import path from "path"
import { addDefaultParsers, createCliRenderer, type CliRenderer } from "@opentui/core"
import { isFallbackTitle } from "@opencode/util/session-title-fallback"
import { createSignal } from "solid-js"
import { setTerminalTitle } from "../base/renderer"
import { exitText, nearestColors } from "../transcript/splash"
import { synchronizedOutput } from "../transcript/sync"
import { resolveTheme } from "../chat/theme"
import parsers from "../theme/parsers"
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

// The footer's rows before it has measured itself, when the chat prints into the terminal.
const FOOTER_HEIGHT = 4
// How long a full-screen resize waits for another, in milliseconds. OpenTUI waits 100 unless told.
const RESIZE_DELAY = 8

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
  onHurry?: () => void
  update?: Update
  /** This Mini took over from one that restarted. */
  restored?: { draft?: Prompt; notice?: string }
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
  close(input: {
    showExit: boolean
    restart?: boolean
    sessionTitle?: string
    sessionID?: string
    history?: Prompt[]
  }): Promise<void>
}

// Gives the terminal back. Order matters when the chat prints into it: stop taking what is written to stdout before
// leaving the footer, so nothing written later goes to rows that are gone. closed rejects when the terminal is gone or
// the final flush times out; nothing is left to restore.
async function shutdown(renderer: CliRenderer): Promise<void> {
  if (!renderer.isDestroyed) {
    if (renderer.externalOutputMode === "capture-stdout") renderer.externalOutputMode = "passthrough"
    if (renderer.screenMode === "split-footer") renderer.screenMode = "main-screen"
    renderer.destroy()
  }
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

// Boots the renderer and constructs the Footer, which draws all that Mini draws.
export async function createLifecycle(input: LifecycleInput): Promise<Lifecycle> {
  const footerTask = import("../footer/footer")
  const miniConfig = await input.miniConfig
  const miniSettings = resolveSettings(miniConfig)
  const mono = miniSettings.mono
  const fullscreen = miniSettings.fullscreen
  addDefaultParsers(parsers.parsers)
  const renderer = await createCliRenderer({
    stdin: input.host.terminal.stdin,
    targetFps: 30,
    maxFps: 60,
    // The wheel and selection are the terminal's when the chat is in its history. Full screen follows OpenCode's
    // `mouse` setting, where off leaves them to the terminal too.
    useMouse: fullscreen && miniConfig.mouse,
    autoFocus: false,
    openConsoleOnError: false,
    exitOnCtrlC: false,
    useKittyKeyboard: mono
      ? { disambiguate: false, alternateKeys: false, events: false, allKeysAsEscapes: false, reportText: false }
      : { events: input.host.platform === "win32" },
    ...(fullscreen
      ? // Every step of a drag is drawn: only the rows on screen are laid out, so it costs little.
        { screenMode: "alternate-screen" as const, debounceDelay: RESIZE_DELAY }
      : {
          // The footer and what prints above it go out in one frame, which the printer marks.
          screenMode: "split-footer" as const,
          synchronizedOutput,
          footerHeight: FOOTER_HEIGHT,
          externalOutputMode: "capture-stdout" as const,
          clearOnShutdown: false,
        }),
    consoleMode: "disabled",
  })
  const [session, setSession] = createSignal({ id: input.sessionID, title: input.sessionTitle })
  const titled = input.host.platform === "linux" && miniConfig.terminal?.title !== false
  const setTitle = (title?: string) => {
    setSession({ id: input.getSessionID?.() ?? input.sessionID, title })
    if (!titled) return
    if (!title || isFallbackTitle(title)) return setTerminalTitle(renderer, "OpenCode")
    setTerminalTitle(renderer, `OC | ${title.length > 40 ? title.slice(0, 37) + "…" : title}`)
  }
  setTitle(input.sessionTitle)
  const theme = await resolveTheme(renderer, miniConfig.theme, mono)
  renderer.setBackgroundColor(theme.background)
  renderer.setSelectionColors(theme.highlight.bg, theme.highlight.fg)
  const banner = () => ({
    version: input.host.version,
    detail: directoryLabel(input.getDirectory(), input.host.paths.home),
  })
  const animate = !mono && miniConfig.animations !== false
  const startup = miniSettings.splash === "show" && animate && !input.restored ? banner() : undefined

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
    splash: miniSettings.splash === "show" && !startup && !input.restored ? banner() : undefined,
    startup,
    restored: input.restored,
    fullscreen,
    miniConfig,
    miniSettings: {
      current: miniSettings,
      update: input.onSettingChange,
    },
    onPermissionReply: input.onPermissionReply,
    onFormReply: input.onFormReply,
    onFormCancel: input.onFormCancel,
    onCycleVariant: input.onCycleVariant,
    onAgentSelect: input.onAgentSelect,
    onModelSelect: input.onModelSelect,
    onVariantSelect: input.onVariantSelect,
    onInterrupt: input.onInterrupt,
    onHurry: input.onHurry,
    update: input.update,
    favorites: input.host.preferences,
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

  const close = async (next: {
    showExit: boolean
    restart?: boolean
    sessionTitle?: string
    sessionID?: string
    history?: Prompt[]
  }) => {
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
      if (titled) setTerminalTitle(renderer, "")
      const exact = renderer.capabilities?.rgb === true
      const write = (text: string) => input.host.stdout.write(exact ? text : nearestColors(text))
      await shutdown(renderer)
      // A Mini that takes over goes on where this one was, below the chat or on a screen of its own.
      if (!next.restart) {
        const exit = next.showExit && settings.splash === "show"
        // Full screen: the chat stays in the terminal's history, as if it had printed there all along. Otherwise it did,
        // and only a line's end is missing when no banner follows it.
        write(fullscreen ? chat : exit ? "" : "\n")
        if (exit)
          write(
            exitText({
              title: splashTitle(next.sessionTitle ?? input.sessionTitle, next.history ?? input.history),
              session_id: next.sessionID || input.getSessionID?.() || input.sessionID,
              theme,
              mono: settings.mono,
            }),
          )
      }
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
