// What each tool call reads as: one line above the prompt while it runs, and a short result in the transcript once it is
// done. Reads and searches in a row become one line, as in OpenCode's `routes/session/group-view.tsx`.
import stripAnsi from "strip-ansi"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { clipPatch } from "../base/diff"
import { isRecord } from "../base/record"
import { Locale } from "../base/locale"
import { primitiveInputSummary, toolDisplayContent, toolDisplayMetadata, webSearchProviderName } from "../base/tool"
import {
  canonicalToolName,
  normalizeTool,
  patchFiles,
  questionSnapshot,
  text,
  todoSnapshot,
  toolOutputText,
  toolPath,
} from "./tool"
import type { EntryBody, LiveStep, Step, StreamCommit } from "./types"

/** Rows of a failed command's output, of a diff, and of a new file, before the rest is left out. */
const FAILURE_ROWS = 8
const DIFF_ROWS = 24
const NEW_FILE_ROWS = 10
const FALLBACK_LENGTH = 4_096

// Calls that only gather context share one line, as reads and searches do in OpenCode, Codex and Claude Code.
const LOOKS = new Set(["read", "glob", "grep", "list", "lsp", "webfetch", "websearch"])
const CHANGES = new Set(["write", "edit", "patch"])
const PREPARING: Record<string, string> = {
  shell: "Preparing a command",
  write: "Writing a file",
  edit: "Editing a file",
  patch: "Editing files",
  subagent: "Preparing a subagent",
  question: "Preparing a question",
  todowrite: "Updating todos",
  execute: "Writing code",
}

type Input = Record<string, unknown>
type Words = { live: string; title: string }

export function looksAround(part: SessionMessageAssistantTool) {
  return LOOKS.has(normalizeTool(part).name)
}

/** Whether Quiet shows this call: it, or a call its code made, changed a file or failed. */
export function stepMatters(part: SessionMessageAssistantTool): boolean {
  const tool = normalizeTool(part)
  if (tool.state.status === "error" || CHANGES.has(tool.name) || failedExit(tool) !== undefined) return true
  if (tool.name === "execute" && toolDisplayMetadata(tool.state).error === true) return true
  return executeCalls(tool).some(stepMatters)
}

/**
 * The calls that code run by `execute` made, each as a call of its own, so it reads as it would if the model had made
 * it directly. OpenCode keeps them, with their metadata, in the execute call's metadata, and updates them as they run.
 */
export function executeCalls(part: SessionMessageAssistantTool): SessionMessageAssistantTool[] {
  if (part.state.status === "streaming" || canonicalToolName(part.name) !== "execute") return []
  const calls = part.state.metadata?.toolCalls
  if (!Array.isArray(calls)) return []
  const time = { created: part.time.ran ?? part.time.created }
  return calls.flatMap((call, index): SessionMessageAssistantTool[] => {
    if (!isRecord(call) || typeof call.tool !== "string") return []
    const base = { type: "tool" as const, id: `${part.id}:${index}`, name: call.tool, time }
    const input = isRecord(call.input) ? (call.input as Input & typeof part.state.input) : {}
    const metadata = isRecord(call.metadata) ? (call.metadata as Input & typeof part.state.input) : {}
    if (call.status === "running") return [{ ...base, state: { status: "running", input, metadata } }]
    if (call.status === "completed")
      return [{ ...base, state: { status: "completed", input, metadata, content: [{ type: "text", text: "" }] } }]
    if (call.status === "error" || call.status === "interrupted")
      return [
        {
          ...base,
          state: {
            status: "error",
            input,
            metadata: call.status === "interrupted" ? { ...metadata, interrupted: true } : metadata,
            error: { type: call.status, message: call.status === "interrupted" ? "interrupted" : "failed" },
          },
        },
      ]
    return []
  })
}

