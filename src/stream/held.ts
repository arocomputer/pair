// Hold the thoughts, reads and commands that more can still join, until they print as one entry. The server does not send
// what a command prints while it runs, so this also reads that.
import type { OpenCodeClient, SessionMessageAssistantTool, ShellInfo } from "@opencode/client/promise"
import { commandRun, LONG, type Process } from "../chat/activity"
import { changedPaths, plainRows, samePath } from "../chat/step"
import { text, toolOutputText } from "../chat/tool"
import type { Activity, StreamCommit } from "../chat/types"
import { streamPartKey } from "./tool"

/** How often a command's output is read, and how much of it at a time. */
const POLL = 300
const PAGE = 64 * 1024
/** The most of a command's output that is kept, from its end. */
const KEEP = 256 * 1024

type Group = {
  id: string
  messageID: string
  thought?: { parts: Map<string, string>; started?: number; ended?: number }
  looks: Map<string, SessionMessageAssistantTool>
  runs: Map<string, Run>
}

/** A command. `parent` is the call it belongs to: itself, or the script that ran it. */
type Run = {
  call: SessionMessageAssistantTool
  parent: string
  /** What became of it, when its script or the turn is over and it never said how it ended. */
  left?: "background" | "stopped"
  /** What its script gave back, for a script of which nothing more is known. */
  output?: string
}

/** The process of a command, from the server's events. */
type Shell = Process & {
  id: string
  callID: string
  command: string
  // The run it belongs to.
  run?: string
  cursor: number
  reading?: Promise<void>
}

