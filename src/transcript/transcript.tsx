/** @jsxImportSource @opentui/solid */
// The chat, as Mini holds it, drawn into the screen Mini owns.
//
// `Transcript` turns the stream's commits into entries: a reply grows one entry while it streams, and everything else
// arrives whole. `TranscriptView` lays out only the entries on screen and about a screen above and below it, so a
// resize or a long session costs what one screen does. It follows the end while you are there; scroll up and the
// entry at the top stays put while new rows arrive below.
import { MouseButton, type ColorInput, type MouseEvent, type Renderable } from "@opentui/core"
import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js"
import { Keymap } from "../context/keymap"
import { ERROR, entryBody, entryCanStream, entryDone } from "./body"
import { entryLook } from "./style"
import { activityRows, opens } from "../chat/activity"
import { ARMS, MONO_ARMS } from "./activity"
import { EntryContent, SIGNS, sameEntryGroup, separatorRows } from "./entry"
import { entrySplashLayout, paint } from "./splash"
import { monoText } from "../chat/mono"
import { ATTACHMENT_LABEL } from "../prompt/attachment"
import { todoMarker } from "../base/todo"
import { useTerminalDimensions } from "../base/dimensions"
import type { MiniTheme } from "../chat/theme"
import type { EntryBody, ScrollbackOptions, Step, StreamCommit, TurnSummary } from "../chat/types"

/** One entry of the chat. A streaming reply changes its body until it is done; everything else is fixed. */
export type Item = {
  id: number
  /** Blank rows above it. */
  gap: number
  commit: Accessor<StreamCommit>
  body: Accessor<EntryBody>
  streaming: Accessor<boolean>
  summary?: TurnSummary
  splash?: { version: string; detail?: string }
}

type Active = {
  item: Item
  content: string
  set: (commit: StreamCommit, body: EntryBody) => void
  finish: () => void
}

/** The rows one notch of the mouse wheel moves. */
const WHEEL_ROWS = 3

export class Transcript {
  readonly items: Accessor<Item[]>
  private setItems: (fn: (items: Item[]) => Item[]) => void
  private next = 0
  private tail: StreamCommit | undefined
  private rendered: { commit: StreamCommit; body?: EntryBody } | undefined
  private active: Active | undefined

  constructor(
    private options: {
      shellOutput: () => boolean
      quiet?: () => boolean
      mono: () => boolean
      markdown?: ScrollbackOptions["markdown"]
    },
  ) {
    const [items, setItems] = createSignal<Item[]>([])
    this.items = items
    this.setItems = setItems
  }

  /** The banner the chat starts with. */
  public splash(input: { version: string; detail?: string }): void {
    this.push({ gap: 0, splash: input, ...fixed({ kind: "system", source: "system", text: "", phase: "final" }) })
  }

  public append(commit: StreamCommit): void {
    // Its message has said all there is to show.
    if (commit.mentioned) return
    const same = sameEntryGroup(this.tail, commit)
    if (!same || commit.image) this.finish()
    this.tail = commit

    if (commit.summary) {
      this.push({ gap: 1, summary: commit.summary, ...fixed(commit) })
      this.rendered = { commit }
      return
    }

    const body = entryBody(commit, {
      shellOutput: this.options.shellOutput(),
      quiet: this.options.quiet?.(),
      mono: this.options.mono(),
      markdown: this.options.markdown,
    })
    if (body.type === "none") {
      if (entryDone(commit)) this.finish()
      return
    }

    if (body.type !== "structured" && body.type !== "activity" && entryCanStream(commit, body)) {
      const active = this.active
      if (!active || !sameEntryGroup(active.item.commit(), commit) || active.item.body().type !== body.type) {
        this.finish()
        this.active = this.stream(commit, body)
      }
      const current = this.active!
      current.content += body.content
      current.set(commit, { ...body, content: current.content } as EntryBody)
      if (current.content.trim()) this.rendered = { commit, body }
      if (entryDone(commit)) this.finish()
      return
    }

    if (same) this.finish()
    const gap = this.gap(commit, body)
    this.push({ gap, ...fixed(commit, staticBody(commit, body, gap)) })
    this.rendered = { commit, body }
  }

