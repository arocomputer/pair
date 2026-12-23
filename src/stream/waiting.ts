// Follow what the agent left running in the background, such as a script that waits for CI, so the chat can say what it
// waits for. OpenCode wakes the agent when one of them ends.
import type { JobInfo, SessionMessageAssistantTool, ShellInfo } from "@opencode/client/promise"
import { basename } from "node:path"
import { headline } from "../chat/shell"
import type { StreamCommit, Wait } from "../chat/types"

type Command = { callID: string; command: string; started: number; ended?: number }

export function createWaiting(sessionID: string) {
  const jobs = new Map<string, JobInfo>()
  // Those the agent was done talking for. Only they leave a line behind.
  const waited = new Set<string>()
  // A script's job doesn't say what it runs: its call does, by the commands that call started.
  const calls = new Map<string, string>()
  const commands = new Map<string, Command>()

  /** What a script runs now, or else what it ran longest. */
  const scriptName = (id: string) => {
    const own = [...commands.values()].filter((command) => command.callID === calls.get(id))
    const took = (command: Command) => (command.ended ?? Date.now()) - command.started
    const main = own.findLast((command) => command.ended === undefined) ?? own.toSorted((a, b) => took(b) - took(a))[0]
    return main ? headline(main.command) : "a script"
  }

  const waitOf = (job: JobInfo): Wait => ({
    id: job.id,
    text:
      job.kind === "shell"
        ? headline(job.command)
        : job.kind === "subagent"
          ? job.description
          : job.kind === "codemode"
            ? scriptName(job.id)
            : basename(job.path),
    started: job.time.started,
    ...(job.status === "running" ? {} : { ended: job.time.completed ?? Date.now() }),
    ...(job.status === "error" ? { failed: "failed" } : job.status === "cancelled" ? { failed: "stopped" } : {}),
  })

  const forget = (id: string) => {
    jobs.delete(id)
    calls.delete(id)
  }

  return {
    hasScripts: () => [...jobs.values()].some((job) => job.kind === "codemode"),
    /** What still runs, oldest first. With `idle` the agent is done talking, so it waits for them. */
    list(idle: boolean) {
      if (idle) {
        for (const id of jobs.keys()) waited.add(id)
        const scripts = new Set([...jobs.keys()].map((id) => calls.get(id)))
        for (const [id, command] of commands) if (!scripts.has(command.callID)) commands.delete(id)
      }
      return [...jobs.values()].map(waitOf).toSorted((a, b) => a.started - b.started)
    },
    /** Starts over with what the server says is running. */
    reset(running: readonly JobInfo[]) {
      jobs.clear()
      for (const job of running) this.update(job)
    },
    /** Takes a job as it is now. Returns the line it leaves in the chat once it is over. */
    update(job: JobInfo): StreamCommit | undefined {
      // A persistent process is there for the user, such as a server to look at. Nobody waits for it to end.
      if (job.sessionID !== sessionID || (job.kind === "shell" && job.persistent)) return
      if (job.status === "running") return void jobs.set(job.id, job)
      const wait = waitOf(job)
      forget(job.id)
      if (!waited.delete(job.id)) return
      return {
        kind: "tool",
        source: "tool",
        text: "",
        phase: "final",
        partID: `wait:${job.id}`,
        activity: { id: `wait:${job.id}`, looks: [], commands: [], waits: [wait] },
        toolState: "completed",
      }
    },
    /** Learns from a finished call which script it left in the background. */
    call(part: SessionMessageAssistantTool) {
      const id = part.state.status === "completed" ? part.state.metadata?.jobID : undefined
      if (part.name === "execute" && typeof id === "string") calls.set(id, part.id)
    },
    shellStarted(info: ShellInfo) {
      const { callID } = info.metadata
      if (info.metadata.sessionID !== sessionID || typeof callID !== "string") return
      commands.set(info.id, {
        callID,
        command: info.command,
        started: info.time.started,
        ended: info.time.completed,
      })
    },
    shellEnded(id: string, ended: number) {
      const command = commands.get(id)
      if (command) command.ended = ended
    },
  }
}
