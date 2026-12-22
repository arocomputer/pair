/** @jsxImportSource @opentui/solid */
// The prompt: typing, history, pasting, and completing `@` mentions and `/` commands.
//
// `createPromptState()` holds the state and keys; `PromptBody` draws it. The layout draws any menu below.
import {
  StyledText,
  decodePasteBytes,
  fg,
  measureEditText,
  resolveImageRenderProtocol,
  stripAnsiSequences,
  type CliRenderer,
  type ColorInput,
  type ImageRenderable,
  type KeyEvent,
  type PasteEvent,
  type TextareaRenderable,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../base/dimensions"
import { deleteCells, normalizePromptContent } from "../prompt/content"
import { deduplicatePromptImages, promptAttachmentLabel } from "../prompt/attachment"
import { resolvePastedAttachments } from "../prompt/files"
import { terminalClipboard, type OwnedClipboardService } from "../context/clipboard"
import type { ClipboardService } from "../context/clipboard"
import fuzzysort from "fuzzysort"
import path from "path"
import { pathToFileURL } from "node:url"
import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
  onMount,
  type Accessor,
} from "solid-js"
import { markTyped } from "../base/typing"
import { stringWidth } from "../base/width"
import { errorMessage } from "../base/error"
import {
  createPromptHistory,
  EXIT_COMMANDS,
  isExitCommand,
  isCompactCommand,
  mentionTriggerIndex,
  slashTriggerIndex,
  isNewCommand,
  movePromptHistory,
  promptCopy,
  pushPromptHistory,
} from "../chat/prompt"
import { parseFileLineRange, parseSlashHead, stripFileLineRange } from "../prompt/parse"
import { Keymap } from "../context/keymap"
import { realignEditorPromptParts, resolveEditorSlashValue } from "../chat/edited"
import { COMPACT_WIDTH, MENU_ROWS, createMenuState, type MenuItem } from "./menu"
import type { FooterTheme } from "../chat/theme"
import type {
  QueuedPrompt,
  FooterState,
  Agent,
  Command,
  Delivery,
  Prompt,
  PromptPart,
  Reference,
  MiniConfig,
} from "../chat/types"
import { EmptyBorder } from "../ui/border"

const AUTOCOMPLETE_ROWS = MENU_ROWS

export const TEXTAREA_MIN_ROWS = 1
const TEXTAREA_MAX_ROWS = 6
export const PROMPT_MAX_ROWS = TEXTAREA_MAX_ROWS + AUTOCOMPLETE_ROWS
const IMAGE_ROWS = 4
const IMAGE_MAX_COLUMNS = 24

export function promptLayout(height: number, lines = TEXTAREA_MIN_ROWS, options = 0, statusRows = 1, images = false) {
  const padding = height >= PROMPT_MAX_ROWS + 4 ? 1 : 0
  // Reserve status and, where possible, one transcript row.
  const available = Math.max(1, height - 1 - statusRows - padding * 2)
  const preview =
    images && options === 0 ? Math.min(IMAGE_ROWS, available - Math.min(TEXTAREA_MAX_ROWS, Math.max(1, lines))) : 0
  const imageRows = preview >= 3 ? preview : 0
  const textarea = Math.max(1, Math.min(TEXTAREA_MAX_ROWS, available - imageRows - (options > 0 ? 1 : 0)))
  const rows = Math.min(textarea, Math.max(1, lines))
  const menu = options > 0 ? Math.max(1, Math.min(AUTOCOMPLETE_ROWS, options, available - rows)) : 0
  return { padding, textarea, menu, images: imageRows, rows: rows + menu + imageRows }
}

type Mention = Extract<PromptPart, { type: "file" | "agent" | "skill" }>

type Auto = MenuItem & {
  kind: "mention"
  value: string
  part: Mention
  directory?: boolean
}

/** The slash commands the footer runs itself. They stay out of the chat. */
const COMMANDS = {
  agents: "switch agent",
  copy: "copy the last reply",
  models: "switch model",
  settings: "configure Mini transcript output",
  status: "show agent, model and context usage",
  thinking: "switch model variant",
  update: "update Mini and OpenCode",
}

export type PromptCommand = keyof typeof COMMANDS

const isPromptCommand = (name: string): name is PromptCommand => Object.hasOwn(COMMANDS, name)

