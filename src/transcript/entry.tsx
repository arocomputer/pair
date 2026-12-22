// How one transcript entry looks, and the blank lines between entries.
import { useRenderer } from "@opentui/solid"
import { MarkdownRenderable, TextAttributes, type Renderable, type SyntaxStyle } from "@opentui/core"
import { For, Match, Switch, createMemo, onCleanup } from "solid-js"
import { entryBody } from "./body"
import { monoMarkdownRenderable, monoMarkdownTableOptions, monoText } from "../chat/mono"
import { entryColor, entryLook, entrySyntax } from "./style"
import stringWidth from "string-width"
import { Locale } from "../base/locale"
import { toolFiletype } from "../chat/tool"
import { activityRows, counted, hiddenSpans } from "../chat/activity"
import { ActivityView, Spans } from "./activity"
import { THEME_DARK, type MiniTheme } from "../chat/theme"
import type { EntryLayout, EntryBody, ScrollbackOptions, Step, StreamCommit } from "../chat/types"
import { ATTACHMENT_LABEL } from "../prompt/attachment"
import { todoMarker } from "../base/todo"
import { PatchDiff } from "../component/patch"
import { EmptyBorder } from "../ui/border"

// A mark is there only when it says something: the square a call ran with, green when its command passed and muted
// when there is no result to tell; a cross for a failure; a sign for a change. Reads and searches get none, only room.
export const MARKS: Record<Step["mark"], string> = {
  running: "▪",
  done: "▪",
  passed: "▪",
  failed: "✗",
  note: " ",
  created: "+",
  changed: "~",
  deleted: "-",
}
export const MONO_MARKS = { ...MARKS, running: "*", done: "*", passed: "*", failed: "!" }

export function entryGroupKey(commit: StreamCommit): string | undefined {
  if (!commit.partID) {
    return undefined
  }

  const part = `${commit.messageID ?? ""}\u0000${commit.partID}`
  if (commit.kind === "tool" && commit.phase === "final") {
    return `tool:${part}:final`
  }

  return `${commit.kind}:${part}`
}

export function sameEntryGroup(left: StreamCommit | undefined, right: StreamCommit): boolean {
  if (!left) {
    return false
  }

  const current = entryGroupKey(left)
  const next = entryGroupKey(right)
  return Boolean(current && next && current === next)
}

function entryLayout(commit: StreamCommit, body: EntryBody = entryBody(commit)): EntryLayout {
  if (commit.image) return "block"
  if (commit.kind === "tool") {
    // Rows of one line stay together; a failure or anything with lines below it stands apart.
    if (body.type === "activity") return "block"
    if (body.type === "structured")
      return body.snapshot.kind === "steps" &&
        body.snapshot.items.every((step) => step.mark !== "failed" && !step.output && !step.diff) &&
        !commit.edited
        ? "inline"
        : "block"

    if (commit.phase === "progress" && body.type === "text" && body.content.includes("\n")) return "block"

    return "inline"
  }

  return "block"
}

export function separatorRows(
  prev: StreamCommit | undefined,
  next: StreamCommit,
  body: EntryBody = entryBody(next),
  above?: EntryBody,
): number {
  if (!prev || sameEntryGroup(prev, next)) {
    return 0
  }

  // The line beside a sent message runs on through its images.
  if (prev.kind === "user" && next.kind === "user" && prev.messageID && prev.messageID === next.messageID) {
    return 0
  }

  if (entryLayout(prev, above) === "inline" && entryLayout(next, body) === "inline") {
    return 0
  }

  return 1
}

/** The line beside a sent message: the prompt's own, in the colour of the agent the message went to. */
export function userLine(commit: StreamCommit, theme: MiniTheme, opts?: ScrollbackOptions) {
  return {
    border: ["left" as const],
    borderColor: opts?.agentColor?.(commit.agent) ?? theme.footer.categorical[0]!,
    customBorderChars: { ...EmptyBorder, vertical: opts?.mono ? "|" : "┃" },
    paddingLeft: 1,
  }
}