  /** Ends the reply that is streaming, so its last block is drawn as final. */
  public finish(): void {
    this.active?.finish()
    this.active = undefined
  }

  /** Forgets the chat, for another session. */
  public reset(): void {
    this.finish()
    this.tail = undefined
    this.rendered = undefined
    this.setItems(() => [])
  }

  /**
   * The blank rows a one-row tool result would get now, so a running call is drawn where its result will be. An
   * activity stands apart from whatever is above it.
   */
  public toolGap(activity = false): number {
    if (this.active?.content.trim()) return 1
    if (activity) return this.items().length > 0 ? 1 : 0
    const row: StreamCommit = { kind: "tool", source: "tool", text: "", phase: "final", partID: "live" }
    const body: EntryBody = { type: "structured", snapshot: { kind: "steps", items: [{ kind: "done", title: "" }] } }
    return this.gap(row, body)
  }

  private gap(commit: StreamCommit, body: EntryBody): number {
    if (this.rendered) return separatorRows(this.rendered.commit, commit, body, this.rendered.body)
    return this.items().length > 0 ? 1 : 0
  }

  private stream(commit: StreamCommit, body: EntryBody): Active {
    const [current, setCurrent] = createSignal({ commit, body })
    const [streaming, setStreaming] = createSignal(true)
    const item: Item = {
      id: this.next,
      gap: this.gap(commit, body),
      commit: () => current().commit,
      body: () => current().body,
      streaming,
    }
    this.push(item)
    return {
      item,
      content: "",
      set: (commit, body) => setCurrent({ commit, body }),
      finish: () => setStreaming(false),
    }
  }

  private push(item: Omit<Item, "id">): void {
    const next = { ...item, id: this.next++ }
    this.setItems((items) => [...items, next])
  }
}

function fixed(commit: StreamCommit, body?: EntryBody) {
  const value = body ?? { type: "none" as const }
  return { commit: () => commit, body: () => value, streaming: () => false }
}

// A progress row that follows a blank row drops the blank line it would start with.
function staticBody(commit: StreamCommit, body: EntryBody, gap: number): EntryBody {
  if (gap === 0 || body.type !== "text") return body
  if (commit.kind !== "tool" || commit.phase !== "progress") return body
  if (!body.content.startsWith("\n")) return body
  return { ...body, content: body.content.replace(/^\n/, "") }
}

/** The name an entry opens and closes by, or nothing when all of it shows. A running activity has the same one. */
export function openKey(item: Item): string | undefined {
  const body = item.body()
  if (body.type === "activity") return body.open || !opens(body.activity) ? undefined : body.activity.id
  if (body.type !== "structured" || body.snapshot.kind !== "steps") return
  return body.snapshot.items.some((step) => step.hidden) ? item.commit().partID : undefined
}

/** The words an entry shows, to find it by. */
export function itemText(item: Item): string {
  const body = item.body()
  if (body.type === "none") return ""
  if (body.type === "activity") {
    const { commands, looks, waits } = body.activity
    return [
      ...looks.flatMap((look) => ("input" in look.state ? Object.values(look.state.input).map(String) : [])),
      ...commands.flatMap((command) => [command.command, command.output]),
      ...(waits ?? []).map((wait) => wait.text),
    ]
      .filter(Boolean)
      .join("\n")
  }
  if (body.type !== "structured") return body.content
  const snapshot = body.snapshot
  if (snapshot.kind === "steps")
    return snapshot.items
      .map((step) => [step.title, step.note, step.diff?.patch, step.output].filter(Boolean).join("\n"))
      .join("\n")
  if (snapshot.kind === "todo") return snapshot.items.map((todo) => todo.content).join("\n")
  return snapshot.items.map((entry) => `${entry.question}\n${entry.answer}`).join("\n")
}

