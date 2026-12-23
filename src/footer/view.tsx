/** @jsxImportSource @opentui/solid */
// The screen, top to bottom: the transcript, then the prompt or what replaces it, an open menu, and the status line.
// When the chat prints into the terminal, the transcript's place is taken by the rows that are not printed yet.
//
// All state comes from `footer.ts` as signals.
import { useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../base/dimensions"
import { MouseButton, TextBuffer, TextBufferView, type MouseEvent } from "@opentui/core"
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { Spinner } from "../component/spinner"
import { WORK_SPINNERS, SEED_LAUNCH, SEED_MONO } from "../ui/motion"
import { entrySplashLayout } from "../transcript/splash"
import {
  SUBAGENT_PANEL_ROWS,
  AgentMenu,
  CommandMenu,
  ModelMenu,
  QueueMenu,
  SettingsMenu,
  SubagentMenu,
  VariantMenu,
} from "./command"
import { MENU_ROWS, Menu } from "./menu"
import { SubagentView } from "./subagent"
import { FindBar } from "./find"
import { OutputView } from "./output"
import { PromptBody, createPromptState, type PromptCommand } from "./prompt"
import { promptAppend } from "../chat/prompt"
import { PermissionBody } from "./permission"
import { FormBody } from "./form"
import { LiveView, liveRows, type LiveRows } from "./live"
import { EntryContent } from "../transcript/entry"
import { entryBody } from "../transcript/body"
import { Entry, TranscriptView, openKey, type Transcript } from "../transcript/transcript"
import { opens } from "../chat/activity"
import type { Live } from "../transcript/printer"
import { UpdateBox } from "./update"
import type { CopyTarget } from "../chat/copy"
import type { Update } from "../chat/update"
import { createFormState, type FormState } from "../chat/form"
import { statusline } from "./width"
import { Keymap } from "../context/keymap"
import type { ClipboardSelections, ClipboardService } from "../context/clipboard"
import { clickedLink, copySelection, releaseSelection, selectionKey } from "./selection"
import { copyMode } from "../config/settings"
import { modelInfo } from "../chat/variant"
import { monoShortcut } from "../chat/mono"
import type { PreferredModel } from "../base/preference"
import { stringWidth } from "../base/width"
import { formatContextUsage } from "../base/session"
import { errorMessage } from "../base/error"
import { createSingleFlight } from "../base/flight"

import type {
  FooterPromptRoute,
  Activity,
  Wait,
  LiveStep,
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
  Release,
  MiniConfig,
  StreamCommit,
} from "../chat/types"
import { agentColor, type MiniTheme } from "../chat/theme"

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })

// The most rows the held reply takes above the prompt when the chat prints into the terminal.
const HELD_ROWS = 8

const EMPTY_BORDER = {
  topLeft: "",
  bottomLeft: "",
  vertical: "",
  topRight: "",
  bottomRight: "",
  horizontal: " ",
  bottomT: "",
  topT: "",
  cross: "",
  leftT: "",
  rightT: "",
}

type FooterLayoutProps = {
  directory: () => string
  findFiles: (query: string) => Promise<string[]>
  agents: () => Agent[]
  references: () => Reference[]
  commands: () => Command[] | undefined
  providers: () => Provider[] | undefined
  currentAgent: () => string
  currentAgentID: () => string | undefined
  currentModel: () => Launch["model"]
  variants: () => string[]
  currentVariant: () => string | undefined
  state: () => FooterState
  startup?: () => { version: string; detail: string } | undefined
  view?: () => FooterView
  subagent?: () => FooterSubagentState
  queuedPrompts?: () => QueuedPrompt[]
  live?: () => LiveStep[]
  // What the model does until it says or changes something. It prints once that is over.
  activity?: () => Activity | undefined
  // What still runs in the background. It shows once the agent is done talking.
  waits?: () => Wait[]
  // Tells what key opens an entry in full, for the entries that are printed.
  onExpandKey?: (key: () => string | undefined) => void
  // The blank rows above the first running call.
  liveGap?: () => number
  // Activities and changes, oldest first, for the output viewer.
  outputs?: () => StreamCommit[]
  // Reply text the stream holds back for now, drawn after the transcript.
  held?: () => StreamCommit | undefined
  transcript: Transcript
  // The rows below the transcript.
  rows: () => number
  // A drag selected text in the transcript.
  /** Copies text that was selected with the mouse. */
  onCopyText: (text: string, selections: ClipboardSelections) => void
  /** Says something in the status line for a moment. */
  onNotice: (text: string) => void
  theme: () => MiniTheme
  miniConfig: MiniConfig
  mono: boolean
  miniSettings: () => Settings
  history?: () => Prompt[]
  clipboard?: Pick<ClipboardService, "read">
  onSubmit: (input: Prompt) => boolean | Promise<boolean>
  /** A prompt is about to be sent and emptied. */
  onSending?: () => void
  onPermissionReply: (input: PermissionReply) => void | Promise<void>
  onFormReply: (input: FormReply) => void | Promise<void>
  onFormCancel: (input: FormCancel) => void | Promise<void>
  onCycle: () => void
  onInterrupt: () => boolean
  update?: Update
  onCopy?: (target: CopyTarget) => void
  onQueuedPromptAction?: (action: QueuedPromptAction, inboxID: string) => Promise<void>
  onEditorOpen: (input: { value: string }) => Promise<string | undefined>
  /** What the prompt starts with: the draft of the Mini that restarted. */
  draft?: Prompt
  onInputClear: () => void
  onExitRequest?: () => boolean
  onRequestExit?: (fn: (() => boolean) | undefined) => void
  onExit: () => void
  onAgentSelect: (agent: string) => void
  onModelSelect: (model: NonNullable<Launch["model"]>) => void
  onVariantSelect: (variant: string | undefined) => void
  favorites?: Accessor<PreferredModel[]>
  /** The model menu opens. */
  onModelMenu?: () => void
  /** Makes a model a favorite, or no longer one. */
  onFavorite?: (model: PreferredModel) => void
  /** The chat on a screen of Mini's own. Otherwise only the footer is drawn, and `printing` is the reply being written. */
  fullscreen: boolean
  printing?: Accessor<Live | undefined>
  /** Whether an entry that is whole waits to be printed. */
  behind?: () => boolean
  /** The rows drawn above the prompt when not full screen. */
  onTail?: (rows: number) => void
  onRows: (rows: number) => void
  onLayout: (input: { route: FooterPromptRoute; subagentRows: number }) => void
  onStatus: (text: string) => void
  onSettingChange: (change: SettingChange) => void | Promise<void>
  onSubagentSelect?: (sessionID: string | undefined) => void
  onSubagentInterrupt?: (sessionID: string) => void
}

