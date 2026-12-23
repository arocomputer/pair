// How one transcript entry looks, and the blank lines between entries.
import { useRenderer } from "@opentui/solid"
import { MarkdownRenderable, TextAttributes, type Renderable, type SyntaxStyle } from "@opentui/core"
import { For, Match, Switch, createMemo, onCleanup } from "solid-js"
import { ERROR, entryBody } from "./body"
import { monoMarkdownRenderable, monoMarkdownTableOptions, monoText } from "../chat/mono"
import { entryColor, entryLook, entrySyntax, thinkingSyntax } from "./style"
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

/** What became of a file. Nothing else has a sign before it. */
export const SIGNS: Partial<Record<Step["kind"], string>> = { created: "+", changed: "~", deleted: "-" }

/** Text with its web addresses apart, so a click opens them. Punctuation after one is not part of it. */
function linked(text: string): { text: string; link?: string }[] {
  return text
    .split(/(https?:\/\/[^\s<>"'`]*[^\s<>"'`),.;:!?\]])/)
    .map((part, index) => (index % 2 ? { text: part, link: part } : { text: part }))
}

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
        body.snapshot.items.every((step) => step.kind !== "failed" && !step.output && !step.diff) &&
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
function userLine(commit: StreamCommit, theme: MiniTheme, opts?: ScrollbackOptions) {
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
  // The styles made for this entry alone.
  const own: SyntaxStyle[] = []
  const make = (style: SyntaxStyle) => {
    own.push(style)
    return style
  }
  let fallback: SyntaxStyle | undefined
  const theme = createMemo(() => props.theme ?? THEME_DARK)
  const body = createMemo(() => props.body ?? entryBody(props.commit, props.opts))
  const style = createMemo(() => entryLook(props.commit, theme().entry))
  const thinking = createMemo(() => {
    const syntax = theme().block.syntax
    if (props.commit.kind !== "reasoning" || !syntax) return undefined
    return make(thinkingSyntax(theme(), renderer.nativeScene))
  })
  const syntax = () =>
    thinking() ?? theme().block.syntax ?? (fallback ??= make(entrySyntax(THEME_DARK, renderer.nativeScene)))
  onCleanup(() => {
    if (own.length === 0) return
    // Solid defers removed-node destruction; release borrowers before their styles.
    borrowers.forEach((node) => node.destroyRecursively())
    own.forEach((style) => style.destroy())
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
  const signColor = (kind: Step["kind"]) => {
    if (kind === "created") return theme().block.success
    if (kind === "deleted") return theme().block.diffHighlightRemoved
    return theme().block.text
  }
  const stepView = (step: Step) => {
    const sign = SIGNS[step.kind] ? `${SIGNS[step.kind]} ` : ""
    // Red says that it failed, in its reason when it gives one.
    const told = step.kind === "failed" ? theme().entry.error.body : theme().block.muted
    const width = props.opts?.width ?? renderer.width
    // A reason that would squeeze out the name goes below it.
    const below = step.detail !== undefined && stringWidth(step.detail) > width / 2
    const note = step.note ? `  ${step.note}` : ""
    const added = step.added ? `  +${step.added}` : ""
    const removed = step.removed ? `${added ? " " : "  "}-${step.removed}` : ""
    const reason = step.detail ?? (step.kind === "failed" && step.output ? "failed" : undefined)
    const detail = reason && !below ? plain(` · ${reason}`) : ""
    const room = width - stringWidth(sign + note + added + removed + detail)
    const title =
      step.wrap || stringWidth(plain(step.title)) <= room
        ? plain(step.title)
        : plain(Locale.truncateWidth(step.title, Math.max(8, room - (mono() ? 2 : 0))))
    return (
      <box width="100%" flexDirection="column">
        <box width="100%" flexDirection="row">
          {sign ? (
            <text flexShrink={0} fg={signColor(step.kind)}>
              {sign}
            </text>
          ) : null}
          <text
            flexShrink={1}
            wrapMode={step.wrap ? "word" : "none"}
            fg={
              step.kind === "note" ? theme().block.muted : step.kind === "failed" && !reason ? told : theme().block.text
            }
          >
            {step.kind === "note" ? (
              <Spans spans={counted(title)} theme={theme().block} error={theme().entry.error.body} mono={mono()} />
            ) : (
              title
            )}
            <span style={{ fg: theme().block.muted }}>{note}</span>
            <span style={{ fg: theme().block.diffHighlightAdded }}>{added}</span>
            <span style={{ fg: theme().block.diffHighlightRemoved }}>{removed}</span>
            <span style={{ fg: told }}>{detail}</span>
          </text>
        </box>
        {below ? (
          <box width="100%" paddingLeft={2}>
            <text width="100%" wrapMode="word" fg={told}>
              {plain(step.detail!)}
            </text>
          </box>
        ) : null}
        {step.diff ? (
          <box ref={(node: Renderable) => borrowers.push(node)} width="100%" paddingLeft={1}>
            <PatchDiff
              diff={step.diff.patch}
              hunkFg={theme().block.diffHunk}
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
      <Match when={props.commit.kind === "error" && text()}>
        {(body) => {
          const lines = () => body().content.slice(ERROR.length).split("\n")
          return (
            <text width="100%" wrapMode="word" fg={theme().block.text}>
              <span style={{ fg: theme().entry.error.body, bold: true }}>{ERROR}</span>
              <b>{lines()[0]}</b>
              {linked(
                lines()
                  .slice(1)
                  .map((line) => `\n${line}`)
                  .join(""),
              ).map((part) => (part.link ? <a href={part.link}>{part.text}</a> : part.text))}
            </text>
          )
        }}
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