/**
 * The chat as plain text in its colours, for the terminal's own screen when Mini closes: there the terminal wraps and
 * keeps it like any other output. Replies print as the Markdown they were written in, tool calls as their rows.
 */
export function transcriptText(items: Item[], theme: MiniTheme, mono: boolean, width = 80): string {
  const plain = (text: string) => (mono ? monoText(text) : text)
  const muted = (text: string) => paint(plain(text), theme.block.muted, { mono })
  const step = (item: Step) => [
    (SIGNS[item.kind] ? paint(`${SIGNS[item.kind]} `, theme.block.muted, { mono }) : "") +
      paint(plain(item.title), theme.block.text, { mono }) +
      muted(
        (item.note ? `  ${item.note}` : "") +
          (item.added ? `  +${item.added}` : "") +
          (item.removed ? ` -${item.removed}` : "") +
          (item.detail && item.kind !== "failed" ? ` · ${item.detail}` : ""),
      ) +
      (item.kind === "failed" ? paint(plain(` · ${item.detail ?? "failed"}`), theme.entry.error.body, { mono }) : ""),
    // A diff prints as its counts, so the line for what was left out of it has nothing to follow.
    ...((item.diff ? undefined : item.output)?.split("\n").map((line) => muted(`  ${line}`)) ?? []),
  ]
  const rows = (item: Item): string[] => {
    if (item.splash) return []
    if (item.summary)
      return [
        paint(item.summary.agent, theme.block.text, { mono }) +
          muted(` · ${item.summary.model} · ${item.summary.duration}`),
      ]
    const commit = item.commit()
    const body = item.body()
    if (commit.compaction) return [muted(`-- ${commit.text} --`)]
    if (body.type === "none") return []
    if (body.type === "activity")
      return activityRows(body.activity, { width: width - (mono ? 4 : 0), now: Date.now() }).map((row) => {
        const arm = row.arm ? (mono ? MONO_ARMS : ARMS)[row.arm] : ""
        const colors = { text: theme.block.text, muted: theme.block.muted, error: theme.entry.error.body }
        return (
          " ".repeat(row.indent) +
          (arm ? paint(arm, colors.muted, { mono }) : "") +
          row.spans.map((span) => paint(plain(span.text), colors[span.tone], { mono })).join("")
        )
      })
    const color = entryLook(commit, theme.entry).fg
    if (body.type === "structured") {
      const snapshot = body.snapshot
      if (snapshot.kind === "steps") return snapshot.items.flatMap(step)
      if (snapshot.kind === "todo")
        return [
          muted("# Todos"),
          ...snapshot.items.map((todo) => muted(`${todoMarker(todo.status, mono)} `) + plain(todo.content)),
        ]
      return [muted("# Questions"), ...snapshot.items.flatMap((entry) => [muted(entry.question), plain(entry.answer)])]
    }
    // The label's emphasis is Mini's own, not something the model wrote.
    const said = commit.kind === "reasoning" ? body.content.replace("_Thinking:_", "Thinking:") : body.content
    const lines = said.replace(/\n+$/, "").split("\n")
    if (commit.kind === "error")
      return lines.map((line, index) =>
        index === 0
          ? paint(ERROR, theme.entry.error.body, { mono, bold: true }) +
            paint(line.slice(ERROR.length), theme.block.text, { mono, bold: true })
          : paint(line, theme.block.text, { mono }),
      )
    if (commit.kind !== "user") return lines.map((line) => paint(plain(line), color, { mono }))
    const bar = paint(mono ? "| " : "┃ ", theme.footer.categorical[0], { mono })
    return lines.map(
      (line) =>
        bar +
        line
          .split(ATTACHMENT_LABEL)
          .map((part, index) => part && paint(plain(part), color, { mono, bold: index % 2 === 1 }))
          .join(""),
    )
  }
  const text = items.flatMap((item) => {
    const lines = rows(item)
    return lines.length ? [...Array<string>(item.gap).fill(""), ...lines] : []
  })
  return text.length ? `${text.join("\n")}\n` : ""
}