/** The command a prompt is, when it is nothing else. */
function promptCommand(text: string): PromptCommand | undefined {
  const name = text.trim().toLowerCase().replace(/^\//, "")
  return text.trim().startsWith("/") && isPromptCommand(name) ? name : undefined
}

type SlashOption = MenuItem & {
  kind: "slash"
  name: string
  action?: "editor" | PromptCommand
}

type PromptOption = Auto | SlashOption

type MenuMode = false | "mention" | "slash"

type PromptInput = {
  directory: Accessor<string>
  findFiles: (query: string) => Promise<string[]>
  agents: Accessor<Agent[]>
  references: Accessor<Reference[]>
  commands: Accessor<Command[] | undefined>
  state: Accessor<FooterState>
  view: Accessor<string>
  prompt: Accessor<boolean>
  width: Accessor<number>
  statusRows: Accessor<number>
  theme: Accessor<FooterTheme>
  mono: Accessor<boolean>
  imagePreview?: boolean
  clipboard?: Pick<ClipboardService, "read">
  history?: Accessor<Prompt[]>
  queuedPrompts: Accessor<QueuedPrompt[]>
  onQueuedPromptSteer: (inboxID: string) => Promise<boolean>
  onSubmit: (input: Prompt) => boolean | Promise<boolean>
  /** The prompt is about to be sent and emptied. */
  onSending?: () => void
  onCycle: () => void
  onInterrupt: () => boolean
  onEditorOpen: (input: { value: string }) => Promise<string | undefined>
  onInputClear: () => void
  onExitRequest?: () => boolean
  onExit: () => void
  onCommand: (name: PromptCommand) => void
  onRows: (rows: number) => void
  onStatus: (text: string) => void
}

export type PromptState = {
  placeholder: Accessor<StyledText | string>
  shell: Accessor<boolean>
  visible: Accessor<boolean>
  options: Accessor<PromptOption[]>
  selected: Accessor<number>
  offset: Accessor<number>
  rows: Accessor<number>
  images: Accessor<ReadonlyArray<{ uri: string }>>
  layout: Accessor<ReturnType<typeof promptLayout>>
  requestExit: () => boolean
  onSubmit: () => void
  submitText: (text: string) => void
  openEditor: (input?: { value?: string }) => Promise<void>
  onKeyDown: (event: KeyEvent) => void
  onPaste: (event: PasteEvent) => Promise<void>
  onContentChange: () => void
  onCursorChange: () => void
  onSizeChange: () => void
  current: () => Prompt
  replacePrompt: (prompt: Prompt, cursor?: number) => void
  bind: (area?: TextareaRenderable) => void
}

function emptyPrompt(shell: boolean): Prompt {
  return shell ? { text: "", parts: [], mode: "shell" } : { text: "", parts: [] }
}

function parseSlashCommand(text: string, commands: Command[] | undefined) {
  const head = parseSlashHead(text)
  if (!head || head.name.length === 0) {
    return { type: "none" as const }
  }

  if (!commands) {
    return { type: "pending" as const }
  }

  const item = commands.find((entry) => entry.name === head.name)
  if (!item) {
    return { type: "none" as const }
  }

  return {
    type: "command" as const,
    command: { name: head.name, arguments: head.arguments, ...(item.source ? { source: item.source } : {}) },
  }
}

export function selectedCommand(text: string, command: Prompt["command"]) {
  if (!command) {
    return
  }

  const head = parseSlashHead(text)
  if (!head || head.name !== command.name) {
    return
  }

  return {
    name: command.name,
    arguments: head.arguments,
    ...(command.source ? { source: command.source } : {}),
  }
}

/** A picture above the prompt: its rows are fixed and its width follows its shape, cut at the sides past the widest. */
function Preview(props: { id: string; source: string; rows: number; theme: FooterTheme }) {
  let image: ImageRenderable | undefined
  const [failed, setFailed] = createSignal(false)
  // Columns for each row, known once the picture has loaded.
  const [shape, setShape] = createSignal(2)
  return (
    <Show when={!failed()} fallback={<text fg={props.theme.muted}>No preview</text>}>
      <image
        id={props.id}
        ref={(node: ImageRenderable) => (image = node)}
        source={props.source}
        fit="cover"
        protocol="auto"
        width={Math.max(2, Math.min(IMAGE_MAX_COLUMNS, Math.round(props.rows * shape())))}
        height="100%"
        flexShrink={1}
        onLoad={(loaded) => setShape((loaded.width / loaded.height) * (image?.cellAspectRatio ?? 2))}
        onError={() => setFailed(true)}
      />
    </Show>
  )
}

export function PromptBody(props: {
  theme: () => FooterTheme
  background: () => ColorInput
  rail: () => ColorInput
  mono: boolean
  cursorStyle: MiniConfig["cursor"]
  placeholder: () => StyledText | string
  onSubmit: () => void
  onKeyDown: (event: KeyEvent) => void
  onPaste: (event: PasteEvent) => Promise<void>
  images: Accessor<ReadonlyArray<{ uri: string }>>
  layout: Accessor<ReturnType<typeof promptLayout>>
  onContentChange: () => void
  onCursorChange: () => void
  onSizeChange: () => void
  bind: (area?: TextareaRenderable) => void
}) {
  const renderer = useRenderer()
  let area: TextareaRenderable | undefined
  let pasteTick: ReturnType<typeof setTimeout> | undefined

  const refreshPasteLayout = () => {
    if (pasteTick) {
      clearTimeout(pasteTick)
    }

    pasteTick = setTimeout(() => {
      pasteTick = undefined
      if (!area || area.isDestroyed) {
        return
      }

      // Paste can leave the textarea layout stale until the next edit.
      area.invalidateIntrinsicSize()
      renderer.requestRender()
      void renderer
        .idle()
        .then(() => {
          if (!area || area.isDestroyed) {
            return
          }

          props.onContentChange()
        })
        .catch(() => {})
    }, 0)
  }

  onMount(() => {
    props.bind(area)
  })

  onCleanup(() => {
    if (pasteTick) {
      clearTimeout(pasteTick)
    }
    props.bind(undefined)
  })

  return (
    <box width="100%" paddingTop={props.layout().padding} paddingBottom={props.layout().padding}>
      <box
        border={["left"]}
        borderColor={props.rail()}
        customBorderChars={{ ...EmptyBorder, vertical: props.mono ? "|" : "┃" }}
        paddingLeft={1}
        paddingRight={2}
        onSizeChange={props.onSizeChange}
      >
        <Show when={props.layout().images > 0}>
          <box width="100%" height={props.layout().images} flexDirection="row" gap={1}>
            <For
              each={props
                .images()
                .slice(0, 3)
                .map((image) => image.uri)}
            >
              {(image, index) => (
                <Preview
                  id={`mini-prompt-image-${index()}`}
                  source={image}
                  rows={props.layout().images}
                  theme={props.theme()}
                />
              )}
            </For>
            <Show when={props.images().length > 3}>
              <text fg={props.theme().muted} wrapMode="none" truncate>
                +{props.images().length - 3} more
              </text>
            </Show>
          </box>
        </Show>
        <textarea
          width="100%"
          minHeight={TEXTAREA_MIN_ROWS}
          maxHeight={props.layout().textarea}
          wrapMode="word"
          placeholder={props.placeholder()}
          placeholderColor={props.theme().muted}
          textColor={props.theme().text}
          focusedTextColor={props.theme().text}
          backgroundColor={props.background()}
          focusedBackgroundColor={props.background()}
          cursorColor={props.theme().text}
          cursorStyle={props.cursorStyle}
          onSubmit={props.onSubmit}
          onKeyDown={props.onKeyDown}
          onPaste={(event) => {
            void props.onPaste(event).finally(refreshPasteLayout)
          }}
          onContentChange={props.onContentChange}
          onCursorChange={props.onCursorChange}
          ref={(next) => {
            area = next
          }}
        />
      </box>
    </box>
  )
}

/** Whether the terminal shows real pictures. The blocks that stand in for them say nothing in a few rows. */
function drawsImages(renderer: CliRenderer) {
  return resolveImageRenderProtocol("auto", renderer.capabilities, renderer.resolution !== null) !== "blocks"
}

export function createPromptState(input: PromptInput): PromptState {
  const renderer = useRenderer()
  const term = useTerminalDimensions()
  const [lines, setLines] = createSignal(TEXTAREA_MIN_ROWS)
  const [statusRows, setStatusRows] = createSignal(1)
  const [shell, setShell] = createSignal(false)
  const placeholder = createMemo(() => {
    if (shell()) {
      return new StyledText([fg(input.theme().muted)('Run a command… "git status"')])
    }

    if (!input.state().first) {
      return ""
    }

    return new StyledText([
      fg(input.theme().muted)(`Ask anything, / for commands, @ for context${input.mono() ? "..." : "…"}`),
    ])
  })

  let history = createPromptHistory(input.history?.())
  createEffect(() => {
    history = createPromptHistory(input.history?.())
  })
  let draft: Prompt = { text: "", parts: [] }
  let draftCursor = 0
  let stash: Prompt = { text: "", parts: [] }
  let area: TextareaRenderable | undefined
  const measure = (text: string) => measureEditText(text, { widthMethod: renderer.widthMethod })
  let tick = false
  let prev = input.view()
  let type = 0
  let parts: Mention[] = []
  let marks = new Map<number, number>()
  const [draftParts, setDraftParts] = createSignal<PromptPart[]>([])
  const attachments = createMemo(() =>
    draftParts().flatMap((part) =>
      part.type === "file"
        ? [
            {
              uri: part.url,
              name: part.filename,
              description: part.description,
              mention: part.source?.text
                ? { start: part.source.text.start, end: part.source.text.end, text: part.source.text.value }
                : undefined,
            },
          ]
        : [],
    ),
  )
  const images = createMemo(() =>
    (deduplicatePromptImages(attachments()) ?? []).filter((file) => file.uri.startsWith("data:image/")),
  )
  let clipboard: OwnedClipboardService | undefined
  let pasteQueue: Promise<void> | undefined
  let applyingPaste = false
  let disposed = false
  let revision = 0

  const [mode, setMode] = createSignal<MenuMode>(false)
  const [at, setAt] = createSignal(0)
  const [query, setQuery] = createSignal("")
  const visible = createMemo(() => mode() !== false)

  const setShellMode = (value: boolean) => {
    revision += 1
    setShell(value)
    draft = value ? { ...draft, mode: "shell" } : { text: draft.text, parts: structuredClone(draft.parts) }
  }

  const width = createMemo(() => Math.max(0, input.width() - (input.width() < COMPACT_WIDTH ? 2 : 4)))
  const agents = createMemo<Auto[]>(() => {
    return input
      .agents()
      .filter((item) => !item.hidden && item.mode !== "primary")
      .map((item) => ({
        kind: "mention",
        display: "@" + item.name,
        value: item.id,
        part: {
          type: "agent",
          name: item.id,
          source: {
            start: 0,
            end: 0,
            value: "",
          },
        },
      }))
  })
  const references = createMemo<Auto[]>(() => {
    return input.references().map((item) => ({
      kind: "mention",
      display: "@" + item.name,
      value: item.name,
      description: item.description ?? (item.source.type === "git" ? item.source.repository : item.source.path),
      part: {
        type: "file",
        mime: "application/x-directory",
        filename: item.name,
        url: pathToFileURL(item.path).href,
        source: {
          type: "file",
          path: item.name,
          text: {
            start: 0,
            end: 0,
            value: "",
          },
        },
      },
    }))
  })
  const [fileResults] = createResource(
    query,
    async (value) => {
      if (!visible() || mode() !== "mention") {
        return []
      }

      const next = parseFileLineRange(value)
      const list = await input.findFiles(next.base)
      return list.map((item): Auto => {
        const url = pathToFileURL(path.resolve(input.directory(), item))
        let filename = item
        if (next.lineRange && !item.endsWith("/")) {
          filename = `${item}#${next.lineRange.startLine}${next.lineRange.endLine === undefined ? "-" : next.lineRange.endLine !== next.lineRange.startLine ? `-${next.lineRange.endLine}` : ""}`
          url.searchParams.set("start", String(next.lineRange.startLine))
          if (next.lineRange.endLine !== undefined) {
            url.searchParams.set("end", String(next.lineRange.endLine))
          }
        }

        return {
          kind: "mention",
          display: "@" + filename,
          value: filename,
          directory: item.endsWith("/"),
          part: {
            type: "file",
            mime: item.endsWith("/") ? "application/x-directory" : "text/plain",
            filename,
            url: url.href,
            source: {
              type: "file",
              path: item,
              text: {
                start: 0,
                end: 0,
                value: "",
              },
            },
          },
        }
      })
    },
    { initialValue: [] as Auto[] },
  )
  const files = createMemo(() =>
    fileResults().map((item) => {
      const parts = item.value.split("/")
      const paths = parts
        .slice(0, item.directory ? -1 : undefined)
        .map((_, index) => "@" + parts.slice(index).join("/"))
      return { ...item, display: paths.find((value) => stringWidth(value) <= width()) ?? paths.at(-1) ?? item.display }
    }),
  )
  const mentionOptions = createMemo(() => [...agents(), ...files(), ...references()])
  const slashOptions = createMemo<SlashOption[]>(() => {
    const builtins = [
      {
        kind: "slash",
        action: "editor" as const,
        name: "editor",
        display: "/editor",
        description: "compose in your external editor",
      } satisfies SlashOption,
      ...Object.entries(COMMANDS).map(
        ([name, description]) =>
          ({
            kind: "slash",
            action: name as PromptCommand,
            name,
            display: `/${name}`,
            description,
          }) satisfies SlashOption,
      ),
      { kind: "slash", name: "new", display: "/new", description: "start a new session" } satisfies SlashOption,
      {
        kind: "slash",
        name: "compact",
        display: "/compact",
        description: "compact older session context to free space",
      } satisfies SlashOption,
      { kind: "slash", name: "exit", display: "/exit", description: "close OpenCode" } satisfies SlashOption,
    ]
    const hidden = new Set([...builtins.map((item) => item.name), ...EXIT_COMMANDS])
    return [
      ...(input.commands() ?? [])
        .filter((item) => !hidden.has(item.name))
        .map(
          (item) =>
            ({
              kind: "slash",
              name: item.name,
              display: `/${item.name}${item.source === "mcp" ? ":mcp" : ""}`,
              description: item.description,
            }) satisfies SlashOption,
        ),
      ...builtins,
    ].sort((a, b) => a.display.localeCompare(b.display))
  })
  const options = createMemo<PromptOption[]>(() => {
    const mixed: PromptOption[] = mode() === "slash" ? slashOptions() : mentionOptions()
    if (!query()) {
      return mixed
    }

    const next = stripFileLineRange(query())
    if (mode() === "mention") {
      return [
        ...fuzzysort.go(next, agents(), { keys: ["value", "display", "description"] }).map((item) => item.obj),
        ...files(),
        ...fuzzysort.go(next, references(), { keys: ["value", "display", "description"] }).map((item) => item.obj),
      ]
    }

    return fuzzysort
      .go(next, mixed, {
        keys: [(item) => (item.kind === "mention" ? item.value : item.name).trimEnd(), "display", "description"],
      })
      .map((item) => item.obj)
  })
  const layout = createMemo(() => {
    term()
    return promptLayout(
      renderer.terminalHeight,
      lines(),
      visible() ? Math.max(1, options().length) : 0,
      statusRows(),
      images().length > 0 && !input.mono() && !shell() && (input.imagePreview ?? drawsImages(renderer)),
    )
  })
  const menu = createMenuState({ count: () => options().length, limit: () => Math.max(1, layout().menu) })

  const hide = () => {
    setMode(false)
    setQuery("")
    menu.reset()
  }

  const syncRows = () => {
    if (!area || area.isDestroyed) {
      return
    }

    setLines(Math.max(area.lineCount, area.virtualLineCount))
    input.onRows(layout().rows)
  }

  const scheduleRows = () => {
    if (tick) {
      return
    }

    tick = true
    queueMicrotask(() => {
      tick = false
      syncRows()
    })
  }

  const syncParts = () => {
    if (!area || area.isDestroyed || type === 0) {
      return
    }

    const next = parts.map<Mention | undefined>((part) =>
      part.type === "file" && !part.source?.text ? part : undefined,
    )
    let tracked = 0
    for (const item of area.extmarks.getAllForTypeId(type)) {
      const idx = marks.get(item.id)
      // Undo restores a deleted chip's mark, with its part as data, after the part left `parts`.
      const part: Mention | undefined = idx === undefined ? item.data : parts[idx]
      if (!part) {
        continue
      }

      const text = area.getTextRange(item.start, item.end)
      const prev =
        part.type === "agent"
          ? (part.source?.value ?? "@" + part.name)
          : part.type === "skill"
            ? (part.source?.value ?? "/" + part.id)
            : (part.source?.text.value ?? "@" + (part.filename ?? ""))
      if (text !== prev) {
        continue
      }

      const copy = structuredClone(part)
      if (copy.type === "agent" || copy.type === "skill") {
        copy.source = {
          start: item.start,
          end: item.end,
          value: text,
        }
      }
      if (copy.type === "file" && copy.source?.text) {
        copy.source.text.start = item.start
        copy.source.text.end = item.end
        copy.source.text.value = text
      }

      if (idx === undefined) {
        next.push(copy)
        continue
      }
      tracked += 1
      next[idx] = copy
    }

    const retained = next.filter((part): part is Mention => part !== undefined)
    const stale = tracked !== marks.size || retained.length !== parts.length
    parts = retained
    if (stale) {
      restoreParts(retained)
    }
  }

  const clearParts = () => {
    if (area && !area.isDestroyed) {
      area.extmarks.clear()
    }
    parts = []
    marks = new Map()
    setDraftParts([])
  }

  const restoreParts = (value: PromptPart[]) => {
    clearParts()
    parts = value
      .filter((item): item is Mention => item.type === "file" || item.type === "agent" || item.type === "skill")
      .map((item) => structuredClone(item))
    setDraftParts(parts)
    if (!area || area.isDestroyed || type === 0) {
      return
    }

    const box = area
    parts.forEach((item, idx) => {
      const start = item.type === "file" ? item.source?.text.start : item.source?.start
      const end = item.type === "file" ? item.source?.text.end : item.source?.end
      if (start === undefined || end === undefined) {
        return
      }

      const id = box.extmarks.create({
        start,
        end,
        virtual: true,
        typeId: type,
        data: item,
      })
      marks.set(id, idx)
    })
  }

  const restore = (value: Prompt, cursor = Infinity) => {
    revision += 1
    draft = promptCopy(value)
    draftCursor = cursor
    setShell(value.mode === "shell")
    if (!area || area.isDestroyed) {
      return
    }

    hide()
    area.setText(value.text)
    restoreParts(value.parts)
    area.cursorOffset = Math.min(cursor, measure(value.text))
    scheduleRows()
    area.focus()
  }

  const resetDraft = () => {
    revision += 1
    if (area && !area.isDestroyed) {
      area.setText("")
    }

    clearParts()
    hide()
    draft = emptyPrompt(shell())
    draftCursor = 0
    if (!area || area.isDestroyed) {
      return
    }

    scheduleRows()
    area.focus()
  }

  const refresh = () => {
    if (!area || area.isDestroyed) {
      return
    }

    const cursor = area.cursorOffset
    const beforeCursor = area.getTextRange(0, cursor)
    const slashAt = slashTriggerIndex(beforeCursor, renderer.widthMethod)
    const slash = slashAt === undefined ? undefined : { at: slashAt, value: area.getTextRange(slashAt + 1, cursor) }
    if (mode() === "slash") {
      if (slash === undefined) {
        hide()
        return
      }

      setAt(slash.at)
      setQuery(slash.value)
      return
    }

    if (slash !== undefined) {
      setAt(slash.at)
      menu.reset()
      setMode("slash")
      setQuery(slash.value)
      return
    }

    if (visible() && mode() === "mention") {
      const query = area.getTextRange(at(), cursor)
      if (cursor <= at() || /\s/.test(query)) {
        hide()
        return
      }

      setQuery(area.getTextRange(at() + 1, cursor))
      return
    }

    if (cursor === 0) {
      return
    }

    const idx = mentionTriggerIndex(beforeCursor, renderer.widthMethod)
    if (idx !== undefined) {
      setAt(idx)
      menu.reset()
      setMode("mention")
      setQuery(area.getTextRange(idx + 1, cursor))
    }
  }

  const bind = (next?: TextareaRenderable) => {
    if (area === next) {
      return
    }

    if (area && !area.isDestroyed) {
      draftCursor = area.cursorOffset
      area.off("line-info-change", scheduleRows)
    }

    area = next
    if (!area || area.isDestroyed) {
      return
    }

    if (type === 0) {
      type = area.extmarks.registerType("run-direct-prompt-part")
    }
    area.on("line-info-change", scheduleRows)
    queueMicrotask(() => {
      if (!area || area.isDestroyed || !input.prompt()) {
        return
      }

      restore(draft, draftCursor)
      refresh()
    })
  }

  const syncDraft = () => {
    if (!area || area.isDestroyed) {
      return
    }

    syncParts()
    setDraftParts(parts)
    const command = shell() ? undefined : selectedCommand(area.plainText, draft.command)
    draft = shell()
      ? {
          text: area.plainText,
          parts: structuredClone(parts),
          mode: "shell",
        }
      : {
          text: area.plainText,
          parts: structuredClone(parts),
          ...(command ? { command } : {}),
        }
  }

  const pasteAttachment = (file: { uri: string; filename?: string }) => {
    if (!area || area.isDestroyed) return
    syncDraft()
    const value = promptAttachmentLabel(attachments(), { uri: file.uri, name: file.filename })
    area.insertText(value + " ")
    const end = area.cursorOffset - 1
    const start = end - measure(value)
    const part: Mention = {
      type: "file",
      url: file.uri,
      filename: file.filename,
      mime: file.uri.slice(5, file.uri.indexOf(";")),
      source: { type: "file", text: { start, end, value } },
    }
    const id = area.extmarks.create({ start, end, virtual: true, typeId: type, data: part })
    marks.set(id, parts.length)
    parts.push(part)
    syncDraft()
  }

  const paste = (text?: string) => {
    const next = (pasteQueue ?? Promise.resolve())
      .then(async () => {
        const target = area
        if (disposed || !target || target.isDestroyed || !input.prompt()) return
        const before = revision
        const changed = () =>
          disposed || area !== target || target.isDestroyed || revision !== before || !input.prompt()
        const content =
          text === undefined
            ? await (input.clipboard ?? (clipboard ??= terminalClipboard(renderer))).read()
            : { mime: "text/plain", data: text }
        if (!content || changed()) return
        const image = content.mime.startsWith("image/")
        if (image && shell()) {
          input.onStatus("image attachments are unavailable in shell mode")
          return
        }
        if (!image && content.mime !== "text/plain") return
        const normalized = image ? content.data : stripAnsiSequences(content.data).replace(/\r\n?/g, "\n")
        const files = image
          ? [{ type: "file" as const, uri: `data:${content.mime};base64,${content.data}`, filename: "clipboard" }]
          : shell()
            ? undefined
            : await resolvePastedAttachments(normalized, process.platform)
        if (changed()) return
        // A paste's own text edits must not cancel a submit waiting on that paste.
        applyingPaste = true
        try {
          files?.forEach((file) => {
            if (file.type === "file") {
              pasteAttachment(file)
              return
            }
            target.insertText(file.content)
          })
          if (!files) target.insertText(normalized)
        } finally {
          applyingPaste = false
        }
        hide()
        syncDraft()
        target.invalidateIntrinsicSize()
        renderer.requestRender()
        scheduleRows()
      })
      .catch((error) => {
        revision += 1
        if (!disposed) input.onStatus(errorMessage(error))
      })
      .finally(() => {
        if (pasteQueue === next) pasteQueue = undefined
      })
    pasteQueue = next
    return next
  }

  const onPaste = (event: PasteEvent) => {
    event.preventDefault()
    return paste(event.bytes.length ? decodePasteBytes(event.bytes) : undefined)
  }

  const push = (value: Prompt) => {
    history = pushPromptHistory(history, value)
  }

  const move = (dir: -1 | 1, event: KeyEvent) => {
    if (!area || area.isDestroyed) {
      return false
    }

    if (history.index === null && dir === -1) {
      stash = promptCopy(draft)
    }

    const next = movePromptHistory(history, dir, area.plainText, area.cursorOffset, renderer.widthMethod)
    if (!next.apply || next.text === undefined || next.cursor === undefined) {
      return false
    }

    history = next.state
    const value =
      next.state.index === null ? stash : (next.state.items[next.state.index] ?? { text: next.text, parts: [] })
    restore(value, next.cursor)
    event.preventDefault()
    return true
  }

  const historyCommand = (dir: -1 | 1, event: KeyEvent) => {
    if (move(dir, event)) return
    if (!area || area.isDestroyed) return false

    const endOffset = measure(area.plainText)
    if (dir === -1) {
      if (area.cursorOffset === 0) return false
      if (area.visualCursor.visualRow === 0) {
        area.cursorOffset = 0
        return
      }
      area.moveCursorUp()
      return
    }

    const end =
      typeof area.height === "number" && Number.isFinite(area.height) && area.height > 0
        ? area.height - 1
        : Math.max(0, (area.virtualLineCount ?? 1) - 1)
    if (area.cursorOffset === endOffset) return false
    if (area.visualCursor.visualRow === end) {
      area.cursorOffset = endOffset
      return
    }
    area.moveCursorDown()
  }

  const requestExit = () => {
    const text = area && !area.isDestroyed ? area.plainText : draft.text
    revision += 1
    if (input.prompt() && (text.length > 0 || draft.parts.some((part) => part.type === "file"))) {
      input.onInputClear()
      resetDraft()
      return true
    }

    return input.onExitRequest ? input.onExitRequest() : (input.onExit(), true)
  }

  const cancelAutocomplete = () => {
    if (!area || area.isDestroyed) {
      return
    }

    deleteCells(area, at(), area.cursorOffset)
    hide()
    syncDraft()
    scheduleRows()
    area.focus()
  }

  const openEditor = async (inputValue?: { value?: string }) => {
    input.onInputClear()
    syncDraft()
    hide()

    const current = promptCopy(draft)
    try {
      const content = await input.onEditorOpen({
        value: inputValue?.value ?? current.text,
      })
      if (content === undefined) {
        return
      }
      const normalized = normalizePromptContent(content)

      restore({
        text: normalized,
        parts: realignEditorPromptParts(normalized, current.parts, renderer.widthMethod),
        ...(current.mode ? { mode: current.mode } : {}),
        ...(current.command ? { command: current.command } : {}),
      })
    } catch {
      restore(current)
      input.onStatus("failed to open editor")
    }
  }

  const select = (item?: PromptOption, delivery: Delivery = "steer") => {
    const next = item ?? options()[menu.selected()]
    if (!next || !area || area.isDestroyed) {
      return
    }

    if (next.kind === "slash") {
      if (next.action === "editor") {
        void openEditor({
          value: resolveEditorSlashValue(area.plainText),
        })
        return
      }

      if (next.action && !shell()) {
        cancelAutocomplete()
        // Settings leaves what was typed after the command. The others start over.
        if (next.action !== "settings") resetDraft()
        input.onCommand(next.action)
        return
      }

      const cursor = area.cursorOffset
      const head = parseSlashHead(area.plainText)
      const local = !shell() && (next.name === "new" || isExitCommand(`/${next.name}`))
      const separator = !shell() && !local && head && /\s/.test(area.plainText[head.end] ?? "") ? "" : " "
      const text = `/${next.name}${separator}`

      deleteCells(
        area,
        0,
        shell() || !head ? cursor : measure(local ? area.plainText : area.plainText.slice(0, head.end)),
      )
      area.insertText(text)
      area.cursorOffset = measure(text)
      hide()
      syncDraft()
      if (!shell()) {
        submitPrompt(promptCopy(draft), delivery)
        return
      }

      scheduleRows()
      area.focus()
      return
    }

    const cursor = area.cursorOffset
    const append = "@" + next.value + (area.getTextRange(cursor, cursor + 1) === " " ? "" : " ")
    deleteCells(area, at(), cursor)
    area.insertText(append)

    const text = "@" + next.value
    const startOffset = at()
    const endOffset = startOffset + measure(text)
    const part = structuredClone(next.part)
    if (part.type === "agent") {
      part.source = {
        start: startOffset,
        end: endOffset,
        value: text,
      }
    }
    if (part.type === "file" && part.source?.text) {
      part.source.text.start = startOffset
      part.source.text.end = endOffset
      part.source.text.value = text
    }

    if (part.type === "file") {
      const prev = parts.findIndex((item) => item.type === "file" && item.url === part.url)
      if (prev !== -1) {
        const mark = [...marks.entries()].find((item) => item[1] === prev)?.[0]
        if (mark !== undefined) {
          area.extmarks.delete(mark)
        }
        parts = parts.filter((_, idx) => idx !== prev)
        marks = new Map(
          [...marks.entries()]
            .filter((item) => item[0] !== mark)
            .map((item) => [item[0], item[1] > prev ? item[1] - 1 : item[1]]),
        )
      }
    }

    const id = area.extmarks.create({
      start: startOffset,
      end: endOffset,
      virtual: true,
      typeId: type,
      data: part,
    })
    marks.set(id, parts.length)
    parts.push(part)
    hide()
    syncDraft()
    scheduleRows()
    area.focus()
  }

  const expand = () => {
    const next = options()[menu.selected()]
    if (!next || next.kind !== "mention" || !next.directory || !area || area.isDestroyed) {
      return
    }

    deleteCells(area, at(), area.cursorOffset)
    area.insertText("@" + next.value)
    syncDraft()
    refresh()
  }

  const baseBindingsEnabled = () => {
    const current = input.view()
    if (current === "command") return false
    if (current === "skill") return false
    if (current === "model") return false
    if (current === "agent") return false
    if (current === "variant") return false
    if (current === "settings") return false
    if (current === "update") return false
    if (current === "queued-menu") return false
    if (current === "subagent-menu") return false
    return true
  }

  Keymap.createLayer(() => ({
    enabled: baseBindingsEnabled(),
    commands: [
      {
        id: "prompt.clear",
        title: "Clear prompt or exit",
        group: "Prompt",
        run() {
          if (requestExit()) return
          return false
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    enabled: input.prompt(),
    commands: [
      {
        id: "prompt.paste",
        title: "Paste",
        group: "Prompt",
        run: () => paste(),
      },
      {
        id: "session.interrupt",
        title: "Interrupt session",
        group: "Session",
        run() {
          if (input.onInterrupt()) return
          return false
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    priority: 1,
    enabled: input.prompt() && (!visible() || mode() === "slash"),
    commands: [
      {
        id: "prompt.queue",
        title: "Queue prompt",
        group: "Prompt",
        palette: true,
        run() {
          onSubmit("queue")
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    priority: 1,
    enabled: input.prompt() && !visible(),
    commands: [
      {
        id: "prompt.editor",
        title: "Open editor",
        group: "Prompt",
        run() {
          void openEditor()
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    priority: 1,
    enabled: input.prompt() && !visible(),
    commands: [
      {
        id: "prompt.history.previous",
        title: "Previous prompt history",
        group: "Prompt",
        run(_input: string | undefined, event?: KeyEvent) {
          if (!event) return false
          return historyCommand(-1, event)
        },
      },
      {
        id: "prompt.history.next",
        title: "Next prompt history",
        group: "Prompt",
        run(_input: string | undefined, event?: KeyEvent) {
          if (!event) return false
          return historyCommand(1, event)
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    enabled: input.prompt() && !visible(),
    commands: [
      {
        bind: "!",
        title: "Shell mode",
        group: "Prompt",
        run() {
          if (shell()) return false
          if (!area || area.isDestroyed) return false
          if (area.cursorOffset !== 0) return false
          setShellMode(true)
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    enabled: input.prompt() && shell() && !visible(),
    commands: [
      {
        bind: "escape",
        title: "Exit shell mode",
        group: "Prompt",
        run: () => setShellMode(false),
      },
      {
        bind: "backspace",
        title: "Exit shell mode",
        group: "Prompt",
        run() {
          if (!area || area.isDestroyed) return false
          if (area.cursorOffset !== 0) return false
          setShellMode(false)
        },
      },
    ],
  }))

  Keymap.createLayer(() => ({
    enabled: input.prompt() && visible(),
    commands: [
      {
        id: "prompt.autocomplete.prev",
        title: "Previous autocomplete item",
        group: "Autocomplete",
        run: () => menu.move(-1),
      },
      {
        id: "prompt.autocomplete.next",
        title: "Next autocomplete item",
        group: "Autocomplete",
        run: () => menu.move(1),
      },
      {
        id: "prompt.autocomplete.hide",
        title: "Hide autocomplete",
        group: "Autocomplete",
        run: cancelAutocomplete,
      },
      {
        id: "prompt.autocomplete.select",
        title: "Select autocomplete item",
        group: "Autocomplete",
        run() {
          if (mode() === "slash" && options().length === 0) {
            hide()
            return
          }
          select()
        },
      },
      {
        id: "prompt.autocomplete.complete",
        title: "Complete autocomplete item",
        group: "Autocomplete",
        run() {
          if (mode() === "slash" && options().length === 0) {
            hide()
            return
          }
          const item = options()[menu.selected()]
          if (item?.kind === "mention" && item.directory) {
            expand()
            return
          }
          select()
        },
      },
    ],
  }))

  const onKeyDown = (event: KeyEvent) => {
    markTyped(renderer)
    if (input.state().phase === "idle" && event.name.toLowerCase() === "escape") {
      input.onInputClear()
    }
  }

  let submitting = false
  const submitPrompt = (next: Prompt, delivery: Delivery = "steer") => {
    if (!area || area.isDestroyed) {
      draft = promptCopy(next)
      draftCursor = Infinity
    }

    if (visible()) {
      if (mode() !== "slash" || options().length > 0) {
        select(undefined, delivery)
        return
      }

      hide()
    }

    if (submitting) return

    if (!next.text.trim() && !next.parts.some((part) => part.type === "file")) {
      const queued = delivery === "steer" ? input.queuedPrompts()[0] : undefined
      if (queued) {
        submitting = true
        void input.onQueuedPromptSteer(queued.messageID).finally(() => {
          submitting = false
        })
        return
      }
      input.onStatus(input.state().phase === "running" ? "waiting for current response" : "empty prompt ignored")
      return
    }

    const command = next.mode === "shell" ? undefined : selectedCommand(next.text, next.command)
    if (
      delivery === "queue" &&
      (next.mode === "shell" ||
        isNewCommand(next.text) ||
        isCompactCommand(next.text) ||
        isExitCommand(next.text) ||
        promptCommand(next.text))
    ) {
      input.onStatus("this prompt cannot be queued")
      return
    }
    if (!command && next.mode !== "shell" && isExitCommand(next.text)) {
      input.onExit()
      return
    }

    const own = command || next.mode === "shell" ? undefined : promptCommand(next.text)
    if (own) {
      resetDraft()
      input.onCommand(own)
      return
    }

    const parsed =
      command || next.parts.some((part) => part.type === "skill") || next.mode === "shell" || isNewCommand(next.text)
        ? undefined
        : parseSlashCommand(next.text, input.commands())
    if (parsed?.type === "pending") {
      input.onStatus("loading commands")
      return
    }

    const submit = command
      ? { ...next, command, delivery }
      : parsed?.type === "command"
        ? { ...next, command: parsed.command, delivery }
        : { ...next, delivery }
    const shellMode = next.mode === "shell"

    submitting = true
    input.onSending?.()
    resetDraft()
    queueMicrotask(async () => {
      try {
        if (await input.onSubmit(submit)) {
          push(next)
          if (shellMode) {
            setShellMode(false)
            draft = emptyPrompt(false)
          }
          return
        }
        restore(next)
      } finally {
        submitting = false
      }
    })
  }

  const onSubmit = (delivery: Delivery = "steer") => {
    if (pasteQueue) {
      const before = revision
      void pasteQueue.then(() => {
        if (revision === before) onSubmit(delivery)
      })
      return
    }
    if (disposed || !input.prompt()) return
    syncDraft()
    submitPrompt(promptCopy(draft), delivery)
  }

  const submitText = (text: string) => {
    submitPrompt({ text, parts: [] })
  }

  onCleanup(() => {
    disposed = true
    void clipboard?.dispose().catch(() => {})
    if (area && !area.isDestroyed) {
      area.off("line-info-change", scheduleRows)
    }
  })

  createEffect(() => {
    setStatusRows(input.statusRows())
  })

  createEffect(() => {
    input.width()
    layout()
    if (input.prompt()) {
      scheduleRows()
    }
  })

  createEffect(() => {
    query()
    menu.reset()
  })

  createEffect(() => {
    input.state().phase
    if (!input.prompt() || !area || area.isDestroyed || input.state().phase !== "idle") {
      return
    }

    queueMicrotask(() => {
      if (!area || area.isDestroyed) {
        return
      }

      area.focus()
    })
  })

  createEffect(() => {
    const kind = input.view()
    if (kind === prev) {
      return
    }

    if (prev === "prompt") {
      syncDraft()
    }

    hide()
    prev = kind
  })

  return {
    placeholder,
    shell,
    visible,
    options,
    selected: menu.selected,
    offset: menu.offset,
    rows: menu.rows,
    images,
    layout,
    requestExit,
    onSubmit: () => onSubmit(),
    submitText,
    openEditor,
    onKeyDown,
    onPaste,
    onContentChange: () => {
      if (!applyingPaste && area && area.plainText !== draft.text) revision += 1
      input.onInputClear()
      syncDraft()
      refresh()
      scheduleRows()
    },
    // A menu completes what is before the cursor, so it follows it, and closes once that is something else.
    onCursorChange: () => {
      if (visible()) refresh()
    },
    onSizeChange: scheduleRows,
    current: () => {
      syncDraft()
      return promptCopy(draft)
    },
    replacePrompt: restore,
    bind,
  }
}
