/** @jsxImportSource @opentui/solid */
// The menus that open over the prompt: commands, agents, models, variants, settings, subagents and queued prompts.
import { TextAttributes, type InputRenderable, type KeyEvent } from "@opentui/core"
import { useKeyboard, useRenderer, type JSX } from "@opentui/solid"
import { useTerminalDimensions } from "../base/dimensions"
import fuzzysort from "fuzzysort"
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js"
import { Keymap } from "../context/keymap"
import { COMPACT_WIDTH, Menu, createMenuState, menuText, type MenuItem } from "./menu"
import { preferenceKey, type PreferredModel } from "../base/preference"
import { stringWidth } from "../base/width"
import { monoShortcut } from "../chat/mono"
import type { CopyTarget } from "../chat/copy"
import type { FooterTheme } from "../chat/theme"
import type {
  QueuedPrompt,
  FooterSubagentTab,
  SettingChange,
  Settings,
  Agent,
  Command,
  Launch,
  Provider,
} from "../chat/types"
import { matchVerbosity, verbosityChange, verbosityLabel } from "../chat/verbosity"

type PanelEntry = MenuItem & {
  category: string
  keywords?: string
}

type CommandEntry =
  | (PanelEntry & { action: "agent" })
  | (PanelEntry & { action: "model" })
  | (PanelEntry & { action: "editor" })
  | (PanelEntry & { action: "queued" })
  | (PanelEntry & { action: "subagent" })
  | (PanelEntry & { action: "status" })
  | (PanelEntry & { action: "variant.list" })
  | (PanelEntry & { action: "settings" })
  | (PanelEntry & { action: "update" })
  | (PanelEntry & { action: "copy"; target: CopyTarget })
  | (PanelEntry & { action: "slash"; name: string })
  | (PanelEntry & { action: "clear" })
  | (PanelEntry & { action: "exit" })

/** The model menu's first group. */
const FAVORITES = "Favorites"

type ModelEntry = PanelEntry & {
  providerID: string
  modelID: string
  providerName: string
  current: boolean
  favorite: boolean
}

type AgentEntry = PanelEntry & {
  id: string
  current: boolean
}

type VariantEntry = PanelEntry & {
  variant: string | undefined
  current: boolean
}

type QueuedPromptEntry = PanelEntry & {
  prompt: QueuedPrompt
}

type SubagentEntry = PanelEntry & {
  sessionID: string
  current: boolean
}

type SettingEntry = PanelEntry & {
  key: SettingChange["key"]
}

const PANEL_PAD = 2
const panelPad = (mono?: boolean) => (mono ? 1 : PANEL_PAD)
const PANEL_LIST_ROWS = 10
const PANEL_FRAME_ROWS = 6
const SUBAGENT_LIST_ROWS = 12
export const SUBAGENT_PANEL_ROWS = SUBAGENT_LIST_ROWS + PANEL_FRAME_ROWS
export function panelLayout(height: number, limit = PANEL_LIST_ROWS) {
  const available = Math.max(3, height - 1)
  const compact = available < limit + PANEL_FRAME_ROWS
  const frame = compact ? 2 : PANEL_FRAME_ROWS
  return { compact, frame, limit: Math.max(1, Math.min(limit, available - frame)) }
}
const HALF_BLOCK_BORDER = {
  topLeft: "",
  bottomLeft: "",
  vertical: "",
  topRight: "",
  bottomRight: "",
  horizontal: "▀",
  bottomT: "",
  topT: "",
  cross: "",
  leftT: "",
  rightT: "",
}

function countLabel(count: number, total: number, query: string) {
  if (!query.trim()) {
    return `${total}`
  }

  return `${count}/${total}`
}

function subagentStatusLabel(status: FooterSubagentTab["status"]) {
  if (status === "completed") {
    return "done"
  }

  if (status === "cancelled") {
    return "cancelled"
  }

  if (status === "error") {
    return "error"
  }

  return "running"
}

function match<T extends PanelEntry>(query: string, entries: T[]) {
  const text = query.trim()
  if (!text) {
    return entries
  }

  return fuzzysort
    .go(text, entries, { keys: ["display", "category", "description", "keywords"] })
    .map((item) => item.obj)
}