/**
 * Following the end, or scrolled: entries before the `anchor` id hang from row `y`, the rest start there. The anchor is
 * a boundary, not an entry, so scrolling moves `y` and nothing changes columns; what arrives meanwhile goes below it.
 */
type Mode = { follow: true } | { follow: false; anchor: number; y: number }

/**
 * Draws the transcript. It is as tall as its entries until it fills the screen, so the prompt sits right below them.
 * `tail` goes after the last entry: the reply that is held back and the calls that are running. `keys` says whether the
 * scroll keys belong to it now.
 */
export function TranscriptView(props: {
  transcript: Transcript
  theme: Accessor<MiniTheme>
  mono: boolean
  agentColor: (agent: string | undefined) => ColorInput
  /** Rows of the screen that belong to the footer. The rest is the most this takes. */
  footer: Accessor<number>
  /** A turn is running. Until it ends the view gives no rows back, or the prompt would jump up at every result. */
  busy: Accessor<boolean>
  tail: () => JSX.Element
  keys: Accessor<boolean>
  // An entry to bring to the top of the screen, each time it is set.
  reveal?: Accessor<number | undefined>
  /** The entries that are open, by `openKey`. */
  opened: Accessor<ReadonlySet<string>>
  onOpen: (key: string) => void
  // Gives the function that opens or closes an entry, or what `tail` draws, and keeps its first row where it is.
  bindToggle?: (toggle: (key: string) => void) => void
  // Gives the function that goes to the end and follows it.
  bindEnd?: (end: () => void) => void
  /** The mouse is Mini's, so a click opens what holds more. */
  mouse: boolean
  // The key that opens the last entry that holds more.
  expand?: string
}) {
  const term = useTerminalDimensions()
  const [width, setWidth] = createSignal(0)
  const room = createMemo(() => Math.max(0, term().height - props.footer()))
  // The rows it keeps while a turn runs.
  const [kept, setKept] = createSignal(0)
  const [mode, setMode] = createSignal<Mode>({ follow: true })
  // A reply or a thought only grows, so it starts right below what is there and not above rows that a command's output
  // left empty.
  const writing = createMemo(() => props.transcript.items().at(-1)?.streaming() === true)
  createEffect(() => {
    const empty = props.transcript.items().length === 0
    if (!props.busy() || writing() || empty) setKept(0)
    // Another chat starts at its own end, also when this one was scrolled.
    if (empty) setMode({ follow: true })
  })
  const [measured, setMeasured] = createSignal(0)
  // Heights at the current width, from the last layout. Entries off screen keep theirs until the width changes.
  const heights = new Map<number, number>()
  const nodes = new Map<number, Renderable>()
  let root: Renderable | undefined
  let tailNode: Renderable | undefined
  let tailHeight = 0
  let measuring = false
  const remeasure = () => {
    if (measuring) return
    measuring = true
    queueMicrotask(() => {
      measuring = false
      setMeasured((value) => value + 1)
      // Heights that were not known when it scrolled may put it past the first entry or back at the end.
      if (!mode().follow) scroll(0)
    })
  }
  const height = (id: number) => heights.get(id)
  // Ids run on from the first entry without gaps, so an anchor id is an index.
  const boundary = (items: Item[], anchor: number) => Math.max(0, Math.min(items.length, anchor - (items[0]?.id ?? 0)))

  const view = createMemo(() => {
    measured()
    const items = props.transcript.items()
    const current = mode()
    const rows = room()
    const at = current.follow ? items.length : boundary(items, current.anchor)
    const y = current.follow ? rows : current.y
    // One screen past what shows each way, counting an entry not yet laid out as one row.
    let start = at
    for (let need = y + rows; start > 0 && need > 0;) need -= heights.get(items[--start]!.id) ?? 1
    let end = at
    for (let need = rows * 2 - y; end < items.length && need > 0;) need -= heights.get(items[end++]!.id) ?? 1
    return {
      follow: current.follow,
      y,
      above: items.slice(start, at),
      below: items.slice(at, end),
      end: end === items.length,
    }
  })

  /** Moves the chat by `delta` rows, positive to see earlier ones. */
  const scroll = (delta: number) => {
    const items = props.transcript.items()
    const rows = room()
    const current = mode()
    const sum = (list: Item[]) => list.reduce((total, item) => total + (height(item.id) ?? Infinity), 0)
    if (current.follow && (delta <= 0 || sum(items) + tailHeight <= rows)) return
    let at = current.follow ? items.length : boundary(items, current.anchor)
    let y = (current.follow ? rows : current.y) + delta
    // No higher than the first entry.
    y = Math.min(y, sum(items.slice(0, at)))
    // Far from the anchor, the entry at the top becomes it, so only about a screen each way is laid out.
    for (
      let above = height(items[at - 1]?.id ?? -1);
      y > rows * 2 && above !== undefined;
      above = height(items[at - 1]?.id ?? -1)
    ) {
      at -= 1
      y -= above
    }
    for (
      let own = height(items[at]?.id ?? -1);
      y < -rows && own !== undefined && y + own <= 0;
      own = height(items[at]?.id ?? -1)
    ) {
      at += 1
      y += own
    }
    // Rows not laid out yet have no height to scroll by: one frame moves at most to the edge of what is. An entry taller
    // than the screen is laid out whole, so it scrolls all the way through.
    y = Math.max(-Math.max(rows, height(items[at]?.id ?? -1) ?? 0), Math.min(rows * 2, y))
    // Back at the end: follow it again.
    if (y + sum(items.slice(at)) + tailHeight <= rows) return setMode({ follow: true })
    setMode({ follow: false, anchor: (items[0]?.id ?? 0) + at, y })
  }

  const toggle = (key: string) => {
    const items = props.transcript.items()
    const item = items.find((item) => openKey(item) === key)
    const node = item ? nodes.get(item.id) : tailNode
    const y = node && root ? node.y - root.y : 0
    const last = items.at(-1)
    setKept(0)
    setMode({ follow: false, anchor: item?.id ?? (last ? last.id + 1 : 0), y: y >= 0 && y < room() ? y : 0 })
    props.onOpen(key)
  }
  props.bindToggle?.(toggle)
  const end = () => setMode({ follow: true })
  props.bindEnd?.(end)

  // Fewer rows may put it past the first entry or back at the end.
  createEffect(
    on(room, () => {
      if (!mode().follow) queueMicrotask(() => scroll(0))
    }),
  )

  const top = () => {
    const first = props.transcript.items()[0]
    if (!first) return
    setMode({ follow: false, anchor: first.id, y: 0 })
    scroll(0)
  }

  createEffect(
    on(
      () => props.reveal?.(),
      (id) => {
        if (id === undefined) return
        setMode({ follow: false, anchor: id, y: 0 })
        scroll(0)
      },
      { defer: true },
    ),
  )

  Keymap.createLayer(() => ({
    enabled: props.keys(),
    commands: [
      { id: "session.page.up", title: "Scroll up a page", group: "Session", run: () => scroll(room() - 2) },
      { id: "session.page.down", title: "Scroll down a page", group: "Session", run: () => scroll(2 - room()) },
      {
        id: "session.half.page.up",
        title: "Scroll up half a page",
        group: "Session",
        run: () => scroll(Math.floor(room() / 2)),
      },
      {
        id: "session.half.page.down",
        title: "Scroll down half a page",
        group: "Session",
        run: () => scroll(-Math.floor(room() / 2)),
      },
      { id: "session.line.up", title: "Scroll up a line", group: "Session", run: () => scroll(1) },
      { id: "session.line.down", title: "Scroll down a line", group: "Session", run: () => scroll(-1) },
      { id: "session.first", title: "Go to the start", group: "Session", run: top },
      { id: "session.last", title: "Go to the end", group: "Session", run: end },
    ],
  }))

  // Scrolled up, what arrives is out of sight, and the chat would only seem to have gone quiet.
  const failed = () =>
    props.transcript
      .items()
      .findLast((item) => !item.summary)
      ?.commit().kind === "error"
  // The last entry when it stopped following the end.
  const seen = createMemo<number | undefined>((id) =>
    mode().follow ? undefined : (id ?? untrack(props.transcript.items).at(-1)?.id),
  )
  const news = () => (props.transcript.items().at(-1)?.id ?? 0) > (seen() ?? 0)

  const entry = (item: Item) => (
    <box
      width="100%"
      flexShrink={0}
      flexDirection="column"
      paddingTop={item.gap}
      ref={(node: Renderable) => {
        nodes.set(item.id, node)
        onCleanup(() => nodes.get(item.id) === node && nodes.delete(item.id))
      }}
      onSizeChange={function () {
        if (heights.get(item.id) === this.height) return
        heights.set(item.id, this.height)
        remeasure()
      }}
    >
      <Entry
        item={item}
        theme={props.theme}
        mono={props.mono}
        agentColor={props.agentColor}
        width={width() || undefined}
        expand={props.expand}
        open={props.opened().has(openKey(item) ?? "")}
        onToggle={
          props.mouse && item.body().type === "activity" && openKey(item) ? () => toggle(openKey(item)!) : undefined
        }
      />
    </box>
  )

  const tail = () => (
    <box
      width="100%"
      flexShrink={0}
      flexDirection="column"
      ref={(node: Renderable) => (tailNode = node)}
      onSizeChange={function () {
        tailHeight = this.height
        // What opened or closed in it may put the end back on screen.
        if (!mode().follow) remeasure()
      }}
    >
      {(() => {
        onCleanup(() => {
          if (tailNode?.isDestroyed) tailNode = undefined
        })
        return null
      })()}
      {props.tail()}
    </box>
  )

  return (
    <box
      width="100%"
      flexShrink={1}
      minHeight={0}
      overflow="hidden"
      position="relative"
      flexDirection="column"
      justifyContent={view().follow ? "flex-end" : "flex-start"}
      ref={(node: Renderable) => (root = node)}
      onSizeChange={function () {
        if (width() === this.width) return
        heights.clear()
        setKept(0)
        setWidth(this.width)
      }}
      onMouseScroll={(event: MouseEvent) => {
        const direction = event.scroll?.direction
        if (direction === "up") scroll(WHEEL_ROWS)
        if (direction === "down") scroll(-WHEEL_ROWS)
      }}
    >
      {/* Following, the chat is as tall as its entries, and what does not fit is cut at the top. Scrolled, the entries
          above the anchor hang from its row, and the ones below it start there. */}
      <box width="100%" flexShrink={0} height={view().follow ? "auto" : 0} marginTop={view().follow ? 0 : view().y}>
        <box
          position={view().follow ? "relative" : "absolute"}
          left={0}
          bottom={0}
          width="100%"
          minHeight={view().follow ? Math.min(kept(), room()) : 0}
          flexDirection="column"
        >
          <box
            width="100%"
            flexShrink={0}
            flexDirection="column"
            onSizeChange={function () {
              if (props.busy() && view().follow) setKept((rows) => Math.max(rows, this.height))
            }}
          >
            <For each={view().above}>{entry}</For>
            <Show when={view().follow}>{tail()}</Show>
          </box>
        </box>
      </box>
      <Show when={!view().follow}>
        <box width="100%" flexShrink={0} flexDirection="column">
          <For each={view().below}>{entry}</For>
          <Show when={view().end}>{tail()}</Show>
        </box>
        <Below
          theme={props.theme}
          mono={props.mono}
          failed={failed()}
          news={news()}
          onClick={props.mouse ? end : undefined}
        />
      </Show>
    </box>
  )
}

