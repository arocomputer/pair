// The screen Mini owns: the transcript above, and below it the prompt, its menus and the status line. When the chat
// prints into the terminal instead, Mini owns only the rows under it: what is still being written, then the same footer.
//
// `append()` queues transcript entries and adds them in order. `event()` updates what the footer shows. `close()` adds
// what is queued and tells the prompt queue to stop; `destroy()` also lets go of the terminal.
//
// Ctrl-C clears a draft first. Interrupting and exiting take two presses within 5 seconds.
import { CliRenderEvents, type CliRenderer, type OptimizedBuffer } from "@opentui/core"
import { render } from "@opentui/solid"
import { batch, createComponent, createRoot, createSignal, type Accessor, type Setter } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { Keymap } from "../context/keymap"
import { createProgramStatus } from "../context/status"
import { Locale } from "../base/locale"
import { favoriteModels, preferenceKey, type PreferredModel } from "../base/preference"
import { SUBAGENT_PANEL_ROWS, panelLayout } from "./command"
import { SUBAGENT_INSPECTOR_ROWS } from "./subagent"
import { TEXTAREA_MIN_ROWS, promptLayout } from "./prompt"
import { COPY_LABELS, type CopyTarget } from "../chat/copy"
import type { Update } from "../chat/update"
import { FooterLayout } from "./view"
import { Transcript, transcriptText } from "../transcript/transcript"
import { Printer } from "../transcript/printer"
import { createClicks } from "./click"
import { entryBody } from "../transcript/body"
import { monoFrame } from "../chat/mono"
import { terminalClipboard, type ClipboardSelections, type OwnedClipboardService } from "../context/clipboard"
import { agentColor, resolveTheme, type MiniTheme } from "../chat/theme"
import { modelInfo } from "../chat/variant"
import { turnSummaryCommit } from "../chat/summary"
import { SEED_LAUNCH } from "../ui/motion"
import type {
  Host,
  FooterApi,
  FooterEvent,
  FooterPatch,
  FooterPromptRoute,
  Activity,
  LiveStep,
  Wait,
  QueuedPrompt,
  FooterState,
  FooterSubagentState,
  FooterView,
  FormCancel,
  FormReply,
  SettingChange,
  Settings,
  PermissionReply,
  QueuedPromptAction,
  Agent,
  Command,
  Launch,
  Prompt,
  Provider,
  Reference,
  MiniConfig,
  StreamCommit,
} from "../chat/types"

type CycleResult = {
  modelLabel?: string
  status?: string
  variant?: string | undefined
  variants?: string[]
}

type FooterOptions = {
  session?: Accessor<{ id: string; title?: string }>
  directory: () => string
  findFiles: (query: string) => Promise<string[]>
  agents: Agent[]
  references: Reference[]
  // The banner the chat starts with, drawn at once, or after `startup` animates it.
  splash?: { version: string; detail: string }
  startup?: { version: string; detail: string }
  /** This Mini took over from one that restarted: the chat is in the terminal, and `draft` was being written. */
  restored?: { draft?: Prompt; notice?: string }
  /** The chat on a screen of Mini's own. Otherwise it prints into the terminal, and the footer is all Mini draws. */
  fullscreen: boolean
  agent: string | undefined
  modelLabel: string
  model: Launch["model"]
  variant: string | undefined
  first: boolean
  history?: Prompt[]
  theme: MiniTheme
  miniConfig: MiniConfig
  miniSettings: {
    current: Settings
    update?: (change: SettingChange) => Promise<Settings>
  }
  onPermissionReply: (input: PermissionReply) => void | Promise<void>
  onFormReply: (input: FormReply) => void | Promise<void>
  onFormCancel: (input: FormCancel) => void | Promise<void>
  onCycleVariant?: () => CycleResult | void
  onAgentSelect?: (agent: string) => void
  onModelSelect?: (model: NonNullable<Launch["model"]>) => CycleResult | void | Promise<CycleResult | void>
  onVariantSelect?: (variant: string | undefined) => CycleResult | void | Promise<CycleResult | void>
  onInterrupt?: () => void
  /** Shows the rest of a reply that is being written out. */
  onHurry?: () => void
  update?: Update
  /** The favorite models, which OpenCode shares. */
  favorites?: Pick<Host["preferences"], "favorites" | "setFavorite">
  /** The text to copy, or nothing when the session has none of that kind. */
  onCopy?: (target: CopyTarget) => Promise<string | undefined>
  clipboard?: OwnedClipboardService
  onQueuedPromptAction?: (action: QueuedPromptAction, inboxID: string) => Promise<void>
  onEditorOpen: (input: { value: string }) => Promise<string | undefined>
  onSubagentSelect?: (sessionID: string | undefined) => void
  onSubagentInterrupt?: (sessionID: string) => void
  subscribeThemeSignal: (listener: () => void) => () => void
}

// Row by row, as some terminals, tmux too, put a screen that is cleared at once into their history.
const erase = (rows: number) => Array.from({ length: rows }, (_, row) => `\x1b[${row + 1};1H\x1b[2K`).join("")
// Line feeds on the last row move the screen into the history.
const scrollAway = (rows: number) => `\x1b[r\x1b[${rows};1H${"\n".repeat(rows)}`

export function resolveAgent(agents: Agent[], current: string | undefined) {
  const selectable = agents.filter((agent) => agent.mode !== "subagent" && !agent.hidden)
  if (current === undefined) return selectable.at(0)
  return selectable.find((agent) => agent.id === current)
}

// The rows the prompt area starts with.
const FOOTER_ROWS = 4
const PERMISSION_ROWS = 12
const FORM_ROWS = 14
const SUBAGENT_ROWS = SUBAGENT_PANEL_ROWS
const NOTICE_DURATION = 3000
// The tools the viewer opens, besides activities: changes, and a script that failed.
const OUTPUT_TOOLS = new Set(["execute", "write", "edit", "patch"])
const THEME_REFRESH_DELAYS = [1000, 1000] as const

