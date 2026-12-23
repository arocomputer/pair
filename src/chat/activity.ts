// What the model did between saying something and changing something, in as few rows as that takes: a thought with what
// it read, or the commands it ran. A command that takes long or fails gets rows of its own, with the end of its output.
import { Locale } from "../base/locale"
import { stringWidth } from "../base/width"
import { answersNo, headline, programs } from "./shell"
import { exploredTitle, failedExit, plainRows, toolBody, trimRows } from "./step"
import { normalizeTool, text, toolOutputText } from "./tool"
import { toolDisplayContent } from "../base/tool"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import type { Activity, CommandRun, Wait } from "./types"

/** How long a command runs before it gets rows of its own. */
export const LONG = 5_000
const NAMES = 4
const OUTPUT_ROWS = 4
const THOUGHT_ROWS = 3

export type Tone = "text" | "muted" | "error"
export type Span = { text: string; tone: Tone; bold?: boolean }

/** One row, as wide as its text, or a block of text that wraps when `wrap`. */
export type Row = {
  // `thinking` pulses in the agent's colour and `running` in the colour of text. The others are still.
  mark?: "thinking" | "running" | "waiting" | "done" | "failed"
  indent: number
  // The line that ties a command's rows to the first one: a bend, a bend with more below, or the line passing by.
  arm?: "last" | "next" | "pass"
  spans: Span[]
  wrap?: boolean
}

const muted = (value: string): Span => ({ text: value, tone: "muted" })
const strong = (value: string): Span => ({ text: value, tone: "muted", bold: true })