function createSearch<T extends PanelEntry>(input: {
  entries: Accessor<T[]>
  limit: number
  onClose: () => void
  onSelect: (item: T) => void
  isCurrent?: (item: T) => boolean
  /** What a search lists before the rest. */
  isFirst?: (item: T) => boolean
  closeOnFirstUp?: boolean
  onKey?: (event: KeyEvent, item: T | undefined) => boolean
  onRows?: (rows: number) => void
}) {
  const renderer = useRenderer()
  const term = useTerminalDimensions()
  const layout = createMemo(() => {
    term()
    // The panel mounts before the footer expands, so its initial render height is stale.
    return panelLayout(renderer.terminalHeight, input.limit)
  })
  let field: InputRenderable | undefined
  const [query, setQuery] = createSignal("")
  const items = createMemo<T[]>(() => {
    const found = match(query(), input.entries())
    const first = input.isFirst
    return first ? found.toSorted((a, b) => Number(first(b)) - Number(first(a))) : found
  })
  const menu = createMenuState({ count: () => items().length, limit: () => layout().limit })
  const selected = () => items()[menu.selected()]

  createEffect(() => {
    query()
    menu.reset()
  })

  // Entries that change without moving it leave the selection where it is.
  const current = createMemo(() => (input.isCurrent ? items().findIndex(input.isCurrent) : -1))
  createEffect(() => {
    if (query().trim()) {
      return
    }

    const index = current()
    if (index !== -1) {
      untrack(() => menu.reveal(index))
    }
  })

  createEffect(() => {
    input.onRows?.(menu.rows() + layout().frame)
  })

  useKeyboard((event) => {
    if (event.defaultPrevented) {
      return
    }

    if (input.onKey?.(event, selected())) {
      return
    }

    const name = event.name.toLowerCase()
    if (input.closeOnFirstUp && name === "up" && menu.selected() === 0) {
      event.preventDefault()
      input.onClose()
      return
    }

    const ctrl = event.ctrl && !event.meta && !event.shift && !event.super
    if (name === "escape" || (ctrl && name === "c")) {
      event.preventDefault()
      input.onClose()
      return
    }

    if (name === "up" || (ctrl && name === "p")) {
      event.preventDefault()
      menu.move(-1)
      return
    }

    if (name === "down" || (ctrl && name === "n")) {
      event.preventDefault()
      menu.move(1)
      return
    }

    if (name === "pageup") {
      event.preventDefault()
      menu.reveal(menu.selected() - Math.max(1, menu.limit() - 1))
      return
    }

    if (name === "pagedown") {
      event.preventDefault()
      menu.reveal(menu.selected() + Math.max(1, menu.limit() - 1))
      return
    }

    if (name === "home") {
      event.preventDefault()
      menu.reveal(0)
      return
    }

    if (name === "end") {
      event.preventDefault()
      menu.reveal(Number.POSITIVE_INFINITY)
      return
    }

    if (name === "return") {
      event.preventDefault()
      const item = selected()
      if (item) {
        input.onSelect(item)
      }
      return
    }

    if (ctrl && name === "u") {
      event.preventDefault()
      setQuery("")
      field?.setText("")
    }
  })

  return {
    query,
    setQuery,
    items,
    menu,
    layout,
    inputRef(input: InputRenderable) {
      field = input
    },
  }
}