function createEmptySubagentState(): FooterSubagentState {
  return {
    tabs: [],
    details: {},
    permissions: [],
    forms: [],
  }
}

function eventPatch(next: FooterEvent): FooterPatch | undefined {
  if (next.type === "first") {
    return { first: next.first }
  }

  if (next.type === "model") {
    return { model: next.model }
  }

  if (next.type === "turn.send") {
    return {
      phase: "running",
      status: "sending prompt",
      interrupt: 0,
      exit: 0,
    }
  }

  if (next.type === "turn.idle") {
    return {
      phase: "idle",
      status: "",
    }
  }

  if (next.type === "stream.patch") {
    return next.patch
  }

  return undefined
}

export class Footer implements FooterApi {
  private closed = false
  private destroyed = false
  private disposeStatus: () => void
  private prompts = new Set<(input: Prompt) => void>()
  private closes = new Set<() => void>()
  // Microtask-coalesced commit queue. Flushed on next microtask or on close/destroy.
  private queue: StreamCommit[] = []
  private transcript: Transcript
  // Prints the transcript into the terminal when Mini is not full screen.
  private printer: Printer | undefined
  // Rows the footer draws above the prompt then: the end of a reply being written, and the calls that are running.
  private tail = 0
  // The rows the footer keeps for them. It grows with `tail` at once, but gives rows back only as they are printed, or
  // when the turn ends. A footer that shrinks moves up the screen, so the prompt would jump at every call.
  private kept = 0
  // Rows printed in this tick, which the footer may give back.
  private freed = 0
  private settling = false
  // A prompt of several rows is being sent and still has them.
  private sent = false
  // The width the chat was printed at.
  private width: number
  // How high the screen was when what was there before Mini went into the terminal's history.
  private cleared = 0
  private pending = false
  // The chat that is in the terminal already is still loading.
  private restoring = false
  // Fixed portion of footer height above the textarea.
  private base = Math.max(1, FOOTER_ROWS - TEXTAREA_MIN_ROWS)
  private footerRows: Accessor<number>
  private setFooterRows: Setter<number>
  private rows = TEXTAREA_MIN_ROWS
  private agents: Accessor<Agent[]>
  private setAgents: Setter<Agent[]>
  private references: Accessor<Reference[]>
  private setReferences: Setter<Reference[]>
  private commands: Accessor<Command[] | undefined>
  private setCommands: Setter<Command[] | undefined>
  private providers: Accessor<Provider[] | undefined>
  private setProviders: Setter<Provider[] | undefined>
  private currentAgent: Accessor<string>
  private currentAgentID: Accessor<string | undefined>
  private setCurrentAgentID: Setter<string | undefined>
  private currentModel: Accessor<Launch["model"]>
  private setCurrentModel: Setter<Launch["model"]>
  private variants: Accessor<string[]>
  private setVariants: Setter<string[]>
  private currentVariant: Accessor<string | undefined>
  private setCurrentVariant: Setter<string | undefined>
  private theme: Accessor<MiniTheme>
  private setTheme: Setter<MiniTheme>
  private state: Accessor<FooterState>
  private setState: Setter<FooterState>
  private view: Accessor<FooterView>
  private setView: Setter<FooterView>
  private subagent: Accessor<FooterSubagentState>
  private setSubagent: (next: FooterSubagentState) => void
  private live: Accessor<LiveStep[]>
  private setLive: Setter<LiveStep[]>
  private activity: Accessor<Activity | undefined>
  private setActivity: Setter<Activity | undefined>
  private waits: Accessor<Wait[]>
  private setWaits: Setter<Wait[]>
  private liveGap: Accessor<number>
  // Activities and changes, as they printed, for the output viewer.
  private outputs: Accessor<StreamCommit[]>
  private setOutputs: Setter<StreamCommit[]>
  private setLiveGap: Setter<number>
  private setHeld: Setter<StreamCommit | undefined>
  private favorites: Accessor<PreferredModel[]>
  private setFavorites: Setter<PreferredModel[]>
  private queuedPrompts: Accessor<QueuedPrompt[]>
  private setQueuedPrompts: Setter<QueuedPrompt[]>
  private setWaitingPrompts: Setter<QueuedPrompt[]>
  private history: Accessor<Prompt[]>
  private setHistory: Setter<Prompt[]>
  private miniSettings: Accessor<Settings>
  private setMini: Setter<Settings>
  // The key that opens an entry in full, as the keymap has it.
  private expandKey: () => string | undefined = () => undefined
  private promptRoute: FooterPromptRoute = { type: "composer" }
  private subagentMenuRows = SUBAGENT_ROWS
  private interruptTimeout: NodeJS.Timeout | undefined
  private exitTimeout: NodeJS.Timeout | undefined
  private noticeTimeout: NodeJS.Timeout | undefined
  private turnAgent: string | undefined
  // A turn that is over but for what it left in the background. `resumed` once the agent went on by itself.
  private finished: { agent: string; model: string; started: number; duration: string; resumed?: boolean } | undefined
  private sending = false
  private requestExitHandler: (() => boolean) | undefined
  private startup: Accessor<FooterOptions["startup"]>
  private setStartup: Setter<FooterOptions["startup"]>
  private startupTimer: ReturnType<typeof setTimeout> | undefined
  private clipboard: OwnedClipboardService | undefined
  private themes: MiniTheme[]
  private paletteRefreshRunning = false
  private paletteRefreshQueued = false
  private themeRefreshTimeouts: NodeJS.Timeout[] = []
  private unsubscribeThemeSignal = () => {}
  private stopClicks = () => {}