/** The corner that says there is more below, something new since you scrolled up, or an error. A click goes there. */
function Below(props: {
  theme: Accessor<MiniTheme>
  mono: boolean
  failed: boolean
  news: boolean
  onClick?: () => void
}) {
  const [lit, setLit] = createSignal(false)
  // As in `ActivityView`: letting go of the same character is a click, and a drag that ends here is not.
  let pressed: { x: number; y: number } | undefined
  const color = () => {
    if (lit()) return props.theme().block.text
    if (props.failed) return props.theme().entry.error.body
    return props.news ? props.theme().block.text : props.theme().block.muted
  }
  return (
    <box
      position="absolute"
      right={0}
      bottom={0}
      paddingLeft={1}
      backgroundColor={props.theme().background}
      onMouseOver={() => setLit(!!props.onClick)}
      onMouseOut={() => setLit(false)}
      onMouseDown={(event: MouseEvent) => {
        pressed = event.button === MouseButton.LEFT ? { x: event.x, y: event.y } : undefined
      }}
      onMouseUp={(event: MouseEvent) => {
        if (pressed?.x === event.x && pressed.y === event.y) props.onClick?.()
        pressed = undefined
      }}
    >
      <text fg={color()} wrapMode="none">
        {`${props.mono ? "v" : "↓"} ${props.failed ? "error" : props.news ? "new messages" : "more"} below`}
      </text>
    </box>
  )
}