function PanelShell(props: {
  title: string
  countVisible?: boolean
  query: string
  count: number
  total: number
  placeholder: string
  theme: Accessor<FooterTheme>
  inputRef: (input: InputRenderable) => void
  onQuery: (query: string) => void
  children: JSX.Element
  hint?: string
  mono?: boolean
  background?: boolean
  layout: ReturnType<typeof panelLayout>
}) {
  const term = useTerminalDimensions()
  const pad = () => (term().width < COMPACT_WIDTH ? 1 : panelPad(props.mono))
  const header = createMemo(() => {
    const width = Math.max(0, term().width - pad() * 2 - 4)
    const title = menuText(props.title, width, props.mono)
    const count = countLabel(props.count, props.total, props.query)
    const showCount = props.countVisible !== false && stringWidth(props.title) + stringWidth(count) + 1 <= width
    const hint =
      props.hint &&
      stringWidth(props.title) + (showCount ? stringWidth(count) + 1 : 0) + stringWidth(props.hint) + 3 <= width
    return { title, count: showCount ? count : undefined, hint: hint ? props.hint : undefined }
  })
  const background = () => (props.background === false ? "transparent" : props.theme().shade)
  const content = (
    <>
      <box height={props.layout.compact ? 0 : 1} flexShrink={0} backgroundColor={background()} />
      <box
        width="100%"
        height={1}
        paddingLeft={pad()}
        paddingRight={pad()}
        flexDirection="row"
        gap={0}
        flexShrink={0}
        backgroundColor={background()}
      >
        <text fg={props.theme().text} attributes={TextAttributes.BOLD} wrapMode="none" flexShrink={0}>
          {header().title}
        </text>
        {header().count ? (
          <text fg={props.theme().muted} wrapMode="none" flexShrink={0}>
            {" " + header().count}
          </text>
        ) : null}
        <box minWidth={1} flexGrow={1} flexShrink={1} backgroundColor="transparent" />
        <text fg={props.theme().muted} wrapMode="none" flexShrink={0}>
          {header().hint ? `${header().hint} ${props.mono ? "-" : "·"} ` : ""}esc
        </text>
      </box>
      <box height={props.layout.compact ? 0 : 1} flexShrink={0} backgroundColor={background()} />
      <box
        width="100%"
        height={1}
        paddingLeft={pad()}
        paddingRight={pad()}
        flexShrink={0}
        backgroundColor={background()}
      >
        <input
          width="100%"
          focusedBackgroundColor={props.background === false ? "transparent" : props.theme().formfieldFocusedBg}
          focusedTextColor={
            props.background === false ? props.theme().formfieldText : props.theme().formfieldFocusedText
          }
          placeholder={props.placeholder}
          placeholderColor={props.theme().muted}
          cursorColor={props.theme().cursor}
          onInput={props.onQuery}
          ref={(input) => {
            props.inputRef(input)
            input.traits = { status: "FILTER" }
            queueMicrotask(() => {
              if (!input.isDestroyed) {
                input.focus()
              }
            })
          }}
        />
      </box>
      <box height={props.layout.compact ? 0 : 1} flexShrink={0} backgroundColor={background()} />
      <box width="100%" flexDirection="column" flexShrink={0} backgroundColor={background()}>
        {props.children}
      </box>
    </>
  )
  return (
    <box width="100%" flexDirection="column" border={false} backgroundColor="transparent" flexShrink={0}>
      <box width="100%" flexDirection="column" border={false} backgroundColor="transparent" flexShrink={0}>
        {content}
      </box>
      <box
        width="100%"
        height={props.layout.compact ? 0 : 1}
        border={false}
        backgroundColor="transparent"
        flexShrink={0}
      >
        {props.layout.compact || props.mono || props.background === false ? null : (
          <box
            width="100%"
            height={1}
            border={["bottom"]}
            borderColor={background()}
            backgroundColor="transparent"
            customBorderChars={HALF_BLOCK_BORDER}
          />
        )}
      </box>
    </box>
  )
}