  constructor(
    private renderer: CliRenderer,
    private options: FooterOptions,
  ) {
    this.clipboard = options.clipboard
    const [state, setState] = createSignal<FooterState>({
      phase: "idle",
      status: "",
      notice: "",
      model: options.modelLabel,
      usage: undefined,
      first: options.first,
      interrupt: 0,
      exit: 0,
    })
    this.state = state
    this.setState = setState
    const [view, setView] = createSignal<FooterView>({ type: "prompt" })
    this.view = view
    this.setView = setView
    const [agents, setAgents] = createSignal(options.agents)
    this.agents = agents
    this.setAgents = setAgents
    const [references, setReferences] = createSignal(options.references)
    this.references = references
    this.setReferences = setReferences
    const [commands, setCommands] = createSignal<Command[] | undefined>()
    this.commands = commands
    this.setCommands = setCommands
    const [providers, setProviders] = createSignal<Provider[] | undefined>()
    this.providers = providers
    this.setProviders = setProviders
    const [selectedAgentID, setCurrentAgentID] = createSignal(options.agent)
    const currentAgent = () => resolveAgent(this.agents(), selectedAgentID())
    this.currentAgentID = () => currentAgent()?.id ?? selectedAgentID()
    this.setCurrentAgentID = setCurrentAgentID
    this.currentAgent = () => {
      const agent = currentAgent()
      if (agent) return agent.name
      const selected = selectedAgentID()
      return selected ? Locale.titlecase(selected) : "Default"
    }
    const [currentModel, setCurrentModel] = createSignal<Launch["model"]>(options.model)
    this.currentModel = currentModel
    this.setCurrentModel = setCurrentModel
    const [variants, setVariants] = createSignal<string[]>([])
    this.variants = variants
    this.setVariants = setVariants
    const [currentVariant, setCurrentVariant] = createSignal(options.variant)
    this.currentVariant = currentVariant
    this.setCurrentVariant = setCurrentVariant
    const [theme, setTheme] = createSignal(options.theme)
    this.theme = theme
    this.setTheme = setTheme
    this.themes = [options.theme]
    const [subagent, setSubagent] = createStore<FooterSubagentState>(createEmptySubagentState())
    this.subagent = () => subagent
    this.setSubagent = (next) => {
      setSubagent("tabs", reconcile(next.tabs, { key: "sessionID" }))
      setSubagent("details", reconcile(next.details))
      setSubagent("permissions", reconcile(next.permissions, { key: "id" }))
      setSubagent("forms", reconcile(next.forms, { key: "id" }))
    }
    const [sentPrompts, setQueuedPrompts] = createSignal<QueuedPrompt[]>([])
    const [waitingPrompts, setWaitingPrompts] = createSignal<QueuedPrompt[]>([])
    const queuedPrompts = () => [...sentPrompts(), ...waitingPrompts()]
    this.queuedPrompts = queuedPrompts
    this.setWaitingPrompts = setWaitingPrompts
    const [live, setLive] = createSignal<LiveStep[]>([])
    this.live = live
    this.setLive = setLive
    const [activity, setActivity] = createSignal<Activity | undefined>()
    this.activity = activity
    this.setActivity = setActivity
    const [waits, setWaits] = createSignal<Wait[]>([])
    this.waits = waits
    this.setWaits = setWaits
    const [liveGap, setLiveGap] = createSignal(1)
    this.liveGap = liveGap
    this.setLiveGap = setLiveGap
    const [outputs, setOutputs] = createSignal<StreamCommit[]>([])
    this.outputs = outputs
    this.setOutputs = setOutputs
    const [favorites, setFavorites] = createSignal<PreferredModel[]>([], { equals: Bun.deepEquals })
    this.favorites = favorites
    this.setFavorites = setFavorites
    // Loaded ahead, so the model menu opens with them.
    this.loadFavorites()
    const [held, setHeld] = createSignal<StreamCommit | undefined>()
    this.setHeld = setHeld
    const [footerRows, setFooterRows] = createSignal(FOOTER_ROWS)
    this.footerRows = footerRows
    this.setFooterRows = setFooterRows
    this.setQueuedPrompts = setQueuedPrompts
    const [history, setHistory] = createSignal(options.history ?? [])
    this.history = history
    this.setHistory = setHistory
    const [miniSettings, setMini] = createSignal(options.miniSettings.current)
    this.miniSettings = miniSettings
    this.setMini = setMini
    const [startup, setStartup] = createSignal(options.startup)
    this.startup = startup
    this.setStartup = setStartup
    this.transcript = new Transcript({
      shellOutput: () => this.miniSettings().shell_output === "show",
      quiet: () => this.miniSettings().tools === "hide",
      mono: () => this.miniSettings().mono,
      markdown: options.miniConfig.session?.markdown,
    })
    this.width = renderer.terminalWidth
    this.restoring = options.restored !== undefined && !options.fullscreen
    if (!options.fullscreen)
      this.printer = new Printer(renderer, this.transcript, {
        theme: this.theme,
        mono: () => this.miniSettings().mono,
        agentColor: (agent) =>
          agentColor(this.theme().footer, this.agents(), agent ?? this.currentAgentID(), this.miniSettings().mono),
        expand: () => this.expandKey(),
        held: this.restoring,
        onPrint: this.handlePrint,
      })
    if (options.restored?.notice) this.setNotice(options.restored.notice)
    if (options.splash) this.transcript.splash(options.splash)

    // Keep the terminal records alive across view changes and session switches.
    this.disposeStatus = createRoot((dispose) => {
      createProgramStatus({
        renderer,
        sessions: () => {
          const session = options.session?.()
          if (!session?.id) return []
          if (view().type === "permission")
            return [{ ...session, state: "blocked", kind: "permission", message: "Permission needs input" }]
          if (view().type === "form")
            return [{ ...session, state: "blocked", kind: "question", message: "Input needs response" }]
          if (
            state().phase === "running" ||
            this.sending ||
            queuedPrompts().length ||
            subagent.tabs.some((tab) => tab.status === "running")
          )
            return [{ ...session, state: "working" }]
          return []
        },
      })
      return dispose
    })

    this.renderer.addPostProcessFn(this.handleFrame)
    this.renderer.on(CliRenderEvents.FOCUSED_EDITOR, this.handleEditor)
    this.renderer.on(CliRenderEvents.DESTROY, this.handleDestroy)
    this.renderer.on(CliRenderEvents.RESIZE, this.handleResize)
    this.renderer.on(CliRenderEvents.PALETTE, this.handlePalette)
    this.renderer.on(CliRenderEvents.THEME_MODE, this.handleThemeRefresh)
    this.renderer.prependInputHandler(this.handleThemeNotification)
    this.unsubscribeThemeSignal = options.subscribeThemeSignal(this.handleThemeSignal)
    if (this.printer && options.miniConfig.mouse) this.stopClicks = createClicks(renderer)

    const footer = this
    void render(
      () =>
        createComponent(Keymap.Provider, {
          config: options.miniConfig,
          get children() {
            return createComponent(FooterLayout, {
              directory: options.directory,
              state: footer.state,
              startup: footer.startup,
              view: footer.view,
              subagent: footer.subagent,
              queuedPrompts: footer.queuedPrompts,
              live: footer.live,
              activity: footer.activity,
              waits: footer.waits,
              onExpandKey: (key) => (footer.expandKey = key),
              liveGap: footer.liveGap,
              outputs: footer.outputs,
              held,
              transcript: footer.transcript,
              fullscreen: options.fullscreen,
              printing: footer.printer?.live,
              behind: footer.printer?.behind,
              onTail: footer.syncTail,
              rows: footer.footerRows,
              onCopyText: footer.handleCopyText,
              onNotice: (text) => footer.setNotice(text),
              findFiles: options.findFiles,
              agents: footer.agents,
              references: footer.references,
              commands: footer.commands,
              providers: footer.providers,
              currentAgent: footer.currentAgent,
              currentAgentID: footer.currentAgentID,
              currentModel: footer.currentModel,
              variants: footer.variants,
              currentVariant: footer.currentVariant,
              theme: footer.theme,
              miniConfig: options.miniConfig,
              get mono() {
                return footer.miniSettings().mono
              },
              miniSettings: footer.miniSettings,
              history: footer.history,
              onSubmit: footer.handlePrompt,
              onSending: footer.handleSending,
              onPermissionReply: footer.handlePermissionReply,
              onFormReply: footer.handleFormReply,
              onFormCancel: footer.handleFormCancel,
              onCycle: footer.handleCycle,
              onInterrupt: footer.handleInterrupt,
              update: options.update,
              draft: options.restored?.draft,
              onCopy: footer.handleCopy,
              onQueuedPromptAction: options.onQueuedPromptAction,
              onEditorOpen: (input) => {
                footer.finishStartup()
                return options.onEditorOpen(input)
              },
              onInputClear: footer.handleInputClear,
              onExitRequest: footer.handleExit,
              onRequestExit: footer.setRequestExitHandler,
              onExit: () => footer.close(),
              onAgentSelect: footer.handleAgentSelect,
              onModelSelect: footer.handleModelSelect,
              onVariantSelect: footer.handleVariantSelect,
              favorites: footer.favorites,
              onModelMenu: footer.loadFavorites,
              onFavorite: footer.handleFavorite,
              onRows: footer.syncRows,
              onLayout: footer.syncLayout,
              onStatus: footer.setStatus,
              onSettingChange: footer.handleSettingChange,
              onSubagentSelect: options.onSubagentSelect,
              onSubagentInterrupt: options.onSubagentInterrupt,
            })
          },
        }),
      this.renderer,
    ).catch(() => {
      if (!this.isGone) {
        this.close()
      }
    })
    if (options.startup)
      this.startupTimer = setTimeout(() => this.finishStartup(), (SEED_LAUNCH.frames.length - 1) * SEED_LAUNCH.interval)
  }