/** One entry as it looks: its banner, summary or content, without the blank rows above it. */
export function Entry(props: {
  item: Item
  theme: Accessor<MiniTheme>
  mono: boolean
  agentColor: (agent: string | undefined) => ColorInput
  /** Columns to draw in, when they are not the terminal's. */
  width?: number
  // The key that opens an entry in full, named where rows were left out.
  expand?: string
  /** Nothing of it is left out. */
  open?: boolean
  onToggle?: () => void
}) {
  const item = props.item
  const body = createMemo(() =>
    props.open ? entryBody(item.commit(), { shellOutput: true, mono: props.mono }) : item.body(),
  )
  return (
    <Switch
      fallback={
        <EntryContent
          commit={item.commit()}
          body={body()}
          streaming={item.streaming()}
          theme={props.theme()}
          opts={{ mono: props.mono, agentColor: props.agentColor, width: props.width, expand: props.expand }}
          onToggle={props.onToggle}
        />
      }
    >
      <Match when={item.splash}>{(splash) => <Splash {...splash()} theme={props.theme} mono={props.mono} />}</Match>
      <Match when={item.summary}>{(summary) => <Summary {...summary()} theme={props.theme} mono={props.mono} />}</Match>
    </Switch>
  )
}

function Splash(props: { version: string; detail?: string; theme: Accessor<MiniTheme>; mono: boolean }) {
  let width = 0
  const [columns, setColumns] = createSignal(0)
  const layout = createMemo(() => entrySplashLayout({ ...props, width: Math.max(1, columns()) }))
  return (
    <box
      width="100%"
      height={2}
      paddingTop={1}
      onSizeChange={function () {
        if (width === this.width) return
        width = this.width
        setColumns(this.width)
      }}
    >
      <text wrapMode="none" fg={props.theme().splash.right}>
        {layout().label}
        <span style={{ fg: props.theme().splash.left }}>{layout().metadata}</span>
      </text>
    </box>
  )
}

function Summary(props: TurnSummary & { theme: Accessor<MiniTheme>; mono: boolean }) {
  const dot = () => (props.mono ? "-" : "·")
  return (
    <box width="100%" height={1}>
      <text wrapMode="none" truncate>
        <span style={{ fg: props.theme().block.text }}>{props.agent}</span>
        <span style={{ fg: props.theme().block.muted }}>
          {" "}
          {dot()} {props.model} {dot()} {props.duration}
        </span>
      </text>
    </box>
  )
}