export function CommandMenu(props: {
  theme: Accessor<FooterTheme>
  commands: Accessor<Command[] | undefined>
  subagents: Accessor<FooterSubagentTab[]>
  queued: Accessor<QueuedPrompt[]>
  variants: Accessor<string[]>
  onClose: () => void
  onAgent: () => void
  onModel: () => void
  onEditor: () => void
  onSubagent: () => void
  onQueued: () => void
  onVariant: () => void
  onStatus: () => void
  onSettings: () => void
  onUpdate: () => void
  onCopy: (target: CopyTarget) => void
  onCommand: (name: string) => void
  onNew: () => void
  onClear?: () => void
  onExit: () => void
  clearShortcut?: string
  mono?: boolean
}) {
  const activeSubagentCount = createMemo(() => props.subagents().filter((item) => item.status === "running").length)
  const entries = createMemo<CommandEntry[]>(() => {
    const session: CommandEntry[] = [
      {
        action: "editor",
        category: "Session",
        display: "Open editor",
        footer: "/editor",
        keywords: "editor compose draft external editor",
      },
      {
        action: "status",
        category: "Session",
        display: "Show status",
        footer: "/status",
        keywords: "/status activity model context usage footer",
      },
      ...(props.subagents().length > 0
        ? [
            {
              action: "subagent" as const,
              category: "Session",
              display: "View subagents",
              footer:
                activeSubagentCount() > 0 ? `${activeSubagentCount()} active` : `${props.subagents().length} recent`,
              keywords: props
                .subagents()
                .map((item) => `${item.label} ${item.description} ${item.title ?? ""}`)
                .join(" "),
            },
          ]
        : []),
      {
        action: "slash",
        category: "Session",
        name: "compact",
        display: "Compact session",
        footer: "/compact",
        keywords: "compact session context",
      },
      {
        action: "slash",
        category: "Session",
        name: "new",
        display: "New session",
        footer: "/new",
        keywords: "new session clear",
      },
    ]
    const agent: CommandEntry[] = [
      {
        action: "agent",
        category: "Agent",
        display: "Switch agent",
        footer: "/agents",
        keywords: "/agents agent",
      },
      {
        action: "model",
        category: "Agent",
        display: "Switch model",
        footer: "/models",
        keywords: "/models model",
      },
      ...(props.queued().length > 0
        ? [
            {
              action: "queued" as const,
              category: "Agent",
              display: "View pending prompts",
              footer: `${props.queued().length} pending`,
              keywords: props
                .queued()
                .map((item) => item.prompt.text)
                .join(" "),
            },
          ]
        : []),
      ...(props.variants().length > 0
        ? [
            {
              action: "variant.list" as const,
              category: "Agent",
              display: "Switch model variant",
              footer: "/thinking",
              keywords: `/thinking variant variants ${props.variants().join(" ")}`,
            },
          ]
        : []),
    ]
    return [
      ...session,
      ...agent,
      {
        action: "copy",
        target: "reply",
        category: "Copy",
        display: "Copy last reply",
        footer: "/copy",
        keywords: "/copy clipboard answer response",
      },
      {
        action: "copy",
        target: "code",
        category: "Copy",
        display: "Copy last code block",
        keywords: "clipboard snippet",
      },
      {
        action: "copy",
        target: "message",
        category: "Copy",
        display: "Copy your last message",
        keywords: "clipboard prompt",
      },
      {
        action: "clear",
        category: "System",
        display: "Clear screen",
        footer: props.clearShortcut,
        keywords: "clear screen cls redraw",
      },
      {
        action: "settings",
        category: "System",
        display: "Settings",
        footer: "/settings",
        keywords: "/settings settings preferences configuration",
      },
      {
        action: "update",
        category: "System",
        display: "Update OpenCode",
        footer: "/update",
        keywords: "/update upgrade version",
      },
      { action: "exit", category: "System", display: "Exit", footer: "/exit", keywords: "/exit exit" },
    ]
  })
  const pick = (item: CommandEntry) => {
    if (item.action === "agent") {
      props.onAgent()
      return
    }

    if (item.action === "model") {
      props.onModel()
      return
    }

    if (item.action === "editor") {
      props.onEditor()
      return
    }

    if (item.action === "subagent") {
      props.onSubagent()
      return
    }

    if (item.action === "queued") {
      props.onQueued()
      return
    }

    if (item.action === "variant.list") {
      props.onVariant()
      return
    }

    if (item.action === "status") {
      props.onStatus()
      return
    }

    if (item.action === "settings") {
      props.onSettings()
      return
    }

    if (item.action === "update") {
      props.onUpdate()
      return
    }

    if (item.action === "copy") {
      props.onCopy(item.target)
      return
    }

    if (item.action === "clear") {
      props.onClear?.()
      return
    }

    if (item.action === "exit") {
      props.onExit()
      return
    }

    if (item.name === "new") {
      props.onNew()
      return
    }

    props.onCommand(item.name)
  }
  const controller = createSearch({
    entries,
    limit: PANEL_LIST_ROWS,
    onClose: props.onClose,
    onSelect: pick,
  })

  return (
    <PanelShell
      title="Commands"
      layout={controller.layout()}
      countVisible={false}
      query={controller.query()}
      count={controller.items().length}
      total={entries().length}
      placeholder="Search"
      theme={props.theme}
      inputRef={controller.inputRef}
      onQuery={controller.setQuery}
      mono={props.mono}
    >
      <Menu
        theme={props.theme}
        items={controller.items}
        selected={controller.menu.selected}
        offset={controller.menu.offset}
        rows={controller.menu.limit}
        limit={controller.menu.limit()}
        compact={controller.layout().compact}
        empty="No results found"
        border={false}
        paddingLeft={panelPad(props.mono)}
        paddingRight={panelPad(props.mono)}
        grouped={!controller.query().trim()}
        background
        headerColor={props.theme().muted}
        mono={props.mono}
      />
    </PanelShell>
  )
}