  public finishStartup(): void {
    const startup = this.startup()
    if (!startup) return
    clearTimeout(this.startupTimer)
    this.startupTimer = undefined
    this.setStartup(undefined)
    if (this.isGone) return
    // The row it had goes as the banner is printed.
    if (this.printer) this.kept++
    this.applyHeight()
    this.transcript.splash(startup)
    this.settleFooter()
  }

  public get isClosed(): boolean {
    return this.closed || this.isGone
  }

  private get isGone(): boolean {
    return this.destroyed || this.renderer.isDestroyed
  }

  public onPrompt(fn: (input: Prompt) => void): () => void {
    this.prompts.add(fn)
    return () => {
      this.prompts.delete(fn)
    }
  }

  public onClose(fn: () => void): () => void {
    if (this.isClosed) {
      fn()
      return () => {}
    }

    this.closes.add(fn)
    return () => {
      this.closes.delete(fn)
    }
  }

  public event(next: FooterEvent): void {
    if (next.type === "restored") {
      if (!this.restoring) return
      this.restoring = false
      this.flush()
      this.printer?.resume(true)
      this.reprint()
      return
    }

    if (next.type === "history") {
      this.setHistory(next.history)
      return
    }

    if (next.type === "agent") {
      this.setCurrentAgentID(next.agent)
      return
    }

    if (next.type === "model") {
      this.setCurrentModel(next.selection)
    }

    if (next.type === "turn.duration") {
      this.finishStartup()
      const agent = this.turnAgent ?? this.currentAgent()
      this.turnAgent = undefined
      if (this.miniSettings().turn_summary === "hide") return
      const current = this.currentModel()
      this.finished = {
        agent,
        model: current ? modelInfo(this.providers(), current).model : this.state().model,
        started: next.started,
        duration: Locale.duration(Math.max(0, Date.now() - next.started)),
      }
      if (this.waits().length === 0) this.summarize()
      return
    }

    if (next.type === "catalog") {
      if (this.isGone) {
        return
      }

      this.setAgents(next.agents)
      this.setReferences(next.references)
      if (next.commands !== undefined) {
        this.setCommands(next.commands)
      }
      return
    }

    if (next.type === "models") {
      if (this.isGone) {
        return
      }

      this.setProviders(next.providers)
      return
    }

    if (next.type === "variants") {
      if (this.isGone) {
        return
      }

      this.setVariants(next.variants)
      this.setCurrentVariant(next.current)
      return
    }

    if (next.type === "queued.prompts") {
      if (this.isGone) {
        return
      }

      this.setQueuedPrompts(next.prompts)
      return
    }

    if (next.type === "waiting.prompts") {
      if (!this.isGone) this.setWaitingPrompts(next.prompts)
      return
    }

    if (next.type === "stream.waiting") {
      // After the rows queued before it, so what is over leaves in the frame its line shows.
      queueMicrotask(() => {
        if (this.isGone) return
        this.flush()
        this.setWaits(next.waits)
      })
      return
    }

    const patch = eventPatch(next)
    if (patch) {
      // Another prompt ends the wait for the last turn. When the agent goes on by itself, the turn took until now.
      if (next.type === "turn.send") this.summarize()
      else if (this.finished && patch.phase === "running") this.finished.resumed = true
      else if (this.finished?.resumed && patch.phase === "idle" && this.waits().length === 0)
        this.summarize(Locale.duration(Date.now() - this.finished.started))
      if (typeof patch.status === "string") {
        this.clearNoticeTimer()
        patch.notice = ""
      }
      if (next.type === "turn.send") {
        // Initial hydration can still report idle while the local prompt is being admitted.
        this.sending = true
        this.turnAgent = this.currentAgent()
        this.clearInterruptTimer()
        this.clearExitTimer()
      }
      if (next.type === "turn.idle") this.sending = false
      this.patch(patch)
      return
    }

    if (next.type === "stream.held") {
      this.setHeld(next.commit)
      return
    }

    if (next.type === "stream.tools") {
      // After the rows queued before it, so a finished call leaves the running ones in the frame its row shows.
      queueMicrotask(() => {
        if (this.isGone) return
        this.flush()
        batch(() => {
          this.setLiveGap(this.transcript.toolGap(next.activity !== undefined))
          this.setActivity(next.activity)
          this.setLive(next.steps)
        })
      })
      return
    }

    if (next.type === "stream.subagent") {
      if (this.isGone) {
        return
      }

      this.setSubagent(next.state)
      this.applyHeight()
      return
    }

    if (next.type === "stream.view") {
      this.present(next.view)
    }
  }

