/** @jsxImportSource @opentui/solid */
// The chat, as Mini holds it, drawn into the screen Mini owns.
//
// `Transcript` turns the stream's commits into entries: a reply grows one entry while it streams, and everything else
// arrives whole. `TranscriptView` lays out only the entries on screen and about a screen above and below it, so a
// resize or a long session costs what one screen does. It follows the end while you are there; scroll up and the
// entry at the top stays put while new rows arrive below.
import { MouseButton, type ColorInput, type ImageRenderable, type MouseEvent, type Renderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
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
  onMount,
  type Accessor,
  type JSX,
} from "solid-js"
import { Keymap } from "../context/keymap"
import { entryBody, entryCanStream, entryDone } from "./body"
import { entryLook } from "./style"
import { activityRows, opens } from "../chat/activity"
import { ARMS, MONO_ARMS } from "./activity"
import { EntryContent, MARKS, MONO_MARKS, sameEntryGroup, separatorRows, userLine } from "./entry"
import { entrySplashLayout, paint } from "./splash"
import { monoText } from "../chat/mono"
import { todoMarker } from "../base/todo"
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
      /** Images are drawn, not only named. */
      imagePreview?: boolean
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
    if (commit.mentioned && !this.options.imagePreview) return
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
    const body: EntryBody = { type: "structured", snapshot: { kind: "steps", items: [{ mark: "done", title: "" }] } }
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
    const { commands, looks, thought } = body.activity
    return [
      thought?.text,
      ...looks.flatMap((look) => ("input" in look.state ? Object.values(look.state.input).map(String) : [])),
      ...commands.flatMap((command) => [command.command, command.output]),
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
    paint((mono ? MONO_MARKS : MARKS)[item.mark], item.mark === "failed" ? theme.entry.error.body : theme.block.muted, {
      mono,
    }) +
      " " +
      paint(plain(item.title), theme.block.text, { mono }) +
      muted(
        (item.note ? `  ${item.note}` : "") +
          (item.added ? `  +${item.added}` : "") +
          (item.removed ? ` -${item.removed}` : "") +
          (item.detail ? ` · ${item.detail}` : ""),
      ),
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
        const failed = row.mark === "failed"
        const mark = !row.mark ? "" : mono ? (failed ? "! " : "* ") : "● "
        const arm = row.arm ? (mono ? MONO_ARMS : ARMS)[row.arm] : ""
        const tones = { text: theme.block.text, muted: theme.block.muted, error: theme.entry.error.body }
        return (
          " ".repeat(row.indent) +
          (mark ? paint(mark, failed ? tones.error : tones.muted, { mono }) : "") +
          (arm ? paint(arm, tones.muted, { mono }) : "") +
          row.spans.map((span) => paint(plain(span.text), tones[span.tone], { mono })).join("")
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
    const lines = body.content.replace(/\n+$/, "").split("\n")
    if (commit.kind !== "user") return lines.map((line) => paint(plain(line), color, { mono }))
    const bar = paint(mono ? "| " : "┃ ", theme.footer.categorical[0], { mono })
    return lines.map((line) => bar + paint(plain(line), color, { mono }))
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
 * Draws the transcript into the rows it is given. `tail` goes after the last entry: the reply that is held back and the
 * calls that are running. `keys` says whether the scroll keys belong to it now. A drag that selects text copies it.
 */
export function TranscriptView(props: {
  transcript: Transcript
  theme: Accessor<MiniTheme>
  mono: boolean
  agentColor: (agent: string | undefined) => ColorInput
  // Sent and shown images are drawn, not only named.
  imagePreview: boolean
  tail: () => JSX.Element
  keys: Accessor<boolean>
  onSelect: () => void
  // An entry to bring to the top of the screen, each time it is set.
  reveal?: Accessor<number | undefined>
  /** The entries that are open, by `openKey`. */
  opened: Accessor<ReadonlySet<string>>
  onOpen: (key: string) => void
  // Gives the function that opens or closes an entry, or what `tail` draws, and keeps its first row where it is.
  bindToggle?: (toggle: (key: string) => void) => void
  /** The mouse is Mini's, so a click opens what holds more. */
  mouse: boolean
  // The key that opens the last entry that holds more.
  expand?: string
}) {
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  const [mode, setMode] = createSignal<Mode>({ follow: true })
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
    const rows = size().height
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
    const rows = size().height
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
    // Rows not laid out yet have no height to scroll by: one frame moves at most to the edge of what is.
    y = Math.max(-rows, Math.min(rows * 2, y))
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
    setMode({ follow: false, anchor: item?.id ?? (last ? last.id + 1 : 0), y: y >= 0 && y < size().height ? y : 0 })
    props.onOpen(key)
  }
  props.bindToggle?.(toggle)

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
      { id: "session.page.up", title: "Scroll up a page", group: "Session", run: () => scroll(size().height - 2) },
      { id: "session.page.down", title: "Scroll down a page", group: "Session", run: () => scroll(2 - size().height) },
      {
        id: "session.half.page.up",
        title: "Scroll up half a page",
        group: "Session",
        run: () => scroll(Math.floor(size().height / 2)),
      },
      {
        id: "session.half.page.down",
        title: "Scroll down half a page",
        group: "Session",
        run: () => scroll(-Math.floor(size().height / 2)),
      },
      { id: "session.line.up", title: "Scroll up a line", group: "Session", run: () => scroll(1) },
      { id: "session.line.down", title: "Scroll down a line", group: "Session", run: () => scroll(-1) },
      { id: "session.first", title: "Go to the start", group: "Session", run: top },
      { id: "session.last", title: "Go to the end", group: "Session", run: () => setMode({ follow: true }) },
    ],
  }))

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
        imagePreview={props.imagePreview}
        rows={() => Math.max(1, Math.floor(size().height / 2))}
        width={size().width || undefined}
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
      flexGrow={1}
      flexShrink={1}
      minHeight={0}
      overflow="hidden"
      position="relative"
      ref={(node: Renderable) => (root = node)}
      onSizeChange={function () {
        const previous = size()
        if (previous.width !== this.width) heights.clear()
        setSize({ width: this.width, height: this.height })
        if (!mode().follow) queueMicrotask(() => scroll(0))
      }}
      onMouseScroll={(event: MouseEvent) => {
        const direction = event.scroll?.direction
        if (direction === "up") scroll(WHEEL_ROWS)
        if (direction === "down") scroll(-WHEEL_ROWS)
      }}
      onMouseUp={(event: MouseEvent) => {
        if (event.button === MouseButton.LEFT && event.isDragging) props.onSelect()
      }}
    >
      {/* Entries above the anchor hang from it; when following, the anchor is the bottom row. A short chat starts at the top. */}
      <box
        position="absolute"
        left={0}
        width="100%"
        bottom={size().height - view().y}
        minHeight={view().follow ? size().height : 0}
        flexDirection="column"
      >
        <For each={view().above}>{entry}</For>
        <Show when={view().follow}>{tail()}</Show>
      </box>
      <Show when={!view().follow}>
        <box position="absolute" left={0} width="100%" top={view().y} flexDirection="column">
          <For each={view().below}>{entry}</For>
          <Show when={view().end}>{tail()}</Show>
        </box>
        <box position="absolute" right={0} bottom={0} paddingLeft={1} backgroundColor={props.theme().background}>
          <text fg={props.theme().block.muted} wrapMode="none">
            {props.mono ? "v more below" : "↓ more below"}
          </text>
        </box>
      </Show>
    </box>
  )
}