export function AgentMenu(props: {
  theme: Accessor<FooterTheme>
  agents: Accessor<Agent[]>
  current: Accessor<string | undefined>
  onClose: () => void
  onSelect: (agent: string) => void
  mono?: boolean
}) {
  const entries = createMemo<AgentEntry[]>(() =>
    props
      .agents()
      .filter((agent) => agent.mode !== "subagent" && !agent.hidden)
      .map((agent) => ({
        category: "",
        display: agent.id,
        description: agent.description,
        footer: props.current() === agent.id ? "current" : undefined,
        footerTone: "selection" as const,
        keywords: `${agent.id} ${agent.name} ${agent.description ?? ""}`,
        id: agent.id,
        current: props.current() === agent.id,
      })),
  )
  const controller = createSearch({
    entries,
    limit: PANEL_LIST_ROWS,
    onClose: props.onClose,
    onSelect: (item) => props.onSelect(item.id),
    isCurrent: (item) => item.current,
  })

  return (
    <PanelShell
      title="Select agent"
      layout={controller.layout()}
      query={controller.query()}
      count={controller.items().length}
      total={entries().length}
      placeholder="Search"
      theme={props.theme}
      inputRef={controller.inputRef}
      onQuery={controller.setQuery}
      mono={props.mono}
    >
      <Menu
        theme={props.theme}
        items={controller.items}
        selected={controller.menu.selected}
        offset={controller.menu.offset}
        rows={controller.menu.limit}
        limit={controller.menu.limit()}
        compact={controller.layout().compact}
        empty="No agents found"
        border={false}
        paddingLeft={panelPad(props.mono)}
        paddingRight={panelPad(props.mono)}
        grouped={false}
        background
        mono={props.mono}
      />
    </PanelShell>
  )
}

export function SettingsMenu(props: {
  theme: Accessor<FooterTheme>
  settings: Accessor<Settings>
  /** Whether this run is full screen. The setting is read at the start, so a change waits for the next one. */
  fullscreen?: boolean
  onClose: () => void
  onChange: (change: SettingChange) => void | Promise<void>
  mono?: boolean
}) {
  const [saving, setSaving] = createSignal<SettingEntry["key"]>()
  const fullscreen = () =>
    (props.settings().fullscreen ? "on" : "off") +
    (props.settings().fullscreen === (props.fullscreen ?? false) ? "" : props.mono ? " - next start" : " · next start")
  const entries = createMemo<SettingEntry[]>(() => [
    {
      category: "Transcript",
      display: "Verbosity",
      footer: saving() === "verbosity" ? "saving" : verbosityLabel(matchVerbosity(props.settings())),
      footerTone: saving() === "verbosity" ? "running" : "selection",
      keywords: `verbosity quiet default everything custom noise ${verbosityLabel(matchVerbosity(props.settings()))}`,
      key: "verbosity",
    },
    {
      category: "Transcript",
      display: "Thinking",
      footer: saving() === "thinking" ? "saving" : props.settings().thinking,
      footerTone: saving() === "thinking" ? "running" : "selection",
      keywords: `thinking reasoning ${props.settings().thinking}`,
      key: "thinking",
    },
    {
      category: "Transcript",
      display: "Tools",
      footer: saving() === "tools" ? "saving" : props.settings().tools,
      footerTone: saving() === "tools" ? "running" : "selection",
      keywords: `tools files skills activity work steps intermediate ${props.settings().tools}`,
      key: "tools",
    },
    {
      category: "Transcript",
      display: "Full tool output",
      footer: saving() === "shell_output" ? "saving" : props.settings().shell_output,
      footerTone: saving() === "shell_output" ? "running" : "selection",
      keywords: `shell tool command output ${props.settings().shell_output}`,
      key: "shell_output",
    },
    {
      category: "Transcript",
      display: "Turn summary",
      footer: saving() === "turn_summary" ? "saving" : props.settings().turn_summary,
      footerTone: saving() === "turn_summary" ? "running" : "selection",
      keywords: `turn summary agent model duration ${props.settings().turn_summary}`,
      key: "turn_summary",
    },
    {
      category: "Terminal",
      display: "Footer details",
      footer: saving() === "footer" ? "saving" : props.settings().footer,
      footerTone: saving() === "footer" ? "running" : "selection",
      keywords: `footer status activity model context usage ${props.settings().footer}`,
      key: "footer",
    },
    {
      category: "Terminal",
      display: "Full screen",
      footer: saving() === "fullscreen" ? "saving" : fullscreen(),
      footerTone: saving() === "fullscreen" ? "running" : "selection",
      keywords: `full screen fullscreen alternate scrollback inline history ${fullscreen()}`,
      key: "fullscreen",
    },
  ])
  const change = (item: SettingEntry, direction = 1) => {
    if (saving()) return
    const next: SettingChange | undefined =
      item.key === "verbosity"
        ? verbosityChange(props.settings(), direction < 0 ? -1 : 1)
        : item.key === "fullscreen"
          ? { key: item.key, value: !props.settings()[item.key] }
          : { key: item.key, value: props.settings()[item.key] === "show" ? "hide" : "show" }
    if (!next) return
    setSaving(item.key)
    void Promise.resolve(props.onChange(next))
      .catch(() => {})
      .finally(() => setSaving())
  }
  const controller = createSearch({
    entries,
    limit: PANEL_LIST_ROWS,
    onClose: props.onClose,
    onSelect: change,
    onKey(event, item) {
      const name = event.name.toLowerCase()
      if (name !== "left" && name !== "right") return false
      event.preventDefault()
      if (item) change(item, name === "left" ? -1 : 1)
      return true
    },
  })

  return (
    <PanelShell
      title="Settings"
      layout={controller.layout()}
      countVisible={false}
      query={controller.query()}
      count={controller.items().length}
      total={entries().length}
      placeholder="Search"
      theme={props.theme}
      inputRef={controller.inputRef}
      onQuery={controller.setQuery}
      hint="left/right change"
      mono={props.mono}
    >
      <Menu
        theme={props.theme}
        items={controller.items}
        selected={controller.menu.selected}
        offset={controller.menu.offset}
        rows={controller.menu.limit}
        limit={controller.menu.limit()}
        compact={controller.layout().compact}
        empty="No settings found"
        border={false}
        paddingLeft={panelPad(props.mono)}
        paddingRight={panelPad(props.mono)}
        grouped={!controller.query().trim()}
        background
        headerColor={props.theme().muted}
        mono={props.mono}
      />
    </PanelShell>
  )
}