  private patch(next: FooterPatch): void {
    if (this.isGone) {
      return
    }

    const prev = this.state()
    const state = {
      phase: next.phase ?? prev.phase,
      status: typeof next.status === "string" ? next.status : prev.status,
      notice: typeof next.notice === "string" ? next.notice : prev.notice,
      model: typeof next.model === "string" ? next.model : prev.model,
      usage: "usage" in next ? next.usage : prev.usage,
      first: typeof next.first === "boolean" ? next.first : prev.first,
      interrupt:
        typeof next.interrupt === "number" && Number.isFinite(next.interrupt)
          ? Math.max(0, Math.floor(next.interrupt))
          : prev.interrupt,
      exit:
        typeof next.exit === "number" && Number.isFinite(next.exit) ? Math.max(0, Math.floor(next.exit)) : prev.exit,
    }

    if (state.phase === "idle") {
      state.interrupt = 0
    }

    this.setState(state)

    if (prev.phase === "running" && state.phase === "idle") {
      this.flush()
      this.transcript.finish()
      this.settleFooter()
    }
  }

  private present(view: FooterView): void {
    if (this.isGone) {
      return
    }

    if (view.type !== "prompt") this.finishStartup()
    this.setView(view)
    this.applyHeight()
  }

  // Queues a transcript commit. Consecutive progress chunks for the same part coalesce by appending text, and the queue
  // goes to the transcript on the next microtask, so a burst of events from one reducer pass is one update.
  public append(commit: StreamCommit): void {
    if (this.isGone) {
      return
    }

    this.finishStartup()
    const partID = commit.partID
    if (
      partID &&
      commit.kind === "tool" &&
      commit.phase === "final" &&
      ((commit.activity && !commit.activity.waits) || (commit.part && OUTPUT_TOOLS.has(commit.part.name)))
    ) {
      this.setOutputs((list) =>
        list.some((item) => item.partID === partID)
          ? list.map((item) => (item.partID === partID ? commit : item))
          : [...list, commit],
      )
    }
    if (this.miniSettings().tools === "hide" && hiddenTool(commit)) return
    // A resumed session may bring back a summary from before the setting changed.
    if (this.miniSettings().turn_summary === "hide" && commit.summary) return
    const last = this.queue.at(-1)
    const merged = last ? coalesceProgressCommit(last, commit) : undefined
    if (merged) this.queue[this.queue.length - 1] = merged
    else this.queue.push(commit)

    if (this.pending) {
      return
    }

    this.pending = true
    queueMicrotask(() => {
      this.pending = false
      this.flush()
    })
  }

  /** Prints the line under the turn that is over, once. */
  private summarize(duration?: string) {
    const turn = this.finished
    this.finished = undefined
    if (turn)
      this.append(turnSummaryCommit({ agent: turn.agent, model: turn.model, duration: duration ?? turn.duration }))
  }

  public idle(): Promise<void> {
    if (this.isGone) {
      return Promise.resolve()
    }

    this.flush()
    // Closing ends a reply that was still being written, so all of it prints.
    if (this.closed || this.state().phase === "idle") this.transcript.finish()
    return (this.printer?.idle() ?? Promise.resolve()).then(() => this.renderer.idle()).catch(() => {})
  }

  /** Forgets the chat for another session and starts it again with `splash`. */
  public clear(splash?: { version: string; detail: string }): void {
    if (this.isGone) return
    this.finishStartup()
    this.queue.length = 0
    this.setHeld(undefined)
    this.setLive([])
    this.setActivity(undefined)
    this.setWaits([])
    this.finished = undefined
    this.setOutputs([])
    this.transcript.reset()
    this.printer?.reset()
    if (splash) this.transcript.splash(splash)
  }

  /** The chat as text, to print on the terminal's own screen once Mini has left it. */
  public chatText(): string {
    // Printed as it went.
    if (this.printer) return ""
    this.flush()
    return transcriptText(this.transcript.items(), this.theme(), this.miniSettings().mono, this.renderer.terminalWidth)
  }

  public currentTheme(): MiniTheme {
    return this.theme()
  }

  public currentSettings(): Settings {
    return this.miniSettings()
  }