/** The tool's name for what it did, in the words of its result and of its live line. */
function words(name: string, input: Input, metadata: Input, directory?: string): Words {
  const path = text(input.path) ? toolPath(text(input.path), { directory }) : ""
  const named = (live: string, title: string, value: string) => ({
    live: value ? `${live} ${value}` : live,
    title: value ? `${title} ${value}` : title,
  })
  const search = (title: string) => {
    const value = `${title} "${text(input.pattern)}"${path ? ` in ${path}` : ""}`
    return { live: value, title: value }
  }
  if (name === "shell") return named("Ran", "Ran", firstLine(text(input.command)) || "a command")
  if (name === "read") return named("Read", "Read", path)
  if (name === "list") return named("List", "List", path)
  if (name === "glob") return search("Glob")
  if (name === "grep") return search("Grep")
  if (name === "lsp") return named("LSP", "LSP", [text(input.operation) || "request", path].filter(Boolean).join(" "))
  if (name === "write") return named("Writing", "", path || "file")
  if (name === "edit") return named("Editing", "", path || "file")
  if (name === "patch") return named("Editing", "", "files")
  if (name === "webfetch") return named("Fetched", "Fetched", text(input.url))
  if (name === "websearch")
    return named("Searched the web for", "Searched the web for", `"${firstLine(text(input.query))}"`)
  if (name === "skill") return named("Skill", "Skill", `"${text(metadata.name) || text(input.id)}"`)
  if (name === "subagent")
    return named(
      "",
      "",
      [Locale.titlecase(text(input.agent) || "general"), firstLine(text(input.description))].filter(Boolean).join(": "),
    )
  if (name === "question") return { live: "Asking", title: "Question" }
  if (name === "todowrite") return { live: "Updating todos", title: "Todos" }
  if (name === "execute") return { live: "Ran code", title: "Ran code" }
  return named("", "", [name, firstLine(primitiveInputSummary(input))].filter(Boolean).join(" "))
}

/** The line above the prompt for a call that has not finished. */
export function liveStep(part: SessionMessageAssistantTool, directory?: string): LiveStep {
  const tool = normalizeTool(part)
  // OpenCode sends a call's input only once all of it is written, so until then there is no path to name.
  if (tool.state.status === "streaming")
    return { text: PREPARING[tool.name] ?? "Preparing", started: tool.time.created }
  return {
    text: words(tool.name, tool.state.input, tool.state.metadata ?? {}, directory).live.trim(),
    started: tool.time.ran ?? tool.time.created,
  }
}

/** The rows above the prompt for a call that has not finished: code shows the calls it made so far, as they will print. */
export function liveSteps(part: SessionMessageAssistantTool, directory?: string): LiveStep[] {
  const tool = normalizeTool(part)
  const rows = scriptRows(executeCalls(tool), directory, false)
  if (rows.length === 0) return [liveStep(tool, directory)]
  const started = tool.time.ran ?? tool.time.created
  return rows.map((row) => ({
    text: row.step.title,
    detail: row.done ? row.step.detail : undefined,
    started: row.done ? undefined : started,
    state: row.step.mark === "failed" ? "failed" : row.done ? "done" : undefined,
    quiet: row.step.mark === "note",
  }))
}

/** The row above the prompt for the reads and searches that have not printed yet, in the words they will print with. */
export function liveLook(parts: SessionMessageAssistantTool[], directory?: string): LiveStep {
  const first = parts[0]
  return {
    text: exploredTitle(parts, directory),
    quiet: true,
    started: first && (first.time.ran ?? first.time.created),
  }
}

/** Reads and searches in a row as one row, then each that failed, in the words the row had while they ran. */
export function exploredBody(parts: SessionMessageAssistantTool[], directory?: string, full = false): EntryBody {
  const tools = parts.map(normalizeTool)
  // Opened, each call has its row, in the order they ran.
  if (full) return steps(tools.flatMap((tool) => callSteps(tool, directory, true)))
  const found = tools.filter((tool) => tool.state.status !== "error")
  return steps([
    ...(found.length > 0 ? [{ mark: "note" as const, title: exploredTitle(found, directory) }] : []),
    ...tools.filter((tool) => tool.state.status === "error").flatMap((tool) => callSteps(tool, directory, false)),
  ])
}

/**
 * What the calls that gather context did, in a few words: files and pages by name while there are two or fewer, a search
 * by its pattern while there is one, and counts past that. Folders and code lookups are only counted.
 */