/** What the notice says after `/update`: the programs with a newer version, or that a restart is all that's left. */
function updateText(releases: Release[]) {
  const waiting = releases.filter((release) => !release.installed)
  if (!waiting.length) return releases.length ? "to restart" : undefined
  if (waiting.length > 1) return waiting.map((release) => release.program).join(" and ")
  return `${waiting[0]!.program} ${waiting[0]!.to}`
}

export function FooterLayout(props: FooterLayoutProps) {
  const renderer = useRenderer()
  const term = useTerminalDimensions()
  const width = createMemo(() => term().width)
  const startup = createMemo(() => {
    const value = props.startup?.()
    return value ? entrySplashLayout({ ...value, width: width(), mono: props.mono }) : undefined
  })
  const active = createMemo<FooterView>(() => props.view?.() ?? { type: "prompt" })
  const subagent = createMemo<FooterSubagentState>(() => {
    return (
      props.subagent?.() ?? {
        tabs: [],
        details: {},
        permissions: [],
        forms: [],
      }
    )
  })
  const [route, setRoute] = createSignal<FooterPromptRoute>({ type: "composer" })
  const [subagentMenuRows, setSubagentMenuRows] = createSignal(SUBAGENT_PANEL_ROWS)
  const queuedPrompts = createMemo(() => props.queuedPrompts?.() ?? [])
  const queue = createMemo(() => queuedPrompts().filter((item) => item.delivery === "queue" && !item.waiting))
  const prompt = createMemo(() => active().type === "prompt" && route().type === "composer")
  const selectingSubagent = createMemo(() => active().type === "prompt" && route().type === "subagent-menu")
  const selectingQueued = createMemo(() => active().type === "prompt" && route().type === "queued-menu")
  const inspecting = createMemo(() => active().type === "prompt" && route().type === "subagent")
  // The files a script changed open as one, and so does the activity that still goes on.
  const outputs = createMemo(() => {
    const groups: Array<{ id: string; commits: StreamCommit[] }> = []
    for (const commit of props.outputs?.() ?? []) {
      const last = groups.at(-1)
      if (commit.part && commit.script && last?.id === commit.script) last.commits.push(commit)
      else groups.push({ id: (commit.part && commit.script) || commit.partID!, commits: [commit] })
    }
    const activity = props.activity?.()
    if (activity && opens(activity))
      groups.push({
        id: `activity:${activity.id}`,
        commits: [{ kind: "tool", source: "tool", text: "", phase: "final", partID: "live", activity }],
      })
    return groups
  })
  const viewing = createMemo(() => active().type === "prompt" && route().type === "output")
  const shownOutput = createMemo(() => {
    const current = route()
    if (current.type !== "output") return -1
    return outputs().findIndex((item) => item.id === current.partID)
  })
  // Newest first: tab goes back in time, and wraps round to the newest.
  const cycleOutput = (dir: -1 | 1) => {
    const list = outputs()
    if (list.length === 0) return
    const next = list[(shownOutput() - dir + list.length) % list.length]
    if (next) setRoute({ type: "output", partID: next.id })
  }
  const commanding = createMemo(() => active().type === "prompt" && route().type === "command")
  const agenting = createMemo(() => active().type === "prompt" && route().type === "agent")
  const modeling = createMemo(() => active().type === "prompt" && route().type === "model")
  const varianting = createMemo(() => active().type === "prompt" && route().type === "variant")
  const setting = createMemo(() => active().type === "prompt" && route().type === "settings")
  const updating = createMemo(() => active().type === "prompt" && route().type === "update")
  const finding = createMemo(() => active().type === "prompt" && route().type === "find")
  // Set again for each match, even the same one, so it jumps back after a scroll.
  const [found, setFound] = createSignal<number | undefined>(undefined, { equals: false })
  const panel = createMemo(
    () =>
      active().type === "permission" ||
      active().type === "form" ||
      selectingQueued() ||
      selectingSubagent() ||
      commanding() ||
      agenting() ||
      modeling() ||
      varianting() ||
      setting() ||
      updating(),
  )
  const selected = createMemo(() => {
    const current = route()
    return current.type === "subagent" ? current.sessionID : undefined
  })
  const tabs = createMemo(() => subagent().tabs)
  const activeTabs = createMemo(() => tabs().filter((item) => item.status === "running"))
  const selectedTab = createMemo(() => tabs().find((item) => item.sessionID === selected()))
  const selectedIndex = createMemo(() => {
    const sessionID = selected()
    if (!sessionID) {
      return 0
    }

    return tabs().findIndex((item) => item.sessionID === sessionID) + 1
  })
  const model = createMemo(() => {
    const current = props.currentModel()
    return current ? modelInfo(props.providers(), current) : undefined
  })
  const detail = createMemo(() => {
    const current = route()
    return current.type === "subagent" ? subagent().details[current.sessionID] : undefined
  })
  const shortcuts = Keymap.useShortcuts()
  const shortcut = (id: string) => monoShortcut(shortcuts.get(id) ?? "", props.mono)
  const command = () => shortcut("command.palette.show")
  const subagentShortcut = () => shortcut("session.child.first")
  const queuedShortcut = () => shortcut("session.queued_prompts")
  const subagentInterruptShortcut = () => shortcut("composer.subagent.interrupt")
  const interrupt = () => shortcut("session.interrupt")
  const clearShortcut = () => shortcut("prompt.clear")
  const busy = createMemo(() => props.state().phase === "running")
  const started = createMemo(() => (busy() ? performance.now() : undefined))
  const statusWidth = createMemo(() => Math.max(1, width() - (busy() ? 2 : 0)))
  const armed = createMemo(() => props.state().interrupt > 0)
  const exiting = createMemo(() => props.state().exit > 0)
  const usage = createMemo(() => props.state().usage)
  const contextUsage = createMemo(() => {
    const current = usage()
    return current && current.tokens > 0 ? formatContextUsage(current.tokens, current.percent) : ""
  })
  const cacheHit = createMemo(() =>
    usage()?.cacheHitPercent !== undefined ? `${usage()!.cacheHitPercent}% cache` : "",
  )
  const cost = createMemo(() => (usage()?.cost ? money.format(usage()!.cost!) : ""))
  const takeover = createMemo(() => exiting() || (busy() && armed()) || !!props.state().notice.trim())
  const footerDetails = createMemo(() => props.miniSettings().footer === "show" && !takeover())
  const interruptLabel = createMemo(() => {
    if (!interrupt()) {
      return
    }

    return interrupt() === "escape" ? "esc" : interrupt()
  })
  const runTheme = createMemo(() => props.theme())
  const theme = createMemo(() => runTheme().footer)
  const currentColor = createMemo(() => agentColor(theme(), props.agents(), props.currentAgentID(), props.mono))
  const block = createMemo(() => runTheme().block)
  const footerStatus = createMemo(() => {
    const current = model()?.model ?? props.state().model.trim()
    const variant = props.currentVariant()
    const details = [busy() ? "running" : "idle", `agent ${props.currentAgent()}`]
    if (current) details.push(variant ? `${current} ${variant}` : current)
    if (contextUsage()) details.push(contextUsage())
    if (cacheHit()) details.push(cacheHit())
    if (cost()) details.push(cost())
    if (queuedPrompts().length > 0) details.push(`${queuedPrompts().length} pending`)
    if (activeTabs().length > 0) details.push(`${activeTabs().length} subagent${activeTabs().length === 1 ? "" : "s"}`)
    return details.join(props.mono ? " - " : " · ")
  })
  const permission = createMemo<Extract<FooterView, { type: "permission" }> | undefined>(() => {
    const view = active()
    return view.type === "permission" ? view : undefined
  })
  const form = createMemo<Extract<FooterView, { type: "form" }> | undefined>(() => {
    const view = active()
    return view.type === "form" ? view : undefined
  })
  const formStates = new Map<string, FormState>()
  const settledForms = new Set<string>()
  let formsAbsent = true

  createEffect(() => {
    const view = active()
    if (view.type === "form") {
      formsAbsent = false
      return
    }
    if (view.type === "permission") return
    formsAbsent = true
    formStates.clear()
    settledForms.clear()
  })
  const promptView = createMemo(() => {
    if (active().type !== "prompt") {
      return active().type
    }

    const current = route()
    return current.type === "composer" ? "prompt" : current.type
  })

  const openRoute = (next: FooterPromptRoute) => {
    setRoute(next)
    props.onSubagentSelect?.(undefined)
  }

  const openCommand = () => {
    openRoute({ type: "command" })
  }

  const openModel = () => {
    props.onModelMenu?.()
    openRoute({ type: "model" })
  }

  const openAgent = () => {
    openRoute({ type: "agent" })
  }

  const openVariant = () => {
    openRoute({ type: "variant" })
  }

  const openSettings = () => {
    openRoute({ type: "settings" })
  }

  const openUpdate = () => {
    if (!props.update) return
    void props.update.open()
    openRoute({ type: "update" })
  }

  const showStatus = () => props.onStatus(footerStatus())

  const commands: Record<PromptCommand, () => void> = {
    agents: openAgent,
    copy: () => props.onCopy?.("reply"),
    models: openModel,
    settings: openSettings,
    status: showStatus,
    thinking: openVariant,
    update: openUpdate,
  }

  const openSubagentMenu = () => {
    if (tabs().length === 0) {
      return
    }

    openRoute({ type: "subagent-menu" })
  }

  const openQueuedMenu = () => {
    if (queuedPrompts().length === 0) return
    openRoute({ type: "queued-menu" })
  }

  const closePanel = () => {
    setRoute({ type: "composer" })
  }

  const runQueuedAction = createSingleFlight<string>()
  const queuedPromptAction = async (action: QueuedPromptAction, inboxID: string, failureLabel?: string) => {
    const run = props.onQueuedPromptAction
    if (!run) return false
    const result = await runQueuedAction(inboxID, async () => {
      const error = await run(action, inboxID).then(
        () => undefined,
        (error) => error,
      )
      if (!error) return true
      props.onStatus(
        `failed to ${failureLabel ?? (action === "cancel" ? "delete" : action)} pending prompt: ${errorMessage(error)}`,
      )
      return false
    })
    return result ?? false
  }

  const openTab = (sessionID: string) => {
    setRoute({ type: "subagent", sessionID })
    props.onSubagentSelect?.(sessionID)
  }

  const closeTab = () => {
    openRoute({ type: "composer" })
  }

  const cycleTab = (dir: -1 | 1) => {
    if (tabs().length === 0) {
      return
    }

    const routeState = route()
    const current =
      routeState.type === "subagent" ? tabs().findIndex((item) => item.sessionID === routeState.sessionID) : -1
    const index = current === -1 ? 0 : (current + dir + tabs().length) % tabs().length
    const next = tabs()[index]
    if (!next) {
      return
    }

    openTab(next.sessionID)
  }
  const [promptRows, setPromptRows] = createSignal(1)
  const composer = createPromptState({
    directory: props.directory,
    findFiles: props.findFiles,
    agents: props.agents,
    references: props.references,
    commands: props.commands,
    state: props.state,
    view: promptView,
    prompt,
    width,
    statusRows: () => (menu() ? 0 : statusRows()),
    theme,
    mono: () => props.mono,
    clipboard: props.clipboard,
    history: props.history,
    queuedPrompts: queue,
    onQueuedPromptSteer: (inboxID) => queuedPromptAction("steer", inboxID),
    onSubmit: props.onSubmit,
    onSending: () => {
      // As in OpenCode: the message and its answer would be out of sight in a chat that is scrolled up.
      if (props.miniConfig.session?.submit_scroll !== "keep") toEnd?.()
      props.onSending?.()
    },
    onCycle: props.onCycle,
    onInterrupt: props.onInterrupt,
    onEditorOpen: props.onEditorOpen,
    onInputClear: props.onInputClear,
    onExitRequest: props.onExitRequest,
    onExit: props.onExit,
    onCommand: (name) => commands[name](),
    onRows: setPromptRows,
    onStatus: props.onStatus,
  })
  if (props.draft) composer.replacePrompt(props.draft)
  /** Starts a new session and keeps what was being typed for it. */
  const newSession = () => {
    const draft = composer.current()
    composer.submitText("/new")
    composer.replacePrompt(draft)
  }
  const shell = createMemo(() => prompt() && composer.shell())
  const menu = createMemo(() => prompt() && composer.visible())
  const stateStatus = createMemo(() => props.state().status.trim())
  const notice = createMemo(() => props.state().notice.trim())
  const statusText = createMemo(() => {
    if (exiting() || (busy() && armed())) {
      const key = exiting() ? clearShortcut() : interruptLabel()
      const action = exiting() ? "exit" : "stop"
      if (!key) return exiting() ? "Exit pending" : "Stop pending"
      const phrases = [
        `Press ${key} again to ${exiting() ? "exit" : "interrupt"}`,
        `${key} again to ${exiting() ? "exit" : "interrupt"}`,
        `${key} again: ${action}`,
        `${key} ${action}`,
      ]
      return phrases.find((text) => stringWidth(text) <= statusWidth()) ?? phrases[phrases.length - 1]!
    }

    if (notice()) return notice()
    if (!footerDetails()) return shell() ? "Shell" : ""
    if (busy()) {
      if (stateStatus() === "reconnecting") return "reconnecting"
      return interruptLabel() ? `${interruptLabel()} stop` : "Running"
    }
    return stateStatus() || (shell() ? "Shell" : "")
  })
  const agentStatus = createMemo(() => {
    if (!footerDetails() || !prompt() || shell()) return undefined
    return props.currentAgent()
  })
  const modelStatus = createMemo(() => {
    const current = model()?.model ?? props.state().model.trim()
    if (!footerDetails() || !prompt() || shell() || !current) return
    return {
      model: current,
      provider: model()?.provider,
      variant: props.currentVariant(),
    }
  })
  const statusColor = createMemo(() => {
    if (exiting()) {
      return theme().error
    }

    if (armed()) {
      return theme().warning
    }

    if (busy() || notice().length > 0 || stateStatus().length > 0) {
      return theme().text
    }

    return theme().muted
  })
  const contextHintCandidates = createMemo(() => {
    if (!footerDetails() || !prompt() || shell()) {
      return []
    }

    const items: Array<{ id: "queued" | "subagents"; key: string; label: string; expanded?: string }> = []
    if (queuedPrompts().length > 0 && queuedShortcut()) {
      items.push({ id: "queued", key: queuedShortcut(), label: `${queuedPrompts().length} pending` })
    }
    if (activeTabs().length > 0 && subagentShortcut()) {
      items.push({
        id: "subagents",
        key: subagentShortcut(),
        label: `${activeTabs().length} sub`,
        expanded: `${activeTabs().length} subagent${activeTabs().length === 1 ? "" : "s"}`,
      })
    }
    return items
  })
  const commandHint = createMemo(() => {
    if (!prompt() || takeover() || shell()) return
    if (command()) {
      return { key: command(), label: "menu" }
    }
  })
  const updateHint = createMemo(() => {
    if (!prompt() || takeover() || shell()) return
    const text = updateText(props.update?.notice() ?? [])
    return text ? { text, columns: stringWidth(`/update ${text}`) } : undefined
  })
  const statuslineLayout = createMemo(() => {
    const info = modelStatus()
    return statusline({
      width: width(),
      mono: props.mono,
      status: {
        text: statusText(),
        expanded:
          footerDetails() && busy() && interruptLabel() && stateStatus() !== "reconnecting"
            ? `${interruptLabel()} interrupt`
            : undefined,
      },
      escape: shell() && !takeover() ? { key: "esc", label: "normal" } : undefined,
      work: contextHintCandidates(),
      model: info ? { name: info.model, variant: info.variant } : undefined,
      agent: agentStatus(),
      context:
        footerDetails() && contextUsage()
          ? {
              compact: usage()?.percent === undefined ? contextUsage() : `${usage()!.percent}% ctx`,
              full: cacheHit() ? `${contextUsage()} · ${cacheHit()}` : contextUsage(),
            }
          : undefined,
      cost: footerDetails() ? cost() : undefined,
      provider: info?.provider,
      menu: commandHint(),
      // Two columns keep it apart from the left side.
      right: updateHint() && updateHint()!.columns + 2,
      spinner: busy() ? (props.mono ? "*" : "\u25aa") : undefined,
    })
  })
  const statusSections = createMemo(() => statuslineLayout().groups.filter((group) => group.id !== "spinner"))
  const statusColors = createMemo(() => ({
    text: theme().text,
    muted: theme().muted,
    agent: currentColor(),
    status: statusColor(),
  }))
  // In full screen an entry opens where it is. In the terminal's own rows it opens in place of the prompt.
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set())
  const open = (key: string) => {
    setOpened((list) => (list.has(key) ? new Set([...list].filter((item) => item !== key)) : new Set([...list, key])))
  }
  let toggle: (key: string) => void = open
  let toEnd: (() => void) | undefined
  const activity = createMemo<Activity | undefined>(() => {
    if (busy()) return props.activity?.()
    const waits = props.waits?.() ?? []
    return waits.length > 0 ? { id: "waiting", looks: [], commands: [], waits } : undefined
  })
  const activityOpen = createMemo(() => props.fullscreen && opened().has(activity()?.id ?? ""))
  const mouse = () => props.fullscreen && props.miniConfig.mouse
  const expandKey = () => shortcut("tool.output") || undefined
  props.onExpandKey?.(expandKey)
  // The entry the key opened last, which it closes again.
  let keyOpened: string | undefined
  const openLast = () => {
    if (!props.fullscreen) {
      const last = outputs().at(-1)
      if (last) openRoute({ type: "output", partID: last.id })
      return
    }
    const current = activity()
    const keys = props.transcript.items().map(openKey)
    if (current && opens(current)) keys.push(current.id)
    const last = keyOpened && opened().has(keyOpened) && keys.includes(keyOpened) ? keyOpened : keys.findLast(Boolean)
    if (!last) return
    toggle(last)
    keyOpened = last
  }
  // One clock for the rows and their times, so they are counted as they are drawn.
  const [now, setNow] = createSignal(Date.now())
  const going = createMemo(() => !!activity() || (busy() && (props.live?.() ?? []).length > 0))
  createEffect(() => {
    if (!going()) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const live = createMemo<LiveRows>((before) => {
    now()
    const rows = liveRows({
      activity: activity(),
      steps: busy() ? (props.live?.() ?? []) : [],
      // Reading `term` runs this again on resize.
      width: term().width - (props.mono ? 4 : 0),
      height: renderer.terminalHeight,
      now: Date.now(),
      gap: busy() ? (props.liveGap?.() ?? 1) : 1,
      open: activityOpen(),
      expand: mouse() ? undefined : expandKey(),
    })
    // A call that ended keeps its row until its result is printed. Without it the row is gone for a frame.
    return before && props.behind?.() && rows.height < before.height ? before : rows
  })
  const workSpinner = () => (
    <Spinner
      animation={props.mono ? SEED_MONO : WORK_SPINNERS[props.miniSettings().work_spinner]}
      color={currentColor()}
      animations={props.miniConfig.animations}
      glow={!props.mono}
      still={props.mono ? "*" : undefined}
      age={performance.now() - (started() ?? performance.now())}
    />
  )
  const statusTextWidth = createMemo(() =>
    Math.max(1, statusWidth() - (statuslineLayout().right ? updateHint()!.columns + 2 : 0)),
  )
  const statusRows = createMemo(() => {
    const text = statusSections()
      .map((group) => group.parts.map((part) => part.text).join(""))
      .join(props.mono ? " - " : " \u00b7 ")
    if (stringWidth(text) <= statusWidth() && !text.includes("\n")) return 1
    // Measure outside the clipped footer so wrapped required controls can grow it.
    const buffer = TextBuffer.create(renderer.widthMethod, renderer.nativeScene)
    const view = TextBufferView.create(buffer)
    buffer.setText(text)
    view.setWrapMode("word")
    view.setWrapWidth(statusWidth())
    const rows = Math.max(1, view.getVirtualLineCount())
    view.destroy()
    buffer.destroy()
    return rows
  })
  createEffect(() => {
    props.onRows(promptRows() + (!panel() && !menu() && !inspecting() ? statusRows() : 0) - 1)
  })

  createEffect(() => {
    props.onRequestExit?.(composer.requestExit)
  })

  onCleanup(() => {
    props.onRequestExit?.(undefined)
  })

  // Paints every cell again, for a terminal that lost what it showed. OpenTUI repaints in full only on resuming.
  const clearScreen = () => {
    if (renderer.isDestroyed || renderer.currentControlState === "explicit_suspended") return
    // It refuses, at once, while the terminal is not set up.
    void Promise.resolve()
      .then(() => renderer.suspend())
      .then(() => renderer.resume())
      .catch(() => {})
  }

  // As OpenCode does it: the shell gets the terminal back until `fg`.
  const suspend = async () => {
    if (renderer.isDestroyed || renderer.currentControlState === "explicit_suspended") return
    try {
      await renderer.suspend()
    } catch {
      return
    }
    const resume = () => {
      clearTimeout(timer)
      process.off("SIGCONT", resume)
      if (!renderer.isDestroyed) void renderer.resume().catch(() => {})
    }
    process.once("SIGCONT", resume)
    // Without a shell to come back to, the system ignores the stop, and nothing would tell Mini to go on.
    const timer = setTimeout(resume, 500)
    try {
      process.kill(0, "SIGTSTP")
    } catch {
      resume()
    }
  }

  const copies = () => copyMode(props.miniConfig)
  const openLink = (url: string) =>
    import("../base/open").then((open) => open.openLink(url)).catch(() => props.onNotice("could not open the link"))
  // Before every other key, or escape and ctrl+c would stop the agent or clear the draft.
  const keys = Keymap.use()
  onCleanup(
    keys.intercept("key", ({ event }) => selectionKey(renderer, props.onCopyText, event, copies()), { priority: 101 }),
  )

  Keymap.createLayer(() => ({
    commands: [
      {
        id: "app.clear",
        title: "Clear screen",
        group: "System",
        run: clearScreen,
      },
    ],
  }))

  Keymap.createLayer(() => ({
    mode: "global",
    commands: [{ id: "terminal.suspend", title: "Suspend Mini", group: "System", run: () => void suspend() }],
  }))

  Keymap.createLayer(() => ({
    enabled: active().type === "prompt" && route().type === "composer" && !composer.visible(),
    commands: [
      {
        id: "command.palette.show",
        title: "Open command palette",
        group: "Prompt",
        run: openCommand,
      },
      {
        id: "variant.cycle",
        title: "Cycle model variant",
        group: "Model",
        run: props.onCycle,
      },
      {
        id: "model.list",
        title: "Switch model",
        group: "Agent",
        run: openModel,
      },
      {
        id: "agent.list",
        title: "Switch agent",
        group: "Agent",
        run: openAgent,
      },
      {
        id: "variant.list",
        title: "Switch model variant",
        group: "Agent",
        run: openVariant,
      },
      {
        id: "session.new",
        title: "New session",
        group: "Session",
        run: newSession,
      },
      {
        id: "opencode.status",
        title: "Show status",
        group: "Session",
        run: showStatus,
      },
      {
        id: "messages.copy",
        title: "Copy last reply",
        group: "Session",
        run: () => props.onCopy?.("reply"),
      },
      // Printed into the terminal, the chat is the terminal's to search.
      ...(props.fullscreen
        ? [
            {
              id: "session.find",
              title: "Find in session",
              group: "Session",
              run: () => openRoute({ type: "find" }),
            },
          ]
        : []),
    ],
  }))

  Keymap.createLayer(() => ({
    enabled: active().type === "prompt" && route().type === "composer" && outputs().length > 0,
    commands: [
      {
        id: "tool.output",
        title: "Open in full",
        group: "Session",
        run: openLast,
      },
    ],
  }))

  Keymap.createLayer(() => ({
    enabled: active().type === "prompt" && route().type === "composer" && tabs().length > 0,
    commands: [
      {
        id: "session.child.first",
        title: "View subagents",
        group: "Session",
        run: openSubagentMenu,
      },
    ],
  }))

  Keymap.createLayer(() => ({
    enabled: active().type === "prompt" && route().type === "composer" && queuedPrompts().length > 0,
    commands: [
      {
        id: "session.queued_prompts",
        title: "View pending prompts",
        group: "Prompt",
        run: openQueuedMenu,
      },
    ],
  }))

  Keymap.createLayer(() => ({
    enabled:
      active().type === "prompt" &&
      route().type === "subagent" &&
      selectedTab()?.status === "running" &&
      !!props.onSubagentInterrupt,
    priority: 1,
    commands: [
      {
        id: "composer.subagent.interrupt",
        title: "Interrupt subagent",
        group: "Session",
        run: () => {
          const current = selectedTab()
          if (current?.status !== "running") {
            return
          }

          props.onSubagentInterrupt?.(current.sessionID)
        },
      },
    ],
  }))

  createEffect(() => {
    const current = route()
    if (current.type !== "subagent") {
      return
    }

    if (tabs().some((item) => item.sessionID === current.sessionID)) {
      return
    }

    closeTab()
  })

  createEffect(() => {
    if (route().type === "output" && shownOutput() === -1) closePanel()
  })

  createEffect(() => {
    if (route().type !== "subagent-menu") {
      return
    }

    if (tabs().length > 0) {
      return
    }

    closePanel()
  })

  createEffect(() => {
    if (route().type !== "queued-menu" || queuedPrompts().length > 0) return
    closePanel()
  })

  createEffect(() => {
    if (route().type === "update" && !props.update?.state()) closePanel()
  })

  createEffect(() => {
    if (active().type === "prompt") {
      return
    }

    const current = route()
    if (
      current.type !== "command" &&
      current.type !== "agent" &&
      current.type !== "model" &&
      current.type !== "variant" &&
      current.type !== "settings" &&
      current.type !== "update" &&
      current.type !== "queued-menu" &&
      current.type !== "subagent-menu"
    ) {
      return
    }

    closePanel()
  })

  createEffect(() => {
    props.onLayout({
      route: route(),
      subagentRows: subagentMenuRows(),
    })
  })

  const held = createMemo(() => {
    const commit = props.held?.()
    return commit && { commit, body: entryBody(commit, { mono: props.mono }) }
  })

  // What goes after the last entry: the reply that is held back and the calls that are running.
  const heldReply = () => (
    <Show when={held()}>
      {(reply) => (
        <box width="100%" paddingTop={1}>
          <EntryContent commit={reply().commit} body={reply().body} theme={runTheme()} opts={{ mono: props.mono }} />
        </box>
      )}
    </Show>
  )
  const running = () => (
    <LiveView
      rows={live}
      width={() => term().width}
      now={now}
      theme={runTheme}
      open={activityOpen()}
      onToggle={mouse() && activity() && opens(activity()!) ? () => toggle(activity()!.id) : undefined}
      mono={props.mono}
    />
  )
  const tail = () => (
    <>
      {heldReply()}
      {running()}
    </>
  )
  // Not full screen: the rows of the reply being written that are not printed yet, then the same tail. Each is cut from
  // the top when the terminal is short.
  // The held reply is measured, a frame late. The running calls are counted, so the footer lets go of their rows in the
  // tick they end, and can do it as their results print.
  const [heldRows, setHeldRows] = createSignal(0)
  const tailRows = () => (held() ? heldRows() : 0) + live().height
  const printing = createMemo(() => props.printing?.()?.item)
  const printingRows = createMemo(() =>
    Math.max(
      0,
      // Reading `term` runs this again on resize.
      Math.min(props.printing?.()?.rows ?? 0, (term() && renderer.terminalHeight) - props.rows() - tailRows() - 1),
    ),
  )
  createEffect(() => props.onTail?.(printingRows() + tailRows()))
  const printedTail = () => (
    <>
      <box
        width="100%"
        height={printingRows()}
        flexShrink={0}
        overflow="hidden"
        flexDirection="column"
        justifyContent="flex-end"
      >
        <Show when={printing()} keyed>
          {(item) => (
            <box width="100%" flexShrink={0} flexDirection="column" paddingTop={item.gap}>
              <Entry
                item={item}
                theme={runTheme}
                mono={props.mono}
                agentColor={(agent) => agentColor(theme(), props.agents(), agent ?? props.currentAgentID(), props.mono)}
                expand={expandKey()}
              />
            </box>
          )}
        </Show>
      </box>
      <Show when={held()}>
        <box
          width="100%"
          maxHeight={HELD_ROWS}
          flexShrink={0}
          overflow="hidden"
          flexDirection="column"
          justifyContent="flex-end"
          onSizeChange={function () {
            setHeldRows(this.height)
          }}
        >
          <box width="100%" flexShrink={0} flexDirection="column">
            {heldReply()}
          </box>
        </box>
      </Show>
      <Show when={live().height > 0}>
        <box width="100%" height={live().height} flexShrink={0} overflow="hidden" flexDirection="column">
          {running()}
        </box>
      </Show>
    </>
  )

  return (
    // Rows the footer keeps but nothing fills stay above the rest, so the prompt does not move.
    <box
      width="100%"
      height="100%"
      flexDirection="column"
      justifyContent={props.fullscreen ? "flex-start" : "flex-end"}
      onMouseDown={(event: MouseEvent) => {
        if (event.button === MouseButton.RIGHT && copies() === "manual") copySelection(renderer, props.onCopyText)
      }}
      onMouseUp={(event: MouseEvent) => {
        if (event.button !== MouseButton.LEFT) return
        const link = clickedLink(renderer, event)
        if (link) return void openLink(link)
        if (event.isDragging) releaseSelection(renderer, props.onCopyText, copies())
      }}
    >
      <Show when={props.fullscreen} fallback={printedTail()}>
        <TranscriptView
          transcript={props.transcript}
          theme={runTheme}
          mono={props.mono}
          agentColor={(agent) => agentColor(theme(), props.agents(), agent ?? props.currentAgentID(), props.mono)}
          footer={props.rows}
          busy={busy}
          keys={() => active().type === "prompt" && !menu() && !panel() && !composer.visible()}
          reveal={found}
          opened={opened}
          onOpen={open}
          bindToggle={(fn) => (toggle = fn)}
          bindEnd={(fn) => (toEnd = fn)}
          mouse={mouse()}
          expand={expandKey()}
          tail={tail}
        />
      </Show>
      <box
        id="mini-footer"
        width="100%"
        height={props.rows()}
        flexShrink={0}
        border={false}
        backgroundColor="transparent"
        flexDirection="column"
        gap={0}
        padding={0}
      >
        <Show when={startup()}>
          {(layout) => (
            <box id="mini-startup" height={1} flexShrink={0} flexDirection="row">
              <Show when={layout().label.startsWith("\u25aa")}>
                <Spinner
                  animation={SEED_LAUNCH}
                  color={runTheme().splash.right}
                  animations={props.miniConfig.animations}
                />
              </Show>
              <text fg={runTheme().splash.right} wrapMode="none">
                {layout().label.startsWith("\u25aa") ? layout().label.slice(1) : layout().label}
                <span style={{ fg: runTheme().splash.left }}>{layout().metadata}</span>
              </text>
            </box>
          )}
        </Show>
        <Show when={panel() || inspecting()}>
          <box width="100%" height={1} flexShrink={0} backgroundColor="transparent" />
        </Show>

        <Show
          when={inspecting() || viewing()}
          fallback={
            <box width="100%" flexDirection="column" gap={0}>
              <For each={[promptView()]}>
                {() => (
                  <box
                    width="100%"
                    flexShrink={0}
                    border={panel() || prompt() || finding() ? false : ["left"]}
                    borderColor={panel() || prompt() || finding() ? undefined : theme().border}
                    customBorderChars={
                      panel() || prompt() || finding()
                        ? undefined
                        : {
                            ...EMPTY_BORDER,
                            vertical: props.mono ? "|" : "█",
                          }
                    }
                  >
                    <box
                      width="100%"
                      flexGrow={1}
                      paddingLeft={0}
                      paddingRight={0}
                      paddingTop={0}
                      flexDirection="column"
                      backgroundColor={panel() || prompt() || finding() ? "transparent" : theme().surface}
                      gap={0}
                    >
                      <box width="100%" flexGrow={1} flexShrink={1} flexDirection="column">
                        <Switch>
                          <Match when={finding()}>
                            <FindBar
                              theme={theme}
                              items={props.transcript.items}
                              onReveal={setFound}
                              onClose={closePanel}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={active().type === "prompt" && route().type === "composer"}>
                            <PromptBody
                              theme={theme}
                              background={() => runTheme().background}
                              rail={() => (shell() ? theme().formfieldFocusedText : currentColor())}
                              mono={props.mono}
                              placeholder={composer.placeholder}
                              onSubmit={composer.onSubmit}
                              onKeyDown={composer.onKeyDown}
                              onPaste={composer.onPaste}
                              layout={composer.layout}
                              onContentChange={composer.onContentChange}
                              onCursorChange={composer.onCursorChange}
                              onSizeChange={composer.onSizeChange}
                              bind={composer.bind}
                            />
                          </Match>
                          <Match when={selectingSubagent()}>
                            <SubagentMenu
                              theme={theme}
                              tabs={tabs}
                              current={selected}
                              onClose={closePanel}
                              onSelect={openTab}
                              onRows={setSubagentMenuRows}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={selectingQueued()}>
                            <QueueMenu
                              theme={theme}
                              prompts={queuedPrompts}
                              onClose={closePanel}
                              onSelect={async (item) => {
                                if (item.waiting) return closePanel()
                                if (
                                  await queuedPromptAction(
                                    item.delivery === "queue" ? "steer" : "queue",
                                    item.messageID,
                                  )
                                )
                                  closePanel()
                              }}
                              onUndo={async (item) => {
                                const current = composer.current()
                                if (current.text && (current.mode === "shell" || item.prompt.mode === "shell")) {
                                  props.onStatus(
                                    current.mode === "shell"
                                      ? "leave shell mode before undoing a queued prompt"
                                      : "clear the prompt before undoing a shell command",
                                  )
                                  return
                                }
                                if (!(await queuedPromptAction("cancel", item.messageID, "undo"))) return
                                closePanel()
                                composer.replacePrompt(
                                  promptAppend(composer.current(), item.prompt, renderer.widthMethod),
                                )
                              }}
                              onDelete={(item) => {
                                void queuedPromptAction("cancel", item.messageID)
                              }}
                              onRows={setSubagentMenuRows}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={commanding()}>
                            <CommandMenu
                              theme={theme}
                              commands={props.commands}
                              subagents={tabs}
                              queued={queuedPrompts}
                              variants={props.variants}
                              onClose={closePanel}
                              onAgent={openAgent}
                              onModel={openModel}
                              onEditor={() => {
                                closePanel()
                                void composer.openEditor()
                              }}
                              onSubagent={openSubagentMenu}
                              onQueued={openQueuedMenu}
                              onVariant={openVariant}
                              onSettings={openSettings}
                              onUpdate={openUpdate}
                              onCopy={(target) => {
                                props.onCopy?.(target)
                                closePanel()
                              }}
                              onStatus={() => {
                                showStatus()
                                closePanel()
                              }}
                              onCommand={(name) => {
                                composer.submitText(`/${name}`)
                                closePanel()
                              }}
                              onNew={() => {
                                newSession()
                                closePanel()
                              }}
                              onClear={() => {
                                closePanel()
                                clearScreen()
                              }}
                              onExit={props.onExit}
                              clearShortcut={shortcut("app.clear")}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={agenting()}>
                            <AgentMenu
                              theme={theme}
                              agents={props.agents}
                              current={props.currentAgentID}
                              onClose={closePanel}
                              onSelect={(agent) => {
                                props.onAgentSelect(agent)
                                closePanel()
                              }}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={modeling()}>
                            <ModelMenu
                              theme={theme}
                              providers={props.providers}
                              current={props.currentModel}
                              favorites={props.favorites}
                              onFavorite={props.onFavorite}
                              onClose={closePanel}
                              onSelect={(model) => {
                                props.onModelSelect(model)
                                closePanel()
                              }}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={varianting()}>
                            <VariantMenu
                              theme={theme}
                              variants={props.variants}
                              current={props.currentVariant}
                              onClose={closePanel}
                              onSelect={(variant) => {
                                props.onVariantSelect(variant)
                                closePanel()
                              }}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={setting()}>
                            <SettingsMenu
                              theme={theme}
                              settings={props.miniSettings}
                              fullscreen={props.fullscreen}
                              onClose={closePanel}
                              onChange={props.onSettingChange}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={updating()}>
                            <UpdateBox
                              theme={theme}
                              update={props.update!}
                              onClose={closePanel}
                              busy={() => busy() || tabs().some((tab) => tab.status === "running")}
                              draft={composer.current}
                              onRows={setSubagentMenuRows}
                              mono={props.mono}
                              animations={props.miniConfig.animations}
                            />
                          </Match>
                          <Match when={active().type === "permission"}>
                            <PermissionBody
                              request={permission()!.request}
                              directory={props.directory}
                              theme={theme()}
                              block={block()}
                              onReply={props.onPermissionReply}
                              mono={props.mono}
                            />
                          </Match>
                          <Match when={active().type === "form"}>
                            <For each={form() ? [form()!] : []}>
                              {(value) => (
                                <FormBody
                                  request={value.request}
                                  theme={theme()}
                                  state={formStates.get(value.request.id) ?? createFormState(value.request)}
                                  onState={(state) => {
                                    if (!formsAbsent && !settledForms.has(state.formID))
                                      formStates.set(state.formID, state)
                                  }}
                                  onReply={async (input) => {
                                    await props.onFormReply(input)
                                    settledForms.add(input.formID)
                                    formStates.delete(input.formID)
                                  }}
                                  onCancel={async (input) => {
                                    await props.onFormCancel(input)
                                    settledForms.add(input.formID)
                                    formStates.delete(input.formID)
                                  }}
                                  mono={props.mono}
                                />
                              )}
                            </For>
                          </Match>
                        </Switch>
                      </box>
                    </box>
                  </box>
                )}
              </For>

              <Show when={!panel() && menu()}>
                <Menu
                  theme={theme}
                  items={composer.options}
                  selected={composer.selected}
                  offset={composer.offset}
                  rows={composer.rows}
                  limit={MENU_ROWS}
                  border={false}
                  paddingLeft={2}
                  paddingRight={2}
                  mono={props.mono}
                />
              </Show>

              <Show when={!panel() && !menu()}>
                <box
                  id="mini-statusline"
                  width="100%"
                  flexDirection="row"
                  gap={1}
                  flexShrink={0}
                  backgroundColor="transparent"
                >
                  <Show when={busy()}>
                    <box id="mini-work-spinner" width={1} flexShrink={0}>
                      {workSpinner()}
                    </box>
                  </Show>
                  <Show when={statusSections().length > 0}>
                    <text
                      fg={statusColor()}
                      wrapMode="word"
                      width={statusTextWidth()}
                      flexShrink={0}
                      height={statusRows()}
                    >
                      <For each={statusSections()}>
                        {(section, index) => (
                          <>
                            <Show when={index() > 0}>
                              <span style={{ fg: theme().muted }}>{props.mono ? " - " : " · "}</span>
                            </Show>
                            <For each={section.parts}>
                              {(part) => <span style={{ fg: statusColors()[part.tone] }}>{part.text}</span>}
                            </For>
                          </>
                        )}
                      </For>
                    </text>
                  </Show>
                  {/* From the home screen of OpenCode, `packages/tui/src/routes/home.tsx`. */}
                  <Show when={statuslineLayout().right && updateHint()}>
                    {(hint) => (
                      <text fg={theme().muted} wrapMode="none" flexShrink={0} marginLeft="auto" onMouseUp={openUpdate}>
                        <span style={{ fg: theme().link }}>/update</span> {hint().text}
                      </text>
                    )}
                  </Show>
                </box>
              </Show>
            </box>
          }
        >
          <box
            width="100%"
            flexGrow={1}
            flexShrink={1}
            border={["left"]}
            borderColor={theme().border}
            customBorderChars={{
              ...EMPTY_BORDER,
              vertical: props.mono ? "|" : "┃",
            }}
          >
            <Show when={viewing()}>
              <OutputView
                active={viewing}
                theme={runTheme}
                commits={() => outputs()[shownOutput()]?.commits ?? []}
                index={() => outputs().length - shownOutput()}
                total={() => outputs().length}
                onCycle={cycleOutput}
                onClose={closePanel}
                mono={props.mono}
              />
            </Show>
            <Show when={inspecting()}>
              <SubagentView
                active={inspecting}
                theme={runTheme}
                tab={selectedTab}
                index={selectedIndex}
                agentColor={(agent) => agentColor(theme(), props.agents(), agent, props.mono)}
                total={() => tabs().length}
                detail={detail}
                onCycle={cycleTab}
                onClose={closeTab}
                interrupt={() => subagentInterruptShortcut() || undefined}
                shellOutput={() => props.miniSettings().shell_output === "show"}
                mono={props.mono}
                markdown={props.miniConfig.session?.markdown}
              />
            </Show>
          </box>
        </Show>
      </box>
    </box>
  )
}