/** One entry as it looks: its banner, summary, picture or content, without the blank rows above it. */
export function Entry(props: {
  item: Item
  theme: Accessor<MiniTheme>
  mono: boolean
  agentColor: (agent: string | undefined) => ColorInput
  imagePreview: boolean
  /** The most rows a picture takes. */
  rows: () => number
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
      <Match when={props.imagePreview && !props.mono && item.commit().image}>
        {(source) => (
          <Picture
            source={source()}
            commit={item.commit()}
            body={item.body()}
            theme={props.theme}
            agentColor={props.agentColor}
            rows={props.rows}
          />
        )}
      </Match>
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

/**
 * An image with its caption above it, fitted to the width and to `rows`, and never enlarged past its own pixels. A sent
 * one stands inside the line of its message. One that cannot be decoded says so under its caption.
 */
function Picture(props: {
  source: string
  commit: StreamCommit
  body: EntryBody
  theme: Accessor<MiniTheme>
  agentColor: (agent: string | undefined) => ColorInput
  rows: Accessor<number>
}) {
  const renderer = useRenderer()
  let image: ImageRenderable | undefined
  let width = 0
  const [size, setSize] = createSignal<{ width: number; height: number }>()
  const [failed, setFailed] = createSignal(false)
  const fit = () => {
    const native = image?.image
    if (!image || !native) return
    const cells = renderer.resolution
    const fitted = image.getFittedSize(
      Math.min(
        width,
        cells?.width ? Math.max(1, Math.floor((native.width * renderer.terminalWidth) / cells.width)) : Infinity,
      ),
      Math.min(
        props.rows(),
        cells?.height ? Math.max(1, Math.floor((native.height * renderer.terminalHeight) / cells.height)) : Infinity,
      ),
      image.cellAspectRatio,
    )
    setSize(fitted.width > 0 && fitted.height > 0 ? fitted : undefined)
  }
  onMount(() => {
    void image?.loadPromise?.then(() => {
      if (image?.image) return fit()
      setFailed(true)
    })
  })
  const style = () => entryLook(props.commit, props.theme().entry)
  const caption = () => (props.body.type === "text" ? props.body.content : "") + (failed() ? "\nNo preview" : "")
  return (
    <box
      width="100%"
      flexDirection="column"
      {...(props.commit.kind === "user" ? userLine(props.commit, props.theme(), { agentColor: props.agentColor }) : {})}
      onSizeChange={function () {
        const inner = Math.max(1, this.width - (props.commit.kind === "user" ? 2 : 0))
        if (inner === width) return
        width = inner
        fit()
      }}
    >
      <text width="100%" wrapMode="word" fg={style().fg} attributes={style().attrs}>
        {caption()}
      </text>
      <image
        ref={(node: ImageRenderable) => (image = node)}
        source={props.source}
        fit="fit"
        alignSelf="flex-start"
        flexShrink={0}
        visible={size() !== undefined}
        width={size()?.width ?? 0}
        height={size()?.height ?? 0}
      />
    </box>
  )
}