export function SubagentMenu(props: {
  theme: Accessor<FooterTheme>
  tabs: Accessor<FooterSubagentTab[]>
  current: Accessor<string | undefined>
  onClose: () => void
  onSelect: (sessionID: string) => void
  onRows?: (rows: number) => void
  mono?: boolean
}) {
  const [active, setActive] = createSignal(true)
  const entries = createMemo<SubagentEntry[]>(() =>
    props
      .tabs()
      .filter((item) => (active() ? item.status === "running" : item.status !== "running"))
      .map((item) => {
        const title = item.description || item.title || item.label
        return {
          category: "",
          display: title,
          description: title === item.label ? undefined : item.label,
          footer: subagentStatusLabel(item.status),
          footerTone:
            item.status === "running" || item.status === "error"
              ? item.status
              : item.status === "completed"
                ? ("success" as const)
                : undefined,
          keywords: `${item.label} ${item.description} ${item.title ?? ""} ${item.status}`,
          sessionID: item.sessionID,
          current: props.current() === item.sessionID,
        }
      }),
  )
  const controller = createSearch({
    entries,
    limit: SUBAGENT_LIST_ROWS,
    onClose: props.onClose,
    onSelect: (item) => props.onSelect(item.sessionID),
    isCurrent: (item) => item.current,
    closeOnFirstUp: true,
    onKey(event) {
      if (event.name.toLowerCase() !== "tab") return false
      event.preventDefault()
      setActive((value) => !value)
      return true
    },
    onRows: props.onRows,
  })

  return (
    <PanelShell
      title="Select subagent"
      layout={controller.layout()}
      query={controller.query()}
      count={controller.items().length}
      total={entries().length}
      placeholder="Search"
      theme={props.theme}
      inputRef={controller.inputRef}
      onQuery={controller.setQuery}
      hint={`tab show ${active() ? "inactive" : "active"}`}
      mono={props.mono}
    >
      <Menu
        theme={props.theme}
        items={controller.items}
        selected={controller.menu.selected}
        offset={controller.menu.offset}
        rows={controller.menu.rows}
        limit={controller.menu.limit()}
        compact={controller.layout().compact}
        empty="No subagents found"
        border={false}
        paddingLeft={panelPad(props.mono)}
        paddingRight={panelPad(props.mono)}
        grouped={false}
        background
        mono={props.mono}
      />
    </PanelShell>
  )
}