export function exploredTitle(parts: SessionMessageAssistantTool[], directory?: string) {
  const tools = parts.map(normalizeTool).filter((tool) => tool.state.status !== "streaming")
  const input = (tool: SessionMessageAssistantTool): Input =>
    tool.state.status === "streaming" ? {} : tool.state.input
  const of = (name: string, pick: (tool: SessionMessageAssistantTool) => string) => [
    ...new Set(tools.filter((tool) => tool.name === name || (name === "grep" && tool.name === "glob")).map(pick)),
  ]
  const say = (values: string[], verb: string, few: number, many: (n: number) => string) => {
    if (values.length === 0) return ""
    if (values.length <= few && values.every((value) => Bun.stringWidth(value) <= 32))
      return `${verb} ${values.join(" and ")}`
    return many(values.length)
  }
  const quoted = (key: string) => (tool: SessionMessageAssistantTool) => `"${firstLine(text(input(tool)[key]))}"`
  const lookups = tools.filter((tool) => tool.name === "lsp").length
  const title = [
    say(
      of("read", (tool) => toolPath(text(input(tool).path), { directory })),
      "read",
      2,
      (n) => `read ${count(n, "file")}`,
    ),
    say(
      of("webfetch", (tool) => text(input(tool).url).replace(/^https?:\/\/(www\.)?/, "")),
      "fetched",
      1,
      (n) => `fetched ${count(n, "page")}`,
    ),
    say(of("grep", quoted("pattern")), "searched for", 1, (n) => `searched for ${count(n, "pattern")}`),
    say(of("websearch", quoted("query")), "searched the web for", 1, (n) => `searched the web ${count(n, "time")}`),
    say(
      of("list", (tool) => text(input(tool).path)),
      "",
      0,
      (n) => `looked in ${count(n, "folder")}`,
    ),
    lookups === 0 ? "" : lookups === 1 ? "looked up code" : `looked up code ${count(lookups, "time")}`,
  ]
    .filter(Boolean)
    .join(", ")
  return title ? title.charAt(0).toUpperCase() + title.slice(1) : "Looking around"
}

/** A call's result. `full` keeps all of its output, as the Everything setting asks. */
export function toolBody(part: SessionMessageAssistantTool, directory?: string, full = false): EntryBody {
  const tool = normalizeTool(part)
  if (tool.state.status === "streaming" || tool.state.status === "running") {
    const live = liveStep(tool, directory)
    return steps([{ mark: "running", title: live.text, detail: live.detail }])
  }
  const state = tool.state
  const input = state.input
  const metadata: Input = state.metadata ?? {}
  const title = words(tool.name, input, metadata, directory).title.trim()
  const output = plainRows(toolOutputText(tool.name, toolDisplayContent(state)))
  const time = took(tool)

  if (tool.name === "execute") {
    const items = scriptRows(executeCalls(tool), directory, full).map((row) => row.step)
    // Code that fails without a call failing, a syntax error say, still says why.
    const failed = state.status === "error" || metadata.error === true
    if (failed && !items.some((item) => item.mark === "failed"))
      items.push(
        failure(title, state.status === "error" ? state.error.message : "failed", output, metadata, input, full),
      )
    if (items.length > 0) return steps(items)
  }

  if (state.status === "error")
    return steps([
      failure(
        title.replace(/^Fetched/, "Fetch").replace(/^Searched/, "Search"),
        state.error.message,
        output,
        metadata,
        input,
        full,
      ),
    ])

  if (tool.name === "shell") {
    // A failed command is wrapped in Everything, so nothing of it is lost.
    const command = full && text(input.command).trim() ? `Ran ${text(input.command).trim()}` : title
    const workdir = text(input.workdir) ? toolPath(text(input.workdir), { home: true, directory }) : ""
    const where = workdir && workdir !== "." ? `in ${workdir}` : ""
    if (metadata.status === "running")
      return steps([{ mark: "note", title: command, detail: details(where, "running in the background") }])
    const exit = failedExit(tool)
    return steps([
      {
        mark: exit !== undefined ? "failed" : metadata.exit === 0 ? "passed" : "done",
        title: command,
        wrap: full,
        detail: details(where, exit, time),
        output: full ? trimRows(output) : exit === undefined ? undefined : tail(output, metadata.truncated === true),
      },
    ])
  }
  if (tool.name === "write") {
    const content = text(input.content)
    const rows = content ? content.replace(/\n$/, "").split("\n") : []
    const file = text(input.path)
    // Only OpenCode knows whether the file was there before, and it does not say so for a write inside `execute`.
    // Without its word the rows are not shown as added: opened in full, they have no sign.
    const created = output.startsWith("Created")
    const patch = created
      ? `--- /dev/null\n+++ ${file}\n@@ -0,0 +1,${rows.length} @@\n${rows.map((row) => `+${row}\n`).join("")}`
      : `--- ${file}\n+++ ${file}\n@@ -1,${rows.length} +1,${rows.length} @@\n${rows.map((row) => ` ${row}\n`).join("")}`
    return steps([
      {
        mark: created ? "created" : "changed",
        title,
        ...(created && rows.length > 0 ? { added: rows.length } : { note: count(rows.length, "line") }),
        ...(rows.length > 0 && (created || full) ? diffRows(patch, file, full ? Infinity : NEW_FILE_ROWS) : {}),
      },
    ])
  }
  if (tool.name === "edit" || tool.name === "patch") {
    const files = patchFiles(metadata)
    if (files.length === 0) return steps([{ mark: "changed", title, detail: time }])
    return steps(
      files.map((file) => {
        const patch = file.patch ?? (files.length === 1 ? text(metadata.diff) : "")
        const lines = changedLines(patch)
        const name = toolPath(file.file, { directory })
        return {
          mark: file.status === "added" ? "created" : file.status === "deleted" ? "deleted" : "changed",
          title: file.status === "moved" ? `${toolPath(file.from, { directory })} → ${name}` : name,
          added: lines.added,
          removed: lines.removed || (file.status === "deleted" ? (file.deletions ?? 0) : 0),
          // A deleted file is summed up by its size.
          ...(patch.trim() && (full || file.status !== "deleted")
            ? diffRows(patch, file.file, full ? Infinity : file.status === "added" ? NEW_FILE_ROWS : DIFF_ROWS)
            : {}),
        } satisfies Step
      }),
    )
  }
  if (tool.name === "todowrite") return { type: "structured", snapshot: todoSnapshot(input) }
  if (tool.name === "question") return { type: "structured", snapshot: questionSnapshot(input, metadata) }
  if (tool.name === "subagent") {
    if (metadata.status === "running") return steps([{ mark: "note", title, detail: "running in the background" }])
    return steps([{ mark: "done", title, detail: time, output: full ? subagentResult(output) : undefined }])
  }
  if (LOOKS.has(tool.name) || tool.name === "webfetch" || tool.name === "skill") return steps([{ mark: "note", title }])
  if (tool.name === "websearch")
    return steps([{ mark: "note", title, detail: webSearchProviderName(metadata.provider) || undefined }])
  return steps([
    { mark: "done", title, detail: time, output: full ? trimRows(output) || metadataText(metadata) : undefined },
  ])
}