export function EntryContent(props: {
  commit: StreamCommit
  body?: EntryBody
  /** Still growing; otherwise a progress commit counts as growing. */
  streaming?: boolean
  theme?: MiniTheme
  opts?: ScrollbackOptions
  // Opens or closes the entry, when the pointer can.
  onToggle?: () => void
}) {
  const renderer = useRenderer()
  const borrowers: Renderable[] = []
  let fallback: SyntaxStyle | undefined
  const theme = createMemo(() => props.theme ?? THEME_DARK)
  const body = createMemo(() => props.body ?? entryBody(props.commit, props.opts))
  const style = createMemo(() => entryLook(props.commit, theme().entry))
  const syntax = () => theme().block.syntax ?? (fallback ??= entrySyntax(THEME_DARK, renderer.nativeScene))
  onCleanup(() => {
    if (!fallback) return
    // Solid defers removed-node destruction; release borrowers before their fallback style.
    borrowers.forEach((node) => node.destroyRecursively())
    fallback.destroy()
  })
  const color = createMemo(() => entryColor(props.commit, theme()))
  const streaming = createMemo(() => props.streaming ?? props.commit.phase === "progress")
  const text = createMemo(() => {
    const next = body()
    return next.type === "text" ? next : undefined
  })
  const code = createMemo(() => {
    const next = body()
    return next.type === "code" ? next : undefined
  })
  const structured = createMemo(() => {
    const next = body()
    return next.type === "structured" ? next.snapshot : undefined
  })
  const markdown = createMemo(() => {
    const next = body()
    return next.type === "markdown" ? next : undefined
  })
  const activity = createMemo(() => {
    const next = body()
    return next.type === "activity" ? next : undefined
  })
  const steps = createMemo(() => {
    const next = structured()
    return next?.kind === "steps" ? next.items : undefined
  })
  const todo_snapshot = createMemo(() => {
    const next = structured()
    return next?.kind === "todo" ? next : undefined
  })
  const mono = () => props.opts?.mono === true
  const plain = (value: string) => (mono() ? monoText(value) : value)
  const markColor = (mark: Step["mark"]) => {
    if (mark === "failed") return theme().entry.error.body
    if (mark === "passed" || mark === "created") return theme().block.success
    if (mark === "deleted") return theme().block.diffHighlightRemoved
    if (mark === "changed") return theme().block.text
    if (mark === "running") return theme().footer.categorical[0]!
    return theme().block.muted
  }
  const stepView = (step: Step) => {
    const mark = `${(mono() ? MONO_MARKS : MARKS)[step.mark]} `
    const width = props.opts?.width ?? renderer.width
    // A reason that would squeeze out the name goes below it.
    const below = step.detail !== undefined && stringWidth(step.detail) > width / 2
    const note = step.note ? `  ${step.note}` : ""
    const added = step.added ? `  +${step.added}` : ""
    const removed = step.removed ? `${added ? " " : "  "}-${step.removed}` : ""
    const detail = step.detail && !below ? plain(` · ${step.detail}`) : ""
    const room = width - stringWidth(mark + note + added + removed + detail)
    const title =
      step.wrap || stringWidth(step.title) <= room
        ? plain(step.title)
        : plain(Locale.truncateWidth(step.title, Math.max(8, room - (mono() ? 2 : 0))))
    return (
      <box width="100%" flexDirection="column">
        <box width="100%" flexDirection="row">
          <text flexShrink={0} fg={markColor(step.mark)}>
            {mark}
          </text>
          <text
            flexShrink={1}
            wrapMode={step.wrap ? "word" : "none"}
            fg={step.mark === "note" ? theme().block.muted : theme().block.text}
          >
            {step.mark === "note" ? (
              <Spans spans={counted(title)} theme={theme().block} error={theme().entry.error.body} mono={mono()} />
            ) : (
              title
            )}
            <span style={{ fg: theme().block.muted }}>{note}</span>
            <span style={{ fg: theme().block.diffHighlightAdded }}>{added}</span>
            <span style={{ fg: theme().block.diffHighlightRemoved }}>{removed}</span>
            <span style={{ fg: theme().block.muted }}>{detail}</span>
          </text>
        </box>
        {below ? (
          <box width="100%" paddingLeft={2}>
            <text width="100%" wrapMode="word" fg={theme().block.muted}>
              {plain(step.detail!)}
            </text>
          </box>
        ) : null}
        {step.diff ? (
          <box ref={(node: Renderable) => borrowers.push(node)} width="100%" paddingLeft={1}>
            <PatchDiff
              diff={step.diff.patch}
              hunkFg={theme().block.diffLineNumber}
              view="unified"
              filetype={toolFiletype(step.diff.file)}
              syntaxStyle={syntax()}
              showLineNumbers={true}
              width="100%"
              wrapMode="word"
              fg={theme().block.text}
              addedBg={theme().block.diffAddedBg}
              removedBg={theme().block.diffRemovedBg}
              contextBg={theme().block.diffContextBg}
              addedSignColor={theme().block.diffHighlightAdded}
              removedSignColor={theme().block.diffHighlightRemoved}
              lineNumberFg={theme().block.diffLineNumber}
              lineNumberBg={theme().block.diffContextBg}
              addedLineNumberBg={theme().block.diffAddedLineNumberBg}
              removedLineNumberBg={theme().block.diffRemovedLineNumberBg}
            />
          </box>
        ) : null}
        {step.hidden ? (
          <box width="100%" paddingLeft={2}>
            <text wrapMode="none">
              <Spans
                spans={hiddenSpans(step.hidden, "below", props.opts?.expand)}
                theme={theme().block}
                error={theme().entry.error.body}
                mono={mono()}
              />
            </text>
          </box>
        ) : null}
        {step.output ? (
          <box width="100%" paddingLeft={2}>
            <text width="100%" wrapMode="word" fg={theme().block.muted}>
              {plain(step.output)}
            </text>
          </box>
        ) : null}
      </box>
    )
  }
  const todoColor = (status: string) => {
    if (status === "in_progress") return theme().block.warning
    if (status === "cancelled") return theme().block.faint
    return theme().block.muted
  }
  const question_snapshot = createMemo(() => {
    const next = structured()
    return next?.kind === "question" ? next : undefined
  })

  return (
    <Switch fallback={null}>
      <Match when={props.commit.compaction}>
        <box width="100%" flexDirection="row" alignItems="center">
          <box border={["top"]} borderColor={theme().block.muted} flexGrow={1} />
          <box paddingLeft={1} paddingRight={1}>
            <text fg={theme().block.muted}>{props.commit.text}</text>
          </box>
          <box border={["top"]} borderColor={theme().block.muted} flexGrow={1} />
        </box>
      </Match>
      <Match when={props.commit.kind === "user" && text()}>
        {(body) => (
          <box width="100%" {...userLine(props.commit, theme(), props.opts)}>
            <text width="100%" wrapMode="word" fg={style().fg} attributes={style().attrs}>
              {body()
                .content.split(ATTACHMENT_LABEL)
                .map((part, index) => (index % 2 === 1 ? <b>{part}</b> : part))}
            </text>
          </box>
        )}
      </Match>
      <Match when={text()}>
        <text width="100%" wrapMode="word" fg={style().fg} attributes={style().attrs}>
          {text()!.content}
        </text>
      </Match>
      <Match when={code()}>
        <code
          ref={(node: Renderable) => borrowers.push(node)}
          width="100%"
          wrapMode="word"
          filetype={code()!.filetype}
          streaming={streaming()}
          syntaxStyle={syntax()}
          content={code()!.content}
          fg={color()}
        />
      </Match>
      <Match when={activity()}>
        {(shown) => (
          <ActivityView
            rows={activityRows(shown().activity, {
              // Mono's three dots are wider than the one sign they replace.
              width: (props.opts?.width ?? renderer.width) - (mono() ? 4 : 0),
              now: Date.now(),
              open: shown().open,
              expand: props.onToggle ? undefined : props.opts?.expand,
            })}
            theme={theme()}
            mono={mono()}
            open={shown().open}
            onToggle={props.onToggle}
          />
        )}
      </Match>
      <Match when={steps()}>
        {(items) => (
          <box width="100%" flexDirection="column" gap={items().some((step) => step.diff) ? 1 : 0}>
            {items().map((step) => stepView(step))}
          </box>
        )}
      </Match>
      <Match when={todo_snapshot()}>
        <box width="100%" flexDirection="column" gap={1}>
          <text width="100%" wrapMode="word" fg={theme().block.muted}>
            # Todos
          </text>
          <box width="100%" flexDirection="column" gap={0}>
            {todo_snapshot()!.items.map((item) => (
              <box width="100%" flexDirection="row" gap={0}>
                <text flexShrink={0} fg={todoColor(item.status)}>
                  {todoMarker(item.status, props.opts?.mono === true)}{" "}
                </text>
                <text
                  flexGrow={1}
                  flexShrink={1}
                  minWidth={0}
                  wrapMode="word"
                  fg={todoColor(item.status)}
                  attributes={item.status === "cancelled" ? TextAttributes.STRIKETHROUGH : undefined}
                >
                  {item.content}
                </text>
              </box>
            ))}
          </box>
        </box>
      </Match>
      <Match when={question_snapshot()}>
        <box width="100%" flexDirection="column" gap={1}>
          <text width="100%" wrapMode="word" fg={theme().block.muted}>
            # Questions
          </text>
          <box width="100%" flexDirection="column" gap={1}>
            {question_snapshot()!.items.map((item) => (
              <box width="100%" flexDirection="column" gap={0}>
                <text width="100%" wrapMode="word" fg={theme().block.muted}>
                  {item.question}
                </text>
                <text width="100%" wrapMode="word" fg={theme().block.text}>
                  {item.answer}
                </text>
              </box>
            ))}
          </box>
        </box>
      </Match>
      <Match when={markdown()}>
        {/* Mono hooks mutate renderables, so toggling needs a fresh Markdown leaf. */}
        <For each={[props.opts?.mono === true]}>
          {(mono) => (
            <markdown
              ref={(renderable: MarkdownRenderable) => {
                borrowers.push(renderable)
                if (mono) monoMarkdownRenderable(renderable)
              }}
              width="100%"
              syntaxStyle={syntax()}
              streaming={streaming()}
              content={markdown()!.content}
              fg={color()}
              tableOptions={mono ? monoMarkdownTableOptions : { style: "columns", widthMode: "content" }}
            />
          )}
        </For>
      </Match>
    </Switch>
  )
}