export function QueueMenu(props: {
  theme: Accessor<FooterTheme>
  prompts: Accessor<QueuedPrompt[]>
  onClose: () => void
  onSelect: (prompt: QueuedPrompt) => void
  onUndo: (prompt: QueuedPrompt) => void
  onDelete: (prompt: QueuedPrompt) => void
  onRows?: (rows: number) => void
  mono?: boolean
}) {
  const entries = createMemo<QueuedPromptEntry[]>(() =>
    props.prompts().map((prompt) => ({
      category: "",
      display: (prompt.prompt.mode === "shell" ? "!" : "") + prompt.prompt.text.replaceAll("\n", " "),
      footer: prompt.waiting ? "waiting" : prompt.delivery === "queue" ? "queued" : "steering",
      keywords: prompt.prompt.text,
      prompt,
    })),
  )
  const controller = createSearch({
    entries,
    limit: SUBAGENT_LIST_ROWS,
    onClose: props.onClose,
    onSelect: (item) => props.onSelect(item.prompt),
    onRows: props.onRows,
  })
  const shortcuts = Keymap.useShortcuts()
  const selected = () => controller.items()[controller.menu.selected()]?.prompt
  const undoShortcut = () => monoShortcut(shortcuts.get("queued_prompt.undo") ?? "", props.mono ?? false)
  const deleteShortcut = () => monoShortcut(shortcuts.get("queued_prompt.delete") ?? "", props.mono ?? false)
  Keymap.createLayer(() => ({
    priority: 1,
    commands: [
      {
        id: "queued_prompt.undo",
        title: "Undo",
        group: "Prompt",
        run() {
          const item = controller.items()[controller.menu.selected()]
          if (!item) return false
          props.onUndo(item.prompt)
        },
      },
      {
        id: "queued_prompt.delete",
        title: "Delete pending prompt",
        group: "Prompt",
        run() {
          const item = controller.items()[controller.menu.selected()]
          if (!item) return false
          props.onDelete(item.prompt)
        },
      },
    ],
  }))

  return (
    <PanelShell
      title="Pending prompts"
      layout={controller.layout()}
      query={controller.query()}
      count={controller.items().length}
      total={entries().length}
      placeholder="Search"
      theme={props.theme}
      inputRef={controller.inputRef}
      onQuery={controller.setQuery}
      hint={[
        selected()?.waiting ? undefined : selected()?.delivery === "steer" ? "enter queue" : "enter steer",
        deleteShortcut() ? `${deleteShortcut()} delete` : undefined,
        undoShortcut() ? `${undoShortcut()} undo` : undefined,
      ]
        .filter(Boolean)
        .join(" · ")}
      mono={props.mono}
    >
      <Menu
        theme={props.theme}
        items={controller.items}
        selected={controller.menu.selected}
        offset={controller.menu.offset}
        rows={controller.menu.rows}
        limit={controller.menu.limit()}
        compact={controller.layout().compact}
        empty="No pending prompts"
        border={false}
        paddingLeft={panelPad(props.mono)}
        paddingRight={panelPad(props.mono)}
        grouped={false}
        background
        mono={props.mono}
      />
    </PanelShell>
  )
}

export function VariantMenu(props: {
  theme: Accessor<FooterTheme>
  variants: Accessor<string[]>
  current: Accessor<string | undefined>
  onClose: () => void
  onSelect: (variant: string | undefined) => void
  mono?: boolean
}) {
  const entries = createMemo<VariantEntry[]>(() => [
    {
      category: "",
      display: "Default",
      footer: props.current() === undefined ? "current" : undefined,
      footerTone: "selection",
      keywords: "default",
      variant: undefined,
      current: props.current() === undefined,
    },
    ...props.variants().map((variant) => ({
      category: "",
      display: variant,
      footer: props.current() === variant ? "current" : undefined,
      footerTone: "selection" as const,
      keywords: variant,
      variant,
      current: props.current() === variant,
    })),
  ])
  const controller = createSearch({
    entries,
    limit: PANEL_LIST_ROWS,
    onClose: props.onClose,
    onSelect: (item) => props.onSelect(item.variant),
    isCurrent: (item) => item.current,
  })

  return (
    <PanelShell
      title="Select variant"
      layout={controller.layout()}
      query={controller.query()}
      count={controller.items().length}
      total={entries().length}
      placeholder="Search"
      theme={props.theme}
      inputRef={controller.inputRef}
      onQuery={controller.setQuery}
      mono={props.mono}
    >
      <Menu
        theme={props.theme}
        items={controller.items}
        selected={controller.menu.selected}
        offset={controller.menu.offset}
        rows={controller.menu.limit}
        limit={controller.menu.limit()}
        compact={controller.layout().compact}
        empty="No results found"
        border={false}
        paddingLeft={panelPad(props.mono)}
        paddingRight={panelPad(props.mono)}
        grouped={false}
        background
        mono={props.mono}
      />
    </PanelShell>
  )
}