/** The body of a tool entry, with a direct `!` command as the only one that prints while it runs. */
export function toolEntryBody(commit: StreamCommit, full: boolean): EntryBody {
  if (commit.shell) {
    if (commit.phase === "start") return { type: "text", content: `$ ${commit.shell.command}` }
    if (commit.phase === "final")
      return steps([{ mark: "failed", title: commit.toolError ?? commit.text, detail: undefined }])
    const output = trimRows(plainRows(commit.text))
    return output ? { type: "text", content: `\n${output}` } : { type: "none" }
  }
  if (commit.explored) return exploredBody(commit.explored, commit.directory, full)
  return commit.part ? toolBody(commit.part, commit.directory, full) : { type: "none" }
}

/**
 * The rows for the calls a script made, in order: reads and searches in a row share one, the rest keep theirs. `done`
 * marks a row whose calls have all ended, which the live line draws still. Everything gives each call its own.
 */
export function scriptRows(calls: SessionMessageAssistantTool[], directory: string | undefined, full: boolean) {
  const rows: Array<{ step: Step; done: boolean }> = []
  const looks: SessionMessageAssistantTool[] = []
  const settle = () => {
    if (looks.length === 0) return
    rows.push({
      step: { mark: "note", title: exploredTitle(looks, directory) },
      done: looks.every((call) => call.state.status !== "running"),
    })
    looks.splice(0)
  }
  for (const call of calls) {
    if (!full && looksAround(call) && call.state.status !== "error") {
      looks.push(call)
      continue
    }
    settle()
    const done = call.state.status !== "running"
    rows.push(...callSteps(call, directory, full).map((step) => ({ step, done })))
  }
  settle()
  return rows
}

/** A call's rows, as its own result would read. A square claims nothing, so a command with no exit needs no care. */
function callSteps(call: SessionMessageAssistantTool, directory: string | undefined, full: boolean): Step[] {
  const body = toolBody(call, directory, full)
  return body.type === "structured" && body.snapshot.kind === "steps" ? body.snapshot.items : []
}

function steps(items: Step[]): EntryBody {
  return { type: "structured", snapshot: { kind: "steps", items } }
}