  private destroyTheme(theme: MiniTheme): void {
    const index = this.themes.indexOf(theme)
    if (index === -1) {
      return
    }

    this.themes.splice(index, 1)
    theme.block.syntax?.destroy()
  }

  public close(): void {
    if (this.closed) {
      return
    }

    this.finishStartup()
    this.flush()
    this.notifyClose()
  }

  public requestExit(): boolean {
    return this.requestExitHandler?.() ?? this.handleExit()
  }

  public destroy(): void {
    this.handleDestroy()
  }

  private notifyClose(): void {
    if (this.closed) {
      return
    }

    this.closed = true
    for (const fn of [...this.closes]) {
      fn()
    }
  }

  private setStatus = (status: string): void => {
    this.setNotice(status)
  }

  private setNotice(status: string): void {
    this.clearNoticeTimer()
    this.patch({ notice: status })
    if (!status) return

    this.noticeTimeout = setTimeout(() => {
      this.noticeTimeout = undefined
      this.patch({ notice: "" })
    }, NOTICE_DURATION)
  }

  private setRequestExitHandler = (fn?: () => boolean): void => {
    this.requestExitHandler = fn
  }

  private handleInputClear = (): void => {
    this.clearInterruptTimer()
    this.clearExitTimer()
    if (this.state().interrupt === 0 && this.state().exit === 0) {
      return
    }

    this.patch({ interrupt: 0, exit: 0 })
  }

  // Every field Mini has gets the same cursor.
  private handleEditor = (): void => {
    const editor = this.renderer.currentFocusedEditor
    if (editor) editor.cursorStyle = this.options.miniConfig.cursor
  }

  // Read on every frame, so turning mono on or off takes effect at once.
  private handleFrame = (buffer: OptimizedBuffer): void => {
    if (this.miniSettings().mono) monoFrame(buffer, buffer.height - this.footerRows())
  }

  // Text selected with the mouse. Only the clipboard is worth a word: a terminal says nothing of its primary selection.
  private handleCopyText = (text: string, selections: ClipboardSelections): void => {
    const said = (notice: string) => selections.includes("clipboard") && this.setNotice(notice)
    void (this.clipboard ??= terminalClipboard(this.renderer))
      .write(text, selections)
      .then(() => said("copied"))
      .catch(() => said("failed to copy"))
  }

  private handleResize = (): void => {
    if (this.isGone) return
    this.applyHeight()
    this.reprint()
  }

  // The terminal rewraps what was printed into it when its width changes, and leaves the footer's old rows among them.
  // So the end of the chat is printed again on a clear screen. The terminal's history is not Mini's to clear.
  private reprint(): void {
    // While the chat loads after a restart there is nothing to print yet.
    if (!this.printer || this.restoring || this.width === this.renderer.terminalWidth) return
    this.width = this.renderer.terminalWidth
    this.printer.reprint((keep) => {
      const rows = this.renderer.terminalHeight
      // After that the screen is all Mini's, until it grows and the terminal takes rows back out of its history.
      const scroll = keep && rows > this.cleared
      if (scroll) this.cleared = rows
      this.renderer["nativeSession"].write(new TextEncoder().encode(scroll ? scrollAway(rows) : erase(rows)))
      this.renderer.resetSplitFooterForReplay()
      this.kept = this.tail
    })
  }

  private applyHeight(): void {
    const type = this.view().type
    const route = this.promptRoute.type
    const panel = panelLayout(this.renderer.terminalHeight)
    const prompt = promptLayout(this.renderer.terminalHeight)
    const desired =
      type === "permission"
        ? this.base + PERMISSION_ROWS
        : type === "form"
          ? this.base + FORM_ROWS
          : ["command", "skill", "agent", "model", "variant", "settings"].includes(route)
            ? 1 + panel.frame + panel.limit
            : route === "queued-menu" || route === "subagent-menu" || route === "update"
              ? 1 + this.subagentMenuRows
              : route === "subagent" || route === "output"
                ? this.base + SUBAGENT_INSPECTOR_ROWS
                : prompt.padding * 2 + 1 + this.rows
    const height = Math.max(
      1,
      Math.min(
        desired + (this.startup() ? 1 : 0),
        this.renderer.terminalHeight - (type === "prompt" && route === "composer" ? 1 : 0),
      ),
    )

    this.setFooterRows(height)
    this.syncFooter()
  }

  private syncTail = (rows: number): void => {
    this.tail = rows
    this.syncFooter()
    this.settleFooter()
  }

  // Gives back the rows nothing was printed for, such as a call whose result is shorter than what it showed while it
  // ran. That moves the prompt up, so it waits until the turn is over and all of it is printed.
  private settleFooter(): void {
    if (!this.printer || this.settling || this.kept <= this.tail || this.state().phase !== "idle") return
    this.settling = true
    void this.printer.idle().then(() => {
      this.settling = false
      if (this.isGone || this.state().phase !== "idle") return
      this.kept = this.tail
      this.syncFooter()
    })
  }

  private handlePrint = (rows: number): void => {
    this.freed += rows
    this.syncFooter()
    // What drew those rows above the prompt lets go of them next, in this tick.
    queueMicrotask(() => (this.freed = 0))
  }

  // When the chat prints into the terminal, the renderer has only the rows the footer needs.
  private syncFooter(): void {
    if (!this.printer || this.isGone) return
    const given = Math.min(Math.max(0, this.kept - this.tail), this.freed)
    this.freed -= given
    this.kept = Math.max(this.tail, this.kept - given)
    const height = Math.max(1, Math.min(this.footerRows() + this.kept, this.renderer.terminalHeight))
    if (this.renderer.footerHeight !== height) this.renderer.footerHeight = height
  }

  private syncRows = (value: number): void => {
    if (this.isGone) {
      return
    }

    const rows = Math.max(TEXTAREA_MIN_ROWS, value)
    if (rows === this.rows) {
      return
    }

    // A prompt of several rows that was sent keeps them until it is printed as a message. Without that the footer
    // moves up as the prompt empties and back down as the message lands.
    if (this.printer && this.sent && rows < this.rows) this.kept += this.rows - rows
    this.sent = false
    this.rows = rows
    if (this.view().type === "prompt") {
      this.applyHeight()
    }
  }