export function ModelMenu(props: {
  theme: Accessor<FooterTheme>
  providers: Accessor<Provider[] | undefined>
  current: Accessor<Launch["model"]>
  /** Listed first, in the order they have as the menu opens. */
  favorites?: Accessor<PreferredModel[]>
  onFavorite?: (model: PreferredModel) => void
  onClose: () => void
  onSelect: (model: NonNullable<Launch["model"]>) => void
  mono?: boolean
}) {
  const models = createMemo<ModelEntry[]>(() =>
    (props.providers() ?? [])
      .flatMap((provider) =>
        Object.entries(provider.models)
          .filter(([, model]) => model.status !== "deprecated")
          .map(([modelID, model]) => {
            const title = model.name ?? modelID
            const current = props.current()?.providerID === provider.id && props.current()?.modelID === modelID
            const footer = current
              ? "current"
              : model.cost?.input === 0 && provider.id === "opencode"
                ? "Free"
                : title !== modelID
                  ? modelID
                  : undefined
            return {
              providerID: provider.id,
              modelID,
              providerName: provider.name,
              category: provider.name,
              display: title,
              footer,
              footerTone: current ? ("selection" as const) : undefined,
              keywords: `${provider.id} ${provider.name} ${modelID} ${title} ${footer ?? ""}`,
              current,
              favorite: false,
            }
          }),
      )
      .sort((a, b) => {
        const provider = Number(a.providerID !== "opencode") - Number(b.providerID !== "opencode")
        if (provider !== 0) {
          return provider
        }

        const name = a.providerName.localeCompare(b.providerName)
        if (name !== 0) {
          return name
        }

        return a.display.localeCompare(b.display)
      }),
  )
  // As in OpenCode's `dialog-model.tsx`: a favorite is in its own group instead of its provider's, and a change only sets
  // or clears its `*`. The rows stay where they are until the menu opens again, so several can be changed in a row.
  const [grouped, setGrouped] = createSignal<PreferredModel[]>()
  const entries = createMemo<ModelEntry[]>(() => {
    const saved = props.favorites?.() ?? []
    const keys = new Set(saved.map(preferenceKey))
    const mark = (model: ModelEntry): ModelEntry =>
      keys.has(preferenceKey(model))
        ? { ...model, footer: ["*", model.footer].filter(Boolean).join(" "), favorite: true }
        : model
    const rest = new Map(models().map((model) => [preferenceKey(model), model]))
    const favorites = (grouped() ?? saved).flatMap((item) => {
      const model = rest.get(preferenceKey(item))
      if (!model) return []
      rest.delete(preferenceKey(item))
      const footer = model.current ? model.footer : model.providerName
      return [mark({ ...model, category: FAVORITES, footer })]
    })
    return [...favorites, ...[...rest.values()].map(mark)]
  })
  const controller = createSearch({
    entries,
    limit: PANEL_LIST_ROWS,
    onClose: props.onClose,
    onSelect: (item) => props.onSelect({ providerID: item.providerID, modelID: item.modelID }),
    isCurrent: (item) => item.current,
    isFirst: (item) => item.category === FAVORITES,
  })
  Keymap.createLayer(() => ({
    priority: 1,
    commands: [
      {
        id: "model.dialog.favorite",
        title: "Favorite",
        group: "Dialog",
        run() {
          const model = controller.items()[controller.menu.selected()]
          if (!model) return
          setGrouped((list) => list ?? props.favorites?.() ?? [])
          props.onFavorite?.(model)
        },
      },
    ],
  }))

  return (
    <PanelShell
      title="Select model"
      layout={controller.layout()}
      query={controller.query()}
      count={controller.items().length}
      total={entries().length}
      placeholder="Search"
      theme={props.theme}
      inputRef={controller.inputRef}
      onQuery={controller.setQuery}
      mono={props.mono}
      background={false}
    >
      <Menu
        theme={props.theme}
        items={() =>
          controller.query().trim() ||
          (controller.layout().compact && new Set(controller.items().map((item) => item.providerID)).size > 1)
            ? controller.items().map((item) => ({
                ...item,
                footer: item.favorite ? `* ${item.providerName}` : item.providerName,
                footerTone: undefined,
              }))
            : controller.items()
        }
        selected={controller.menu.selected}
        offset={controller.menu.offset}
        rows={controller.menu.limit}
        limit={controller.menu.limit()}
        compact={controller.layout().compact}
        empty={props.providers() ? "No results found" : "Models loading"}
        border={false}
        paddingLeft={panelPad(props.mono)}
        paddingRight={panelPad(props.mono)}
        grouped={!controller.query().trim()}
        headerColor={props.theme().muted}
        mono={props.mono}
      />
    </PanelShell>
  )
}