export function createHeld(input: {
  sessionID: string
  directory?: string
  signal: AbortSignal
  output: OpenCodeClient["shell"]["output"]
  /** Prints an activity that something else follows. */
  print: (commit: StreamCommit) => void
  /** Calls that print with an activity, and so are not to print again. */
  finished: Set<string>
}) {
  let group: Group | undefined
  // The thoughts that are over, or that do not print as one row.
  const thoughts = new Set<string>()
  // When each thought began, as it may be held only later.
  const begun = new Map<string, number>()
  const shells = new Map<string, Shell>()

  // OpenCode names the call that started a process, but a script has one call for all of its commands, so those are told
  // apart by what they run, in order.
  const shellOf = (key: string, run: Run): Shell | undefined => {
    const command = run.call.state.status === "streaming" ? "" : text(run.call.state.input.command)
    const own = [...shells.values()].filter((shell) => shell.callID === run.parent)
    const shell = own.find((shell) => shell.run === key) ?? own.find((shell) => !shell.run && shell.command === command)
    if (shell) shell.run = key
    return shell
  }

  const activityOf = (group: Group, looking: SessionMessageAssistantTool[] = []): Activity => ({
    id: group.id,
    directory: input.directory,
    thought: group.thought && {
      text: [...group.thought.parts.values()].filter(Boolean).join("\n\n"),
      started: group.thought.started,
      ended: group.thought.ended,
    },
    looks: [...group.looks.values(), ...looking],
    commands: [...group.runs].map(([key, run]) => {
      const command = commandRun(run.call, key, shellOf(key, run))
      const output = command.output || run.output
      if (command.status !== "running" || !run.left) return { ...command, output }
      if (run.left === "stopped") return { ...command, output, status: "failed", ended: Date.now(), detail: "stopped" }
      return { ...command, output, status: "done", ended: Date.now(), detail: "running in the background" }
    }),
  })

  /** Ends the activity as it is now. Whatever prints next goes below it. */
  const take = (): StreamCommit | undefined => {
    if (!group) return
    if (group.thought) {
      group.thought.ended ??= Date.now()
      // OpenCode may say that a thought ended only after the reply has begun.
      for (const key of group.thought.parts.keys()) thoughts.add(key)
    }
    for (const [key, run] of group.runs) {
      run.left ??= "background"
      input.finished.add(key)
    }
    const activity = activityOf(group)
    // The entry has their output now, also of one that goes on in the background.
    for (const [key, run] of group.runs) {
      const shell = shellOf(key, run)
      if (shell) shells.delete(shell.id)
    }
    const { messageID } = group
    group = undefined
    return entry(messageID, activity)
  }

  const entry = (messageID: string, activity: Activity): StreamCommit => ({
    kind: "tool",
    source: "tool",
    text: "",
    phase: "final",
    messageID,
    partID: `activity:${activity.id}`,
    activity,
    toolState: "completed",
  })

  const running = () =>
    !!group && [...group.runs.values()].some((run) => run.call.state.status === "running" && !run.left)

  /** The held activity, or a new one below it when `joins` says it can't go on. */
  const hold = (messageID: string, id: string, joins: (group: Group) => boolean): Group => {
    if (group && joins(group)) return group
    const before = take()
    if (before) input.print(before)
    return (group = { id: `${messageID}:${id}`, messageID, looks: new Map(), runs: new Map() })
  }

  /** Reads what a command has printed since the last time. */
  const read = (shell: Shell): Promise<void> =>
    (shell.reading ??= (async () => {
      while (!input.signal.aborted) {
        const page = await input.output(
          {
            id: shell.id,
            cursor: shell.cursor,
            limit: PAGE,
            location: input.directory === undefined ? undefined : { directory: input.directory },
          },
          { signal: input.signal },
        )
        const output = shell.output + page.data.output
        shell.output = output.slice(-KEEP)
        shell.cut ||= page.data.truncated || output.length > KEEP
        shell.cursor = page.data.cursor
        // Only the end is kept, so a flood of output is skipped rather than read.
        if (page.data.size - shell.cursor > KEEP) {
          shell.cursor = page.data.size - KEEP
          shell.output = ""
          shell.cut = true
        }
        if (!page.data.output || shell.cursor >= page.data.size) return
      }
    })()
      .catch(() => {})
      .finally(() => (shell.reading = undefined)))

  let timer: ReturnType<typeof setTimeout> | undefined

  return {
    take,
    /** The activity so far, with the reads and searches that still run. */
    activity: (looking: SessionMessageAssistantTool[]) => group && activityOf(group, looking),
    hasCommands: () => !!group && group.runs.size > 0,
    /** Whether a command still runs. Nothing but the end of the turn may end the activity then. */
    running,

    /** Leaves a thought out from now on, also if the settings change meanwhile. */
    skipThought: (messageID: string, partID: string) => void thoughts.add(streamPartKey(messageID, partID)),
    /** Adds a thought, or what it is so far. False when it is over already. */
    think(messageID: string, partID: string, text: string, time: { started?: number; ended?: number }) {
      const key = streamPartKey(messageID, partID)
      if (thoughts.has(key)) return false
      const started = begun.get(key) ?? time.started
      if (started !== undefined) begun.set(key, started)
      // A command that still runs has to say how it ended, so the thought prints above it, once it is over.
      if (running()) {
        if (time.ended === undefined) return false
        thoughts.add(key)
        const thought = { text, started, ended: time.ended }
        input.print(
          entry(messageID, {
            id: `${messageID}:${partID}`,
            directory: input.directory,
            thought,
            looks: [],
            commands: [],
          }),
        )
        return false
      }
      // Thoughts in a row read as one.
      const group = hold(messageID, partID, (group) => !!group.thought && group.looks.size === 0)
      group.thought ??= { parts: new Map(), started }
      group.thought.parts.set(key, text)
      group.thought.ended = time.ended
      if (time.ended !== undefined) thoughts.add(key)
      return true
    },

    /** Adds a call that only looked at something. */
    look(messageID: string, part: SessionMessageAssistantTool) {
      hold(messageID, part.id, () => true).looks.set(streamPartKey(messageID, part.id), part)
    },
    /** Drops what a script read only to change it with `call`, which says nothing new. */
    unlook(messageID: string, script: string, call: SessionMessageAssistantTool) {
      const own = streamPartKey(messageID, `${script}:`)
      const paths = changedPaths(call)
      for (const [key, read] of group?.looks ?? []) {
        const path = read.name === "read" && read.state.status !== "streaming" ? text(read.state.input.path) : ""
        if (key.startsWith(own) && paths.some((changed) => samePath(changed, path))) group!.looks.delete(key)
      }
      if (group && !group.thought && group.looks.size + group.runs.size === 0) group = undefined
    },

    /** Adds a command, or how it is doing. */
    run(messageID: string, call: SessionMessageAssistantTool, parent: string) {
      const key = streamPartKey(messageID, call.id)
      const { runs } = group?.runs.has(key) ? group : hold(messageID, call.id, (group) => group.runs.size > 0)
      runs.set(key, { ...runs.get(key), call, parent })
    },
    /** A script is over: its commands that still run were stopped with it, or go on without it. */
    endScript(part: SessionMessageAssistantTool) {
      const runs = [...(group?.runs.values() ?? [])].filter((run) => run.parent === part.id)
      for (const run of runs) run.left = part.state.status === "error" ? "stopped" : "background"
      const known = [...shells.values()].some((shell) => shell.callID === part.id)
      if (runs.length > 0 && !known) runs.at(-1)!.output = scriptOutput(part)
    },
    /** The turn was interrupted, and its commands with it. */
    stop() {
      for (const run of group?.runs.values() ?? []) run.left ??= "stopped"
    },

    shellStarted(info: ShellInfo) {
      if (info.metadata.sessionID !== input.sessionID || typeof info.metadata.callID !== "string") return
      shells.set(info.id, {
        ...(shells.get(info.id) ?? { output: "", cut: false, cursor: 0 }),
        id: info.id,
        callID: info.metadata.callID,
        command: info.command,
        status: info.status,
        started: info.time.started,
        ended: info.time.completed,
        exit: info.exit,
      })
    },
    /** Resolves once the last of its output is read. */
    async shellEnded(id: string, end: Pick<Process, "ended" | "status" | "exit">) {
      const shell = shells.get(id)
      if (!shell) return
      Object.assign(shell, end)
      // A read that was going on may have missed the end.
      await shell.reading
      await read(shell)
    },

    /** Reads the output of commands that are taking long, once, and then calls `done`. */
    follow(done: () => void) {
      clearTimeout(timer)
      const running = [...(group?.runs ?? [])]
        .flatMap(([key, run]) => shellOf(key, run) ?? [])
        .filter((shell) => shell.ended === undefined)
      if (running.length === 0) return
      const age = Date.now() - Math.min(...running.map((shell) => shell.started))
      timer = setTimeout(
        () => void Promise.all(running.filter((shell) => Date.now() - shell.started >= LONG).map(read)).then(done),
        Math.max(POLL, LONG - age),
      )
    },
    unfollow: () => clearTimeout(timer),
  }
}

/** What a script gave back, as text. OpenCode sends a value that is not a string as JSON. */
function scriptOutput(part: SessionMessageAssistantTool) {
  const output = part.state.status === "completed" ? toolOutputText(part.name, part.state.content) : ""
  try {
    const value: unknown = JSON.parse(output)
    if (typeof value === "string") return plainRows(value)
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) return plainRows(value.join("\n"))
  } catch {
    // Most output is not JSON.
  }
  return plainRows(output)
}