  private syncLayout = (next: { route: FooterPromptRoute; subagentRows: number }): void => {
    if (next.route.type !== "composer") this.finishStartup()
    this.promptRoute = next.route
    this.subagentMenuRows = next.subagentRows
    if (this.view().type === "prompt") {
      this.applyHeight()
    }
  }

  private handlePrompt = (input: Prompt): boolean => {
    if (this.isClosed) {
      return false
    }

    if (this.state().first) {
      this.patch({ first: false })
    }

    if (this.prompts.size === 0) {
      this.setNotice("input queue unavailable")
      return false
    }

    for (const fn of [...this.prompts]) {
      fn(input)
    }

    return true
  }

  private handleSending = (): void => {
    this.sent = this.rows > TEXTAREA_MIN_ROWS
  }

  private handlePermissionReply = async (input: PermissionReply): Promise<void> => {
    if (this.isClosed) {
      return
    }

    await this.options.onPermissionReply(input)
  }

  private handleFormReply = async (input: FormReply): Promise<void> => {
    if (this.isClosed) return
    await this.options.onFormReply(input)
  }

  private handleFormCancel = async (input: FormCancel): Promise<void> => {
    if (this.isClosed) return
    await this.options.onFormCancel(input)
  }

  private handleCopy = (target: CopyTarget): void => {
    void Promise.resolve(this.options.onCopy?.(target))
      .then(async (text) => {
        if (this.isGone) return
        if (!text) return this.setNotice(`no ${COPY_LABELS[target]} to copy yet`)
        await (this.clipboard ??= terminalClipboard(this.renderer)).write(text)
        this.setNotice(`${COPY_LABELS[target]} copied`)
      })
      .catch(() => this.setNotice(`failed to copy ${COPY_LABELS[target]}`))
  }

  private handleCycle = (): void => {
    const result = this.options.onCycleVariant?.()
    if (!result) {
      this.setNotice("no variants available")
      return
    }

    this.applySelectionResult(result)
    if (result.status === undefined) this.setNotice("variant updated")
  }

  private handleModelSelect = (model: NonNullable<Launch["model"]>): void => {
    if (this.isClosed) {
      return
    }

    const previous = this.currentModel()
    this.setCurrentModel(model)
    if (!previous || previous.providerID !== model.providerID || previous.modelID !== model.modelID) {
      this.setCurrentVariant(undefined)
    }
    void Promise.resolve()
      .then(() => this.options.onModelSelect?.(model))
      .then((result) => {
        const current = this.currentModel()
        if (
          !result ||
          this.isClosed ||
          !current ||
          current.providerID !== model.providerID ||
          current.modelID !== model.modelID
        ) {
          return
        }
        this.applySelectionResult(result)
      })
      .catch(() => {})
  }

  // OpenCode may have changed them since.
  private loadFavorites = (): void => {
    void this.options.favorites?.favorites().then(this.setFavorites, () => {})
  }

  private handleFavorite = (model: PreferredModel): void => {
    const enabled = !this.favorites().some((item) => preferenceKey(item) === preferenceKey(model))
    this.setFavorites((list) => favoriteModels(model, list, enabled))
    void this.options.favorites?.setFavorite(model, enabled)
  }

  private handleAgentSelect = (agent: string): void => {
    if (this.isClosed || this.currentAgentID() === agent) return
    this.setCurrentAgentID(agent)
    this.options.onAgentSelect?.(agent)
    this.setNotice(`agent ${this.currentAgent()}`)
  }

  private handleVariantSelect = (variant: string | undefined): void => {
    if (this.isClosed) {
      return
    }

    const model = this.currentModel()
    void Promise.resolve()
      .then(() => this.options.onVariantSelect?.(variant))
      .then((result) => {
        const current = this.currentModel()
        if (
          !result ||
          this.isClosed ||
          (model && (!current || current.providerID !== model.providerID || current.modelID !== model.modelID))
        ) {
          return
        }
        this.applySelectionResult(result)
      })
      .catch(() => {})
  }

  private applySelectionResult(result: CycleResult): void {
    if ("variants" in result) this.setVariants(result.variants ?? [])
    if ("variant" in result) this.setCurrentVariant(result.variant)
    if (result.modelLabel) this.patch({ model: result.modelLabel })
    if (result.status) this.setNotice(result.status)
  }

  private handleSettingChange = async (change: SettingChange): Promise<void> => {
    if (!this.options.miniSettings.update) {
      this.setNotice("settings are unavailable")
      return
    }

    try {
      const settings = await this.options.miniSettings.update(change)
      if (this.isClosed) return
      this.setMini(settings)
      this.setNotice("settings updated")
    } catch (error) {
      this.setNotice("failed to save settings")
      throw error
    }
  }

  private clearInterruptTimer(): void {
    if (!this.interruptTimeout) {
      return
    }

    clearTimeout(this.interruptTimeout)
    this.interruptTimeout = undefined
  }

  private clearNoticeTimer(): void {
    if (this.noticeTimeout) clearTimeout(this.noticeTimeout)
    this.noticeTimeout = undefined
  }

  private armInterruptTimer(): void {
    this.clearInterruptTimer()
    this.interruptTimeout = setTimeout(() => {
      this.interruptTimeout = undefined
      if (this.isGone || this.state().phase !== "running") {
        return
      }

      this.patch({ interrupt: 0 })
    }, 5000)
  }

  private clearExitTimer(): void {
    if (!this.exitTimeout) {
      return
    }

    clearTimeout(this.exitTimeout)
    this.exitTimeout = undefined
  }

  private armExitTimer(): void {
    this.clearExitTimer()
    this.exitTimeout = setTimeout(() => {
      this.exitTimeout = undefined
      if (this.isGone || this.isClosed) {
        return
      }

      this.patch({ exit: 0 })
    }, 5000)
  }