/** Muted text with its counts bold: `Edited **10** files`. A number in a file's name is not a count. */
export function counted(value: string): Span[] {
  return value
    .split(/(?<![\w."'/-])(\d+)(?= (?:files?|pages?|patterns?|times?|folders?|lines?|more)\b)/)
    .map((part, index) => (index % 2 ? strong(part) : muted(part)))
    .filter((span) => span.text)
}

/** `8s` or `2m 5s`. */
export function seconds(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`
}

/** The end of a row that says how many were left out above or below, and the key that shows them. */
export function hiddenSpans(rows: number | undefined, where: "above" | "below", expand?: string): Span[] {
  const lines = rows === 1 ? "line" : "lines"
  const said =
    rows === undefined
      ? [muted("… more lines above")]
      : where === "above"
        ? [muted("… "), strong(`${rows}`), muted(` ${lines} above`)]
        : [muted("… "), strong(`${rows}`), muted(` more ${lines}`)]
  return expand ? [...said, muted(` (${expand} to expand)`)] : said
}

function wrap(value: string, width: number) {
  return Bun.wrapAnsi(value, Math.max(1, width), { hard: true, trim: false }).split("\n")
}

function thoughtText(value: string) {
  return value
    .replaceAll("[REDACTED]", "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .trim()
}

/** Whether opening it shows more than its one row. */
export function opens(activity: Activity) {
  const { commands, looks, thought } = activity
  return commands.length > 0 || looks.length > (thought ? 0 : 1) || !!thoughtText(thought?.text ?? "")
}

function isRunning(activity: Activity) {
  return activity.commands.some((command) => command.status === "running")
}

function ran(command: CommandRun, now: number) {
  return command.started === undefined ? 0 : (command.ended ?? now) - command.started
}

/**
 * The rows of an activity. Each is cut to `width`, so what is drawn while it goes on takes as many rows once printed.
 * With `open` everything it holds follows the first row, in blocks that wrap.
 */
export function activityRows(
  activity: Activity,
  options: { width: number; now: number; open?: boolean; expand?: string },
): Row[] {
  if (activity.waits?.length) return waitRows(activity.waits, options)
  return activity.commands.length > 0 ? commandRows(activity, options) : thoughtRows(activity, options)
}

/** What the agent waits for, or waited for: one thing in a row of its own, more as a list. */
function waitRows(waits: Wait[], { width, now }: Parameters<typeof activityRows>[1]): Row[] {
  const took = (wait: Wait) => seconds((wait.ended ?? now) - wait.started)
  const cut = (text: string, rest: number) => Locale.truncateWidth(text, Math.max(8, width - rest))
  const first = waits[0]!
  if (waits.length > 1)
    return [
      { mark: "waiting", indent: 0, spans: [muted("Waiting · "), strong(took(first))] },
      ...waits.map((wait, index): Row => {
        const time = took(wait)
        return {
          indent: 2,
          arm: index === waits.length - 1 ? "last" : "next",
          spans: [{ text: cut(wait.text, 6 + time.length), tone: "text" }, strong(`  ${time}`)],
        }
      }),
    ]
  const time = took(first)
  if (first.ended === undefined)
    return [
      {
        mark: "waiting",
        indent: 0,
        spans: [
          muted("Waiting for "),
          { text: cut(first.text, 17 + time.length), tone: "text" },
          muted(" · "),
          strong(time),
        ],
      },
    ]
  const failed = first.failed ? `  ${first.failed}` : ""
  return [
    {
      mark: failed ? "failed" : "done",
      indent: 0,
      spans: [
        muted("Waited "),
        strong(time),
        muted(" for "),
        { text: cut(first.text, 14 + time.length + failed.length), tone: "text" },
        ...(failed ? [{ text: failed, tone: "error" as const }] : []),
      ],
    },
  ]
}

function lowered(value: string) {
  return value.charAt(0).toLowerCase() + value.slice(1)
}

function thoughtRows(activity: Activity, options: Parameters<typeof activityRows>[1]): Row[] {
  const { thought, looks } = activity
  const found = looks.length > 0 ? exploredTitle(looks, activity.directory) : ""
  const body = thoughtText(thought?.text ?? "")
  const room = options.width - 2
  if (thought && thought.ended === undefined) {
    const time = seconds(options.now - (thought.started ?? options.now))
    const lines = body ? wrap(body, room).filter((line) => line.trim()) : []
    return [
      {
        mark: "thinking",
        indent: 0,
        spans: [muted("Thinking"), ...(time === "0s" ? [] : [muted(" · "), strong(time)])],
      },
      ...lines.slice(-THOUGHT_ROWS).map((line) => ({ indent: 2, spans: [muted(line.trim())] })),
    ]
  }
  const took =
    thought?.started === undefined
      ? undefined
      : seconds(Math.max(1000, Math.round((thought.ended! - thought.started) / 1000) * 1000))
  const said = !thought ? [] : took ? [muted("Thought for "), strong(took)] : [muted("Thought")]
  const left = room - said.reduce((sum, span) => sum + stringWidth(span.text), 0) - 2
  const read = found ? counted(Locale.truncateWidth(thought ? `, ${lowered(found)}` : found, left)) : []
  const first: Row = { indent: 2, spans: [...said, ...read] }
  if (!options.open) return [first]
  return [
    first,
    ...(body ? [{ indent: 2, wrap: true, spans: [muted(body)] }] : []),
    ...(looks.length > 1 || (looks.length > 0 && thought)
      ? [{ indent: 2, wrap: true, spans: [muted(lookList(activity))] }]
      : []),
  ]
}

function lookList(activity: Activity) {
  return activity.looks
    .flatMap((look) => {
      const body = toolBody(look, activity.directory)
      return body.type === "structured" && body.snapshot.kind === "steps" ? body.snapshot.items : []
    })
    .map((step) => step.title)
    .join("\n")
}

function commandRows(activity: Activity, options: Parameters<typeof activityRows>[1]): Row[] {
  const { commands } = activity
  const { width, now } = options
  const running = isRunning(activity)
  const verb = running ? "Running " : "Ran "
  const looked = activity.looks.length > 0 ? `, ${lowered(exploredTitle(activity.looks, activity.directory))}` : ""
  const names = programs(commands.map((command) => command.command))
  if (names.length === 0) names.push(headline(commands[0]!.command) || "a command")
  const more = (shown: number) => (names.length > shown ? [strong(` +${names.length - shown}`), muted(" more")] : [])
  let shown = Math.min(NAMES, names.length)
  const size = () =>
    stringWidth(
      `  ${verb}${names.slice(0, shown).join(", ")}${more(shown)
        .map((span) => span.text)
        .join("")}${looked}`,
    )
  while (shown > 1 && size() > width) shown--
  const first: Row = {
    mark: running ? "running" : commands.some((command) => command.status === "failed") ? "failed" : "done",
    indent: 0,
    spans: [
      muted(verb),
      ...names.slice(0, shown).flatMap((name, index): Span[] => [
        ...(index > 0 ? [muted(", ")] : []),
        {
          text: Locale.truncateWidth(name, Math.max(8, width - 2 - verb.length - (names.length > shown ? 9 : 0))),
          tone: "text",
        },
      ]),
      ...more(shown),
      ...(size() <= width ? counted(looked) : []),
    ],
  }
  if (options.open) return [first, ...commands.flatMap((command) => openRows(command, now))]
  const arms = commands.filter((command) => command.status === "failed" || command.detail || ran(command, now) >= LONG)
  return [first, ...arms.flatMap((command, index) => armRows(command, index === arms.length - 1, options))]
}

function ending(command: CommandRun, now: number): Span[] {
  const time = ran(command, now)
  return [
    ...(command.status === "failed"
      ? [{ text: `  ${command.detail ?? "failed"}`, tone: "error" as const }]
      : command.detail
        ? [muted(`  ${command.detail}`)]
        : []),
    ...(time >= 1000 ? [strong(`  ${seconds(time)}`)] : []),
  ]
}

/** A long or failed command under its group: what it is in two rows at most, then the end of what it prints. */
function armRows(command: CommandRun, last: boolean, options: Parameters<typeof activityRows>[1]): Row[] {
  const width = options.width - 4
  const end = ending(command, options.now)
  const room = Math.max(8, width - end.reduce((sum, span) => sum + stringWidth(span.text), 0))
  const lines = wrap(headline(command.command), room)
  const words =
    lines.length > 2
      ? [
          lines[0]!,
          Locale.truncateWidth(
            lines
              .slice(1)
              .map((line) => line.trim())
              .join(" "),
            room,
          ),
        ]
      : lines
  const under = last ? { indent: 4 } : { indent: 2, arm: "pass" as const }
  const rows = (command.output ?? "").split("\n").filter((row) => row.trim())
  const kept = rows.slice(-OUTPUT_ROWS)
  const hidden = rows.length - kept.length
  return [
    ...words.map((line, index): Row => ({
      ...(index === 0 ? { indent: 2, arm: last ? "last" : "next" } : under),
      spans: [{ text: line.trim(), tone: "text" }, ...(index === words.length - 1 ? end : [])],
    })),
    ...kept.map((row): Row => ({ ...under, spans: [muted(Locale.truncateWidth(row, width))] })),
    // While it runs the count would only flicker.
    ...(command.status !== "running" && (hidden > 0 || command.cut)
      ? [{ ...under, spans: hiddenSpans(command.cut ? undefined : hidden, "above", options.expand) }]
      : []),
  ]
}

function openRows(command: CommandRun, now: number): Row[] {
  const output = trimRows(command.output ?? "")
  return [
    { indent: 0, spans: [] },
    {
      indent: 2,
      wrap: true,
      spans: [muted("$ "), { text: command.command.trim(), tone: "text" }, ...ending(command, now)],
    },
    ...(command.cut ? [{ indent: 4, spans: hiddenSpans(undefined, "above") }] : []),
    ...(output ? [{ indent: 4, wrap: true, spans: [muted(output)] }] : []),
  ]
}

/** What the server says about the process behind a command, for one whose own call says little. */
export type Process = {
  started: number
  ended?: number
  status: string
  exit?: number
  output: string
  cut: boolean
}

/** A shell call as a command of an activity. `process` is what is known of it beyond the call. */
export function commandRun(call: SessionMessageAssistantTool, id: string, process?: Process): CommandRun {
  const tool = normalizeTool(call)
  const state = tool.state
  const command = state.status === "streaming" ? "" : text(state.input.command)
  const metadata = state.status === "streaming" ? {} : (state.metadata ?? {})
  const own = plainRows(toolOutputText("shell", toolDisplayContent(state)))
  const completed = "completed" in tool.time ? tool.time.completed : undefined
  const base = {
    id,
    command,
    // A call of a script has the script's times, and they say nothing about it.
    started: process?.started ?? (completed === undefined && state.status !== "running" ? undefined : tool.time.ran),
    output: process?.output ? plainRows(process.output) : own,
    cut: process?.output ? process.cut : metadata.truncated === true,
  }
  if (state.status === "streaming" || (state.status === "running" && process?.ended === undefined))
    return { ...base, status: "running" }
  const ended = process?.ended ?? completed
  const done = { ...base, ended }
  if (metadata.status === "running") return { ...done, status: "done", detail: "running in the background" }
  if (state.status === "error") {
    const stopped =
      metadata.interrupted === true || /^(?:Tool execution )?(?:aborted|interrupted)/i.test(state.error.message)
    const said = state.error.message.trim()
    return {
      ...done,
      status: "failed",
      ...(stopped ? { detail: "stopped" } : {}),
      output: base.output || (stopped || said === "failed" ? "" : said),
    }
  }
  const why = failedExit(tool) ?? processFailure(process)
  if (!why || (why === "exit 1" && answersNo(command))) return { ...done, status: "done" }
  return { ...done, status: "failed", ...(why.startsWith("exit") ? {} : { detail: why }) }
}

function processFailure(process: Process | undefined) {
  if (!process || process.ended === undefined) return
  if (process.status === "timeout") return "timed out"
  if (process.status === "killed") return "stopped"
  return process.exit ? `exit ${process.exit}` : undefined
}