function failure(title: string, message: string, output: string, metadata: Input, input: Input, full: boolean): Step {
  const notice = text(metadata.notice)
  const stopped = metadata.interrupted === true || /^(?:Tool execution )?(?:aborted|interrupted)/i.test(message)
  if (stopped) {
    const partial = notice && message.endsWith(notice) ? message.slice(0, -notice.length) : output
    return { mark: "failed", title, detail: "stopped", output: full ? trimRows(stripAnsi(partial)) : undefined }
  }
  // The title already names the file.
  const path = text(input.path)
  const named = [path, text(input.url)].find(Boolean)
  const said = stripAnsi(message).trim()
  // What follows is written for the model: its own arguments, and how to call the tool again.
  const clean = (full ? said : said.split("\nArguments provided:")[0]!).replace(
    named ? new RegExp(`:? ${RegExp.escape(named)}$`) : /$^/,
    "",
  )
  const body = trimRows(output)
  // A long message gets rows of its own, where it can wrap.
  if (clean.includes("\n") || clean.length > 60) return { mark: "failed", title, output: full ? clean : tail(clean) }
  return { mark: "failed", title, detail: clean || "failed", output: full ? body : tail(body) }
}

function failedExit(tool: SessionMessageAssistantTool) {
  if (tool.name !== "shell" || tool.state.status !== "completed") return
  const metadata: Input = tool.state.metadata ?? {}
  if (metadata.status === "running") return
  if (typeof metadata.exit === "number") return metadata.exit === 0 ? undefined : `exit ${metadata.exit}`
  if (metadata.status === "timeout") return "timed out"
  if (metadata.status === "killed") return "stopped"
}

/** Text as a terminal would leave it: without colours, and with a progress bar's row holding only its last state. */
export function plainRows(output: string) {
  return stripAnsi(output)
    .split("\n")
    .map((row) => row.trimEnd().split("\r").at(-1)!.replaceAll("\t", "  "))
    .join("\n")
}

function tail(output: string, cut = false) {
  const rows = trimRows(output)
    .split("\n")
    .filter((row) => row.trim())
    .map((row) => Locale.truncate(row, 400))
  if (rows.length <= FAILURE_ROWS) return rows.join("\n") || undefined
  // OpenCode keeps only part of a very long output, so its rows cannot be counted.
  return [
    cut ? "… more lines above" : `… ${count(rows.length - FAILURE_ROWS, "more line")} above`,
    ...rows.slice(-FAILURE_ROWS),
  ].join("\n")
}

function trimRows(output: string) {
  return output.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd()
}

// How long it took, once that is long enough to matter.
function took(tool: SessionMessageAssistantTool) {
  const start = tool.time.ran ?? tool.time.created
  const end = "completed" in tool.time ? tool.time.completed : undefined
  return end !== undefined && end - start >= 1000 ? Locale.duration(end - start) : undefined
}

function details(...values: Array<string | undefined>) {
  return values.filter(Boolean).join(" · ") || undefined
}

function count(value: number, one: string, many = `${one}s`) {
  return `${value} ${value === 1 ? one : many}`
}

function firstLine(value: string) {
  const rows = value.trim().split("\n")
  return rows.length > 1 ? `${rows[0]!.trimEnd()} …` : rows[0]!
}

/** The first `limit` rows of a diff, and a line for how many were left out. */
function diffRows(patch: string, file: string, limit: number): Pick<Step, "diff" | "output"> {
  const clipped = clipPatch(patch, limit)
  return {
    diff: { patch: clipped.patch, file },
    ...(clipped.hidden > 0 ? { output: `… ${count(clipped.hidden, "more line")}` } : {}),
  }
}

function changedLines(patch: string) {
  const rows = patch.split("\n")
  const body = rows.slice(
    Math.max(
      0,
      rows.findIndex((row) => row.startsWith("@@")),
    ),
  )
  return {
    added: body.filter((row) => row.startsWith("+")).length,
    removed: body.filter((row) => row.startsWith("-")).length,
  }
}

function subagentResult(output: string) {
  const result = output.match(/<task_result>\s*([\s\S]*?)\s*<\/task_result>/)?.[1]
  return trimRows(
    result ??
      output
        .split("\n")
        .filter((row) => !row.startsWith("task_id:"))
        .join("\n"),
  )
}

function metadataText(metadata: Input) {
  if (Object.keys(metadata).length === 0) return
  const content = JSON.stringify(metadata, null, 2)
  return content.length <= FALLBACK_LENGTH ? content : `${content.slice(0, FALLBACK_LENGTH)}\n… [truncated]`
}