  // Two-press interrupt: first press shows a hint ("esc again to interrupt"),
  // second press within 5 seconds fires onInterrupt. The timer resets the
  // counter if the user doesn't follow through.
  private handleInterrupt = (): boolean => {
    if (this.isClosed || this.state().phase !== "running") {
      return false
    }

    const next = this.state().interrupt + 1
    this.patch({ interrupt: next })

    this.options.onHurry?.()
    if (next < 2) {
      this.armInterruptTimer()
      return true
    }

    this.clearInterruptTimer()
    this.patch({ interrupt: 0 })
    this.setNotice("interrupting")
    this.options.onInterrupt?.()
    return true
  }

  private handleExit = (): boolean => {
    if (this.isClosed) {
      return true
    }

    this.clearInterruptTimer()
    const next = this.state().exit + 1
    this.patch({ exit: next, interrupt: 0 })

    if (next < 2) {
      this.armExitTimer()
      return true
    }

    this.clearExitTimer()
    this.patch({ exit: 0, status: "exiting" })
    this.close()
    return true
  }

  // Everything on screen takes the new colours in place; the old theme goes once nothing draws with it.
  private applyTheme(theme: MiniTheme): void {
    const previous = this.theme()
    if (theme === previous) return
    this.themes.push(theme)
    this.setTheme(theme)
    this.renderer.setBackgroundColor(theme.background)
    this.renderer.setSelectionColors(theme.highlight.bg, theme.highlight.fg)
    void this.renderer
      .idle()
      .catch(() => {})
      .finally(() => this.destroyTheme(previous))
  }

  private handlePalette = (): Promise<void> | undefined => {
    if (this.isGone || this.paletteRefreshRunning) return
    const mono = this.miniSettings().mono
    return resolveTheme(this.renderer, this.options.miniConfig.theme, mono).then((theme) => {
      if (this.isGone || mono !== this.miniSettings().mono) return theme.block.syntax?.destroy()
      this.applyTheme(theme)
    })
  }

  private handleThemeNotification = (sequence: string): boolean => {
    if (sequence !== "\x1b[?997;1n" && sequence !== "\x1b[?997;2n") {
      return false
    }

    // OpenTUI clears its palette cache only when dark/light mode changes.
    // Refresh for same-mode terminal theme swaps too.
    queueMicrotask(this.handleThemeRefresh)
    return false
  }

  private handleThemeRefresh = (): Promise<void> | undefined => {
    if (this.isGone) {
      return
    }
    if (this.miniSettings().mono) return this.handlePalette()

    if (this.paletteRefreshRunning) {
      this.paletteRefreshQueued = true
      return
    }

    this.paletteRefreshRunning = true
    const retry = this.renderer.paletteDetectionStatus === "detecting"
    this.renderer.clearPaletteCache()
    return this.renderer
      .getPalette({ size: 256 })
      .catch(() => {})
      .then(() => {
        this.paletteRefreshRunning = false
        if (!retry && !this.paletteRefreshQueued) {
          // Theme files can change without a new terminal palette.
          return this.handlePalette()
        }

        this.paletteRefreshQueued = false
        return this.handleThemeRefresh()
      })
  }

  public refreshTheme() {
    return this.handleThemeRefresh()
  }

  private handleThemeSignal = (): void => {
    // Omarchy signals immediately after requesting a terminal config reload.
    for (const timeout of this.themeRefreshTimeouts) clearTimeout(timeout)
    this.themeRefreshTimeouts = THEME_REFRESH_DELAYS.map((delay) =>
      setTimeout(() => {
        void this.handleThemeRefresh()
      }, delay),
    )
  }

  private handleDestroy = (): void => {
    if (this.destroyed) {
      return
    }

    clearTimeout(this.startupTimer)
    this.startupTimer = undefined
    this.flush()
    this.destroyed = true
    this.printer?.destroy()
    this.disposeStatus()
    this.notifyClose()
    this.clearInterruptTimer()
    this.clearExitTimer()
    this.clearNoticeTimer()
    this.renderer.removePostProcessFn(this.handleFrame)
    this.renderer.off(CliRenderEvents.FOCUSED_EDITOR, this.handleEditor)
    this.renderer.off(CliRenderEvents.DESTROY, this.handleDestroy)
    this.renderer.off(CliRenderEvents.RESIZE, this.handleResize)
    this.renderer.off(CliRenderEvents.PALETTE, this.handlePalette)
    this.renderer.off(CliRenderEvents.THEME_MODE, this.handleThemeRefresh)
    this.renderer.removeInputHandler(this.handleThemeNotification)
    this.unsubscribeThemeSignal()
    this.stopClicks()
    for (const timeout of this.themeRefreshTimeouts) clearTimeout(timeout)
    this.themeRefreshTimeouts.length = 0
    this.prompts.clear()
    this.closes.clear()
    void this.clipboard?.dispose().catch(() => {})
    void this.renderer.closed
      .catch(() => {})
      .then(() => {
        for (const theme of [...this.themes]) this.destroyTheme(theme)
      })
  }

  private flush(): void {
    const batch = this.queue.splice(0)
    if (this.isGone) return
    batch.forEach((item) => this.transcript.append(item))
  }
}

/** Whether an entry has nothing to show while tool calls are hidden. */
function hiddenTool(commit: StreamCommit) {
  if (commit.partID?.startsWith("skill:")) return true
  if (commit.kind === "tool" && commit.image) return true
  return commit.kind === "tool" && entryBody(commit, { quiet: true }).type === "none"
}

/** @internal Exported for queue identity regression tests. */
export function coalesceProgressCommit(previous: StreamCommit, current: StreamCommit): StreamCommit | undefined {
  if (
    previous.phase !== "progress" ||
    current.phase !== "progress" ||
    previous.kind !== current.kind ||
    previous.source !== current.source ||
    previous.messageID !== current.messageID ||
    previous.partID !== current.partID ||
    previous.tool !== current.tool ||
    previous.toolState !== current.toolState
  )
    return
  return { ...current, text: previous.text + current.text }
}
