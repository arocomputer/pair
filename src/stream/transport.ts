// Follow a session on the server: send prompts, turn its events into transcript entries, and reconnect when it drops.
import * as SessionTurn from "@opencode/util/session-turn"
import type {
  EventSubscribeOutput,
  FormInfo,
  LocationRef,
  OpenCodeClient,
  PermissionRequest,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageUser,
  SessionInboxInfo,
  ShellInfo,
  ShellOutputOutput,
} from "@opencode/client/promise"
import { ClientError } from "@opencode/client/promise"
import { Event } from "@opencode/schema/event"
import { SessionMessage } from "@opencode/schema/session-message"
import { blockerStatus, pickBlockerView } from "../chat/blocker"
import { writeOutput } from "./stream"
import { createFragments, fragmentRef, type Fragments } from "./fragment"
import { toolImageCommits, userImageCommits, type ImageCommit } from "./image"
import { messagePrompt } from "../chat/session"
import { createSubagentTracker, toolCommit } from "./subagent"
import { commandRun, LONG, type Process } from "../chat/activity"
import { changedPaths, editedTotal, liveStep, looksAround, plainRows, samePath, scriptCalls } from "../chat/step"
import { createPace } from "./pace"
import { normalizeTool, text, toolOutputText } from "../chat/tool"
import { isToolEvent, permissionTool, streamPartKey, toolFromEvent } from "./tool"
import { REPLAY_LIMIT } from "../chat/types"
import type {
  Activity,
  FooterApi,
  FooterPatch,
  FooterView,
  LiveStep,
  PendingPermission,
  PendingForm,
  QueuedPrompt,
  Launch,
  Delivery,
  Prompt,
  PromptPart,
  StreamCommit,
} from "../chat/types"

type Trace = {
  write(type: string, data?: unknown): void
}

type StreamInput = {
  sdk: OpenCodeClient
  reconnect?: (signal: AbortSignal) => Promise<OpenCodeClient>
  onClient?: (sdk: OpenCodeClient) => void
  location?: LocationRef
  sessionID: string
  thinking: () => boolean
  tools?: () => boolean
  /** Whether everything prints in full: thoughts as they are written, and all that commands print. */
  full?: () => boolean
  /** Whether a reply that arrives all at once is written out at reading speed. */
  smooth?: () => boolean
  replay?: boolean
  replayLimit?: number
  footer: FooterApi
  onSessionTitle?: (title: string) => void
  trace?: Trace
  signal?: AbortSignal
  onCatalogRefresh?: (signal?: AbortSignal) => unknown
  contextLimit?: (model: NonNullable<Launch["model"]>) => number | undefined
}

export type TurnInput = {
  agent: string | undefined
  model: Launch["model"]
  variant: string | undefined
  prompt: Prompt
  signal?: AbortSignal
}

export type Transport = {
  runPromptTurn(input: TurnInput, admitted?: () => void): Promise<void>
  admitPromptTurn(input: TurnInput, delivery: Delivery): Promise<void>
  compact(): Promise<void>
  waitForIdle(): Promise<void>
  interruptActiveTurn(): Promise<void>
  selectSubagent(sessionID: string | undefined): void
  /** Shows the rest of a reply that is being written out. */
  hurry(): void
  close(): Promise<void>
  settleForm?(sessionID: string, formID: string): void
}

type Wait = {
  messageID: string
  failureMessageID: string
  promoted: boolean
  promotionObserved: boolean
  interrupted: boolean
  failureRendered: boolean
  terminalError?: Error
}

// One active session.shell call. The HTTP response is the completion signal;
// id correlates the live shell events once shell.started is observed, and
// abort cancels the blocking request when the user interrupts the turn.
type ShellWait = {
  eventID: string
  messageID: string
  id?: string
  resolve: () => void
  abort: () => void
}

type StreamEvent = EventSubscribeOutput
type PromptFilePart = Extract<PromptPart, { type: "file" }>

type Attempt = {
  client: OpenCodeClient
  signal: AbortSignal
  generation: number
}

type PendingPrompt = QueuedPrompt & { files: SessionMessageUser["files"] }

/** The activity that is not printed yet, because more can still join it. */
type Held = {
  id: string
  messageID: string
  thought?: { parts: Map<string, string>; started?: number; ended?: number }
  looks: Map<string, SessionMessageAssistantTool>
  runs: Map<string, Run>
}

/** A command of the held activity. `parent` is the call it belongs to: itself, or the script that ran it. */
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

type State = {
  permissions: PendingPermission[]
  forms: PendingForm[]
  globalForms: PendingForm[]
  view: FooterView
  messageIDs: Set<string>
  // The session's agent, and the one each sent message went to. Sent messages do not record it themselves.
  agent?: string
  userAgents: Map<string, string>
  // Delivery can arrive before the admission response supplies the user content.
  promotedMessages: Set<string>
  imageIDs: Set<string>
  fragments: Fragments
  tools: Map<string, SessionMessageAssistantTool>
  held?: Held
  thoughts: Set<string>
  shells: Map<string, Shell>
  toolSources: Map<string, SessionMessageAssistantTool>
  finishedTools: Set<string>
  toolMessages: Set<string>
  quietText: Map<string, Array<{ partID: string; text: string }>>
  skillMessages: Set<string>
  shellCommands: Map<string, string>
  shellStarted: Set<string>
  shellEnded: Set<string>
  /** What a stopped shell wrote, which the server no longer has. */
  stoppedOutput: Map<string, ShellOutputOutput["data"]>
  shellWait?: ShellWait
  wait?: Wait
  connected: boolean
  closed: boolean
  initial: boolean
  rootActive: boolean
  /** Bumped on every root execution lifecycle event; guards paints against stale acks. */
  executionEpoch: number
  errors: Set<string>
  pending: Map<string, PendingPrompt>
  admitted: Set<string>
  stepModel: Launch["model"]
  activeCompaction?: string
  /** The model call that failed and will be tried again. */
  retry?: LiveStep
  sessionCost?: number
  fallbackCost?: number
  lastUsage?: { tokens: number; percent?: number; cacheHitPercent?: number }
}

export function formatUnknownError(error: unknown): string {
  if (typeof error === "string") return error
  if (error instanceof Error) return error.message || error.name
  if (error && typeof error === "object") {
    const message = "message" in error ? error.message : undefined
    if (typeof message === "string" && message.trim()) return message
    const tag = "_tag" in error ? error._tag : undefined
    if (typeof tag === "string" && tag.trim()) return tag
  }
  return "unknown error"
}

function sessionID(event: StreamEvent) {
  if (event.type === "form.created") return event.data.form.sessionID
  return "sessionID" in event.data && typeof event.data.sessionID === "string" ? event.data.sessionID : undefined
}

function sameLocation(left: LocationRef | undefined, right: LocationRef | undefined) {
  return !!left && !!right && left.directory === right.directory
}

function globalForm(form: FormInfo, location: LocationRef): PendingForm {
  return { ...form, location: { directory: location.directory } }
}

function errorMessage(error: { message?: string; _tag?: string }) {
  return error.message || error._tag || "Session execution failed"
}

function pendingPrompt(item: SessionInboxInfo): PendingPrompt | undefined {
  if (item.type !== "user") return undefined
  return {
    messageID: item.id,
    prompt: { messageID: item.id, ...messagePrompt(item.payload) },
    files: item.payload.files,
    delivery: item.delivery,
    ...(item.payload.skills?.length
      ? { skills: item.payload.skills.map((skill) => ({ id: skill.id, name: skill.name })) }
      : {}),
  }
}

function wait(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, delay)
    signal.addEventListener("abort", done, { once: true })
    function done() {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
  })
}

function nextEvent(stream: AsyncIterator<StreamEvent>, signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Event stream aborted"))
  return new Promise<IteratorResult<StreamEvent>>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort)
      reject(signal.reason ?? new Error("Event stream aborted"))
    }
    signal.addEventListener("abort", abort, { once: true })
    void stream.next().then(
      (next) => {
        signal.removeEventListener("abort", abort)
        resolve(next)
      },
      (error) => {
        signal.removeEventListener("abort", abort)
        reject(error)
      },
    )
  })
}

function promptFileMention(part: PromptFilePart) {
  if (!part.source?.text) return
  return {
    start: part.source.text.start,
    end: part.source.text.end,
    text: part.source.text.value,
  }
}

function promptFiles(next: TurnInput) {
  return next.prompt.parts.flatMap((part) =>
    part.type === "file"
      ? [
          {
            uri: part.url,
            name: part.filename,
            ...(part.description === undefined ? {} : { description: part.description }),
            mention: promptFileMention(part),
          },
        ]
      : [],
  )
}

function promptAgents(next: TurnInput) {
  return next.prompt.parts.flatMap((part) =>
    part.type === "agent"
      ? [
          {
            name: part.name,
            mention: part.source
              ? { start: part.source.start, end: part.source.end, text: part.source.value }
              : undefined,
          },
        ]
      : [],
  )
}

function promptSkills(next: TurnInput) {
  return next.prompt.parts.flatMap((part) =>
    part.type === "skill"
      ? [
          {
            id: part.id,
            mention: part.source
              ? { start: part.source.start, end: part.source.end, text: part.source.value }
              : undefined,
          },
        ]
      : [],
  )
}

// Direct shell calls use one "start" commit rendering `$ command` and one "progress"
// commit rendering the merged output (see toolEntryBody in tool.ts).
function shellCommit(
  id: string,
  command: string,
  next: Pick<StreamCommit, "text" | "phase" | "toolState" | "toolError">,
): StreamCommit {
  return {
    kind: "tool",
    source: "tool",
    partID: `shell:${id}`,
    tool: "shell",
    shell: { command },
    ...next,
  }
}

function shellTerminal(
  id: string,
  command: string,
  shell: { status: string; exit?: number | string },
  output: { output: string; cursor: number; size: number; truncated: boolean },
) {
  const incomplete = output.truncated || output.cursor < output.size
  const text = `${output.output}${incomplete ? `${output.output.endsWith("\n") || !output.output ? "" : "\n"}[output truncated]` : ""}`
  const error =
    shell.status === "exited" && shell.exit === 0
      ? undefined
      : shell.status === "exited"
        ? `Shell exited with code ${shell.exit ?? "unknown"}`
        : `Shell ${shell.status}`
  if (!error) return [shellCommit(id, command, { text, phase: "progress", toolState: "completed" })]
  return [
    ...(text ? [shellCommit(id, command, { text, phase: "progress", toolState: "running" })] : []),
    shellCommit(id, command, { text: error, phase: "final", toolState: "error", toolError: error }),
  ]
}

function messageIDFromEvent(id: string) {
  return SessionMessage.ID.fromEvent(Event.ID.make(id))
}

function eventIDFromMessage(id: SessionMessage.ID) {
  return Event.ID.make(id.replace(/^msg_/, "evt_"))
}

const catalogEvents = new Set([
  "provider.updated",
  "model.updated",
  "integration.updated",
  "credential.switched",
  "agent.updated",
  "command.updated",
  "skill.updated",
  "reference.updated",
])

// Bookkeeping rows (idle, switches, system) render nothing, so they don't count toward the replay limit.
const replayedTypes = new Set<SessionMessageInfo["type"]>(["user", "assistant", "compaction", "skill", "shell"])

// session.shell resolves after the command settled server-side; the matching
// live shell.ended event usually lands within the same tick, but hold the turn
// briefly so the output commit renders inside it.
const SHELL_OUTPUT_GRACE_MS = 1500

// The live line above the prompt: how long a call runs before it shows, and how its output is read.
const LIVE_DELAY = 80
const SHELL_POLL = 300
const SHELL_PAGE = 64 * 1024
/** The most of a command's output that is kept, from its end. */
const SHELL_KEEP = 256 * 1024
/** How long the last of a command's output may hold up what comes after it. */
const SHELL_LAST = 500

function retryStep(retry: NonNullable<SessionMessageAssistant["retry"]>): LiveStep {
  return { text: retry.error.message, retry: { at: retry.at, attempt: retry.attempt } }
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

function skillCommit(messageID: string, name: string, skillID = messageID): StreamCommit {
  return {
    kind: "system",
    source: "system",
    messageID,
    partID: `skill:${skillID}`,
    text: `▪ Skill "${name}"`,
    phase: "start",
  }
}

function skillCommits(messageID: string, skills: QueuedPrompt["skills"] = []) {
  return Array.from(new Map(skills.map((skill) => [skill.id, skill])).values(), (skill) =>
    skillCommit(messageID, skill.name, skill.id),
  )
}

function compactionCommit(messageID: string): StreamCommit {
  return {
    kind: "system",
    source: "system",
    messageID,
    partID: "compaction:header",
    text: "Compaction",
    phase: "start",
    compaction: true,
  }
}

function compactionSummary(messageID: string, text: string, phase: "progress" | "final"): StreamCommit {
  return {
    kind: "assistant",
    source: "assistant",
    messageID,
    partID: "compaction:summary",
    text,
    phase,
  }
}

function compactionError(messageID: string, text: string): StreamCommit {
  return {
    kind: "error",
    source: "system",
    messageID,
    partID: "compaction:error",
    text,
    phase: "start",
  }
}

async function resolveSelectedModel(
  input: StreamInput,
  sdk: OpenCodeClient,
  next: Pick<TurnInput, "model" | "variant" | "signal">,
) {
  if (next.model) return { providerID: next.model.providerID, id: next.model.modelID, variant: next.variant }
  if (!next.variant) return

  const session = await sdk.session
    .get({ sessionID: input.sessionID }, { signal: next.signal })
    .then((response) => response.model)
  if (session) return { ...session, variant: next.variant }

  const fallback = await sdk.model
    .default(
      input.location
        ? {
            location: {
              directory: input.location.directory,
            },
          }
        : undefined,
      { signal: next.signal },
    )
    .then((response) => response.data)
  if (!fallback) return
  return { providerID: fallback.providerID, id: fallback.id, variant: next.variant }
}

export async function createTransport(input: StreamInput): Promise<Transport> {
  const controller = new AbortController()
  let sdk = input.sdk
  let generation = 0
  let activeAttempt: Attempt | undefined
  let settlementClient: OpenCodeClient | undefined
  input.signal?.addEventListener("abort", () => controller.abort(), { once: true })
  const state: State = {
    permissions: [],
    forms: [],
    globalForms: [],
    view: { type: "prompt" },
    messageIDs: new Set(),
    userAgents: new Map(),
    promotedMessages: new Set(),
    imageIDs: new Set(),
    fragments: createFragments(),
    tools: new Map(),
    thoughts: new Set(),
    shells: new Map(),
    toolSources: new Map(),
    finishedTools: new Set(),
    toolMessages: new Set(),
    quietText: new Map(),
    skillMessages: new Set(),
    shellCommands: new Map(),
    shellStarted: new Set(),
    shellEnded: new Set(),
    stoppedOutput: new Map(),
    connected: false,
    closed: false,
    initial: true,
    rootActive: false,
    executionEpoch: 0,
    errors: new Set(),
    pending: new Map(),
    admitted: new Set(),
    stepModel: undefined,
  }
  let readyResolve!: () => void
  let readyReject!: (error: unknown) => void
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve
    readyReject = reject
  })
  const abortReady = () => readyReject(new Error("Mini closed before the event stream connected"))
  controller.signal.addEventListener("abort", abortReady, { once: true })
  const offFooterClose = input.footer.onClose(() => controller.abort())
  const waitUntilConnected = async (signal?: AbortSignal) => {
    const abort = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    while (!state.connected) {
      if (state.closed || controller.signal.aborted || input.footer.isClosed || signal?.aborted)
        throw new Error("Event stream aborted")
      await wait(25, abort)
    }
  }
  const current = (attempt: Attempt) =>
    !state.closed &&
    !controller.signal.aborted &&
    !attempt.signal.aborted &&
    attempt.generation === generation &&
    attempt.client === sdk

  const subagents = createSubagentTracker({
    sessionID: input.sessionID,
    thinking: input.thinking,
    directory: input.location?.directory,
    signal: controller.signal,
    emit: () => {
      if (state.closed || input.footer.isClosed) return
      const snapshot = subagents.snapshot()
      writeOutput(
        { footer: input.footer, trace: input.trace },
        { commits: [], updates: [{ type: "stream.subagent", state: snapshot }] },
      )
      syncBlockers()
    },
  })
  controller.signal.addEventListener("abort", () => subagents.close(), { once: true })

  // The one "go idle" transition, shared by settlement, terminal events, and the
  // interrupt ack so the flag and the paint cannot drift apart.
  const paintIdle = (status: string) => {
    state.rootActive = false
    write([], { phase: "idle", status })
    showLive()
  }

  const write = (
    next: StreamCommit[],
    patch?: Pick<FooterPatch, "phase" | "status" | "usage">,
    // Goes above the held activity, which stays held.
    aside = false,
  ) => {
    if (state.closed || controller.signal.aborted || input.footer.isClosed) return
    const settling = !aside && state.held && (next.length > 0 || patch?.phase === "idle")
    const commits = settling ? [heldCommit(state.held!), ...next] : next
    writeOutput(
      { footer: input.footer, trace: input.trace },
      { commits, updates: patch ? [{ type: "stream.patch", patch }] : undefined },
    )
    if (settling) showLive()
  }

  // Takes the held activity, as it is now. Whatever prints next goes below it.
  const heldCommit = (held: Held): StreamCommit => {
    if (held.thought) {
      held.thought.ended ??= Date.now()
      // OpenCode may say that a thought ended only after the reply has begun.
      for (const key of held.thought.parts.keys()) state.thoughts.add(key)
    }
    for (const [key, run] of held.runs) {
      run.left ??= "background"
      state.finishedTools.add(key)
    }
    const activity = activityOf(held)
    // The entry has their output now, also of one that goes on in the background.
    for (const [key, run] of held.runs) {
      const shell = shellOf(key, run)
      if (shell) state.shells.delete(shell.id)
    }
    state.held = undefined
    return {
      kind: "tool",
      source: "tool",
      text: "",
      phase: "final",
      messageID: held.messageID,
      partID: `activity:${held.id}`,
      activity,
      toolState: "completed",
    }
  }

  const activityOf = (held: Held, looking: SessionMessageAssistantTool[] = []): Activity => ({
    id: held.id,
    directory: input.location?.directory,
    thought: held.thought && {
      text: [...held.thought.parts.values()].filter(Boolean).join("\n\n"),
      started: held.thought.started,
      ended: held.thought.ended,
    },
    looks: [...held.looks.values(), ...looking],
    commands: [...held.runs].map(([key, run]) => {
      const command = commandRun(run.call, key, shellOf(key, run))
      const output = command.output || run.output
      if (command.status !== "running" || !run.left) return { ...command, output }
      if (run.left === "stopped") return { ...command, output, status: "failed", ended: Date.now(), detail: "stopped" }
      return { ...command, output, status: "done", ended: Date.now(), detail: "running in the background" }
    }),
  })

  /** The held activity, or a new one below whatever was held when `joins` says it can't go on. */
  const hold = (messageID: string, id: string, joins: (held: Held) => boolean): Held => {
    if (state.held && joins(state.held)) return state.held
    if (state.held) {
      write([heldCommit(state.held)])
      // At once, or its rows show both here and in the chat until the next ones do.
      showLive()
    }
    return (state.held = { id: `${messageID}:${id}`, messageID, looks: new Map(), runs: new Map() })
  }

  /** Whether a thought is held to print as one row. One that isn't stays that way if the settings change meanwhile. */
  const holdsThought = (messageID: string, partID: string) => {
    if (input.thinking() && !input.full?.()) return true
    state.thoughts.add(streamPartKey(messageID, partID))
    return false
  }

  const think = (messageID: string, partID: string, text: string, time: { started?: number; ended?: number }) => {
    const key = streamPartKey(messageID, partID)
    if (state.thoughts.has(key)) return
    // Thoughts in a row read as one.
    const held = hold(messageID, partID, (held) => !!held.thought && held.looks.size === 0)
    held.thought ??= { parts: new Map(), started: time.started }
    held.thought.parts.set(key, text)
    held.thought.ended = time.ended
    if (time.ended !== undefined) state.thoughts.add(key)
    showLiveSoon()
  }

  const look = (messageID: string, key: string, part: SessionMessageAssistantTool) =>
    hold(messageID, part.id, () => true).looks.set(key, part)

  const run = (messageID: string, key: string, call: SessionMessageAssistantTool, parent: string) => {
    const held = state.held?.runs.has(key) ? state.held : hold(messageID, call.id, (held) => held.runs.size > 0)
    held.runs.set(key, { ...held.runs.get(key), call, parent })
  }

  // OpenCode names the call that started a process, but a script has one call for all of its commands, so those are told
  // apart by what they run, in order.
  const shellOf = (key: string, run: Run): Shell | undefined => {
    const command = run.call.state.status === "streaming" ? "" : text(run.call.state.input.command)
    const shells = [...state.shells.values()].filter((shell) => shell.callID === run.parent)
    const shell =
      shells.find((shell) => shell.run === key) ?? shells.find((shell) => !shell.run && shell.command === command)
    if (shell) shell.run = key
    return shell
  }

  const shellStarted = (info: ShellInfo) => {
    if (info.metadata.sessionID !== input.sessionID || typeof info.metadata.callID !== "string") return
    const known = state.shells.get(info.id)
    state.shells.set(info.id, {
      ...(known ?? { output: "", cut: false, cursor: 0 }),
      id: info.id,
      callID: info.metadata.callID,
      command: info.command,
      status: info.status,
      started: info.time.started,
      ended: info.time.completed,
      exit: info.exit,
    })
  }

  /** Reads what a command has printed since the last time. */
  const readShell = (shell: Shell): Promise<void> =>
    (shell.reading ??= (async () => {
      while (!controller.signal.aborted) {
        const page = await sdk.shell.output(
          {
            id: shell.id,
            cursor: shell.cursor,
            limit: SHELL_PAGE,
            location: input.location && { directory: input.location.directory },
          },
          { signal: controller.signal },
        )
        const output = shell.output + page.data.output
        shell.output = output.slice(-SHELL_KEEP)
        shell.cut ||= page.data.truncated || output.length > SHELL_KEEP
        shell.cursor = page.data.cursor
        // Only the end is kept, so a flood of output is skipped rather than read.
        if (page.data.size - shell.cursor > SHELL_KEEP) {
          shell.cursor = page.data.size - SHELL_KEEP
          shell.output = ""
          shell.cut = true
        }
        if (!page.data.output || shell.cursor >= page.data.size) return
      }
    })()
      .catch(() => {})
      .finally(() => (shell.reading = undefined)))

  let liveTimer: ReturnType<typeof setTimeout> | undefined
  let liveShown = false

  // A call that ends at once never shows, so the prompt does not jump for it.
  const showLiveSoon = () => {
    liveTimer ??= setTimeout(showLive, LIVE_DELAY)
  }

  const showLive = () => {
    clearTimeout(liveTimer)
    liveTimer = undefined
    if (state.closed || controller.signal.aborted || input.footer.isClosed) return
    const directory = input.location?.directory
    // A script shows as the calls it is making. A command has its place in the held activity.
    const running = (state.rootActive ? [...state.tools.values()] : [])
      .flatMap((part) => {
        const calls = part.name === "execute" ? scriptCalls(part) : []
        return calls.length > 0 ? calls.filter((call) => call.state.status === "running").map(normalizeTool) : [part]
      })
      .filter((part) => part.name !== "shell" || part.state.status === "streaming")
    // Reads and searches that still run share the row they will print in.
    const looking = running.filter((part) => looksAround(part) && part.state.status !== "streaming")
    const held = state.rootActive ? state.held : undefined
    const activity = held
      ? activityOf(held, looking)
      : looking.length > 0
        ? { id: "looking", directory, looks: looking, commands: [] }
        : undefined
    const steps = [
      ...(state.rootActive && state.retry ? [state.retry] : []),
      ...running.filter((part) => !looking.includes(part)).map((part) => liveStep(part, directory)),
    ]
    followShells()
    if (steps.length === 0 && !activity && !liveShown) return
    liveShown = steps.length > 0 || activity !== undefined
    input.footer.event({ type: "stream.tools", steps, activity })
  }

  let followTimer: ReturnType<typeof setTimeout> | undefined
  // The server does not send what a command prints until it ends, so ask for it once the command is taking long.
  const followShells = () => {
    clearTimeout(followTimer)
    if (!state.held || !state.rootActive) return
    const shells = [...state.held.runs].flatMap(([key, run]) => shellOf(key, run) ?? [])
    const running = shells.filter((shell) => shell.ended === undefined)
    if (running.length === 0) return
    const age = Date.now() - Math.min(...running.map((shell) => shell.started))
    followTimer = setTimeout(
      () =>
        void Promise.all(
          running.filter((shell) => Date.now() - shell.started >= LONG).map((shell) => readShell(shell)),
        ).then(showLive),
      Math.max(SHELL_POLL, LONG - age),
    )
  }

  let syncedPending: string[] | undefined
  const syncPending = () => {
    const prompts = [...state.pending.values()]
    const ids = prompts.map((item) => `${item.messageID}:${item.delivery}`)
    if (syncedPending?.length === ids.length && syncedPending.every((id, index) => id === ids[index])) return
    syncedPending = ids
    input.trace?.write("ui.patch", { pending: prompts.length })
    input.footer.event({ type: "queued.prompts", prompts })
  }

  const freshImages = (commits: ImageCommit[], render = true) =>
    commits.filter((commit) => {
      const key = streamPartKey(commit.messageID, commit.partID)
      if (state.imageIDs.has(key)) return false
      state.imageIDs.add(key)
      return render
    })

  const renderUser = (
    messageID: string,
    text: string,
    files: SessionMessageUser["files"],
    skills: QueuedPrompt["skills"],
    render = true,
  ) => {
    const visible = state.messageIDs.has(messageID)
    state.messageIDs.add(messageID)
    const agent = state.userAgents.get(messageID) ?? state.agent
    if (agent) state.userAgents.set(messageID, agent)
    const images = freshImages(userImageCommits(messageID, files, agent), render)
    if (!render) return
    write([
      ...(!visible && showTools() ? skillCommits(messageID, skills) : []),
      ...(!visible && text.trim()
        ? [{ kind: "user", source: "system", text, phase: "start", messageID, agent } as const]
        : []),
      ...images,
    ])
  }

  const mergePending = (item: SessionInboxInfo) => {
    const prompt = pendingPrompt(item)
    if (!prompt) return
    if (state.promotedMessages.has(prompt.messageID)) {
      renderUser(prompt.messageID, prompt.prompt.text, prompt.files, prompt.skills)
      return
    }
    state.admitted.add(prompt.messageID)
    state.pending.set(prompt.messageID, prompt)
    syncPending()
  }

  const promoteWait = (wait: Wait, observed: boolean, messageID = wait.messageID) => {
    const transition = messageID !== wait.failureMessageID || (observed ? !wait.promotionObserved : !wait.promoted)
    wait.promoted = true
    if (observed) wait.promotionObserved = true
    if (!transition) return
    wait.failureMessageID = messageID
    wait.failureRendered = false
    wait.terminalError = undefined
  }

  const syncBlockers = () => {
    if (state.closed || controller.signal.aborted || input.footer.isClosed) return
    const descendant = subagents.snapshot()
    const next = pickBlockerView({
      permission: state.permissions[0] ?? descendant.permissions[0],
      form: state.forms[0] ?? descendant.forms[0] ?? state.globalForms[0],
    })
    if (next.type === "prompt" && state.view.type === "prompt") return
    if (next.type !== "prompt" && state.view.type === next.type && next.request.id === state.view.request.id) return
    state.view = next
    writeOutput(
      { footer: input.footer, trace: input.trace },
      {
        commits: [],
        updates: [
          {
            type: "stream.patch",
            patch:
              next.type === "prompt"
                ? { phase: state.rootActive ? "running" : "idle", status: blockerStatus(next) }
                : { status: blockerStatus(next) },
          },
          { type: "stream.view", view: next },
        ],
      },
    )
  }

  const sourcePending = (key: string) =>
    state.permissions.some(
      (request) =>
        request.source?.type === "tool" && streamPartKey(request.source.messageID, request.source.id) === key,
    )

  const pruneToolSources = () => {
    for (const key of state.toolSources.keys()) {
      if (!state.tools.has(key) && !sourcePending(key)) state.toolSources.delete(key)
    }
  }

  const showTools = () => input.tools?.() !== false
  // Text held back while tools were hidden stays held to the end of its step, so it prints in order.
  const holdsText = (messageID: string) => !showTools() || state.quietText.has(messageID)

  // The newest held text shows above the prompt, where it can go away again if a hidden tool call follows it.
  let heldShown = false
  const showHeld = () => {
    const [messageID, parts] = [...state.quietText].at(-1) ?? []
    const text = parts?.flatMap((part) => part.text || []).join("\n\n")
    if ((!text && !heldShown) || input.footer.isClosed) return
    heldShown = !!text
    input.footer.event({
      type: "stream.held",
      commit: text
        ? { kind: "assistant", source: "assistant", text, phase: "progress", messageID, partID: "held" }
        : undefined,
    })
  }

  const rememberToolMessage = (messageID: string) => {
    state.toolMessages.add(messageID)
    state.quietText.delete(messageID)
    showHeld()
  }

  const bufferQuietText = (messageID: string, partID: string, text: string, replace: boolean) => {
    if (state.toolMessages.has(messageID)) return
    const parts = state.quietText.get(messageID) ?? []
    const current = parts.find((part) => part.partID === partID)
    if (current) {
      current.text = replace ? text : current.text + text
      showHeld()
      return
    }
    parts.push({ partID, text })
    state.quietText.set(messageID, parts)
    showHeld()
  }

  const flushQuietText = (messageID: string) => {
    const parts = state.quietText.get(messageID)
    state.quietText.delete(messageID)
    showHeld()
    if (!parts || state.toolMessages.has(messageID)) return
    for (const part of parts) state.fragments.print({ messageID, partID: part.partID })
    write(
      parts
        .filter((part) => part.text)
        .map((part) => ({
          kind: "assistant" as const,
          source: "assistant" as const,
          text: part.text,
          phase: "progress" as const,
          messageID,
          partID: part.partID,
        })),
    )
  }

  const renderTool = (messageID: string, item: SessionMessageAssistantTool, render = true) => {
    const part = normalizeTool(item)
    // Calls that nothing will show, now that tools are hidden, still hold back the text before them.
    if (!showTools()) rememberToolMessage(messageID)
    // Text held back before tools were turned on goes first.
    else flushQuietText(messageID)
    const key = streamPartKey(messageID, part.id)
    if (state.finishedTools.has(key)) {
      if (sourcePending(key)) state.toolSources.set(key, part)
      else state.toolSources.delete(key)
      return
    }
    state.toolSources.set(key, part)
    const over = part.state.status === "completed" || part.state.status === "error"
    // First, as what prints below also draws again what still runs.
    if (over) state.tools.delete(key)
    else state.tools.set(key, part)
    if (part.name === "execute" && part.state.status !== "streaming") renderScript(messageID, part, render)
    else renderCall(messageID, part, render, part.id)
    if (!over) return showLiveSoon()
    state.finishedTools.add(key)
    if (!sourcePending(key)) state.toolSources.delete(key)
    const images = freshImages(toolImageCommits(part, messageID), render)
    if (images.length > 0) write(images)
    showLive()
  }

  /** One call, or what it is so far. `script` is the call that made it, for one that a script made. */
  const renderCall = (messageID: string, part: SessionMessageAssistantTool, render: boolean, script: string) => {
    const key = streamPartKey(messageID, part.id)
    const call = normalizeTool(part)
    if (state.finishedTools.has(key)) return
    const over = call.state.status === "completed" || call.state.status === "error"
    if (over) state.finishedTools.add(key)
    if (call.name === "shell" && call.state.status !== "streaming") {
      if (render) run(messageID, key, call, script)
      return
    }
    if (!over || !render) return
    if (looksAround(call) && call.state.status === "completed") return void look(messageID, key, call)
    // What a script read only to change it says nothing new.
    const own = streamPartKey(messageID, `${script}:`)
    const paths = changedPaths(call)
    for (const [key, read] of state.held?.looks ?? []) {
      const path = read.name === "read" && read.state.status !== "streaming" ? text(read.state.input.path) : ""
      if (key.startsWith(own) && paths.some((changed) => samePath(changed, path))) state.held!.looks.delete(key)
    }
    if (state.held && !state.held.thought && state.held.looks.size + state.held.runs.size === 0) state.held = undefined
    write(
      [{ ...toolCommit(call, messageID, input.location?.directory), script }],
      undefined,
      looksAround(call) || commandsRun(),
    )
  }

  /** The turn was interrupted, and its commands with it. */
  const stopRuns = () => {
    for (const run of state.held?.runs.values() ?? []) run.left ??= "stopped"
  }

  const commandsRun = () =>
    !!state.held && [...state.held.runs.values()].some((run) => run.call.state.status === "running" && !run.left)

  /** A script as the calls it made and the files it changed, each as it comes. */
  const renderScript = (messageID: string, part: SessionMessageAssistantTool, render: boolean) => {
    const calls = scriptCalls(part)
    for (const call of calls) renderCall(messageID, call, render, part.id)
    if (part.state.status === "running" || !render) return
    const runs = [...(state.held?.runs.values() ?? [])].filter((run) => run.parent === part.id)
    for (const run of runs) run.left = part.state.status === "error" ? "stopped" : "background"
    const known = [...state.shells.values()].some((shell) => shell.callID === part.id)
    if (runs.length > 0 && !known) runs.at(-1)!.output = scriptOutput(part)
    const commit = toolCommit(part, messageID, input.location?.directory)
    const edited = editedTotal(calls)
    if (edited) write([{ ...commit, part: undefined, partID: `${commit.partID}:total`, edited }], undefined, true)
    if (part.state.status === "streaming") return
    const failed = part.state.status === "error" || part.state.metadata?.error === true
    // A script that fails without a call failing, for a syntax error say, still says why.
    if (calls.length > 0 && (!failed || calls.some((call) => call.state.status === "error"))) return
    // Its calls have their own entries, so this one is about the script alone.
    write([{ ...commit, part: { ...part, state: { ...part.state, metadata: { error: failed } } } }])
  }

  const renderMessage = (message: SessionMessageInfo, render: boolean, writing = false) => {
    if (message.type === "user") {
      const waiting = state.wait?.messageID === message.id
      const admitted = state.admitted.delete(message.id)
      if (state.wait && (admitted || (waiting && state.wait.failureMessageID === message.id)))
        promoteWait(state.wait, false, message.id)
      if (state.pending.delete(message.id)) syncPending()
      state.promotedMessages.add(message.id)
      renderUser(message.id, message.text, message.files, message.skills, render)
      return
    }
    if (message.type === "skill") {
      if (state.wait?.messageID === message.id) promoteWait(state.wait, false)
      if (!render || !showTools() || state.skillMessages.has(message.id)) {
        state.skillMessages.add(message.id)
        return
      }
      state.skillMessages.add(message.id)
      write([skillCommit(message.id, message.name)])
      return
    }
    if (message.type === "shell") {
      state.shellCommands.set(message.shellID, message.command)
      if (state.shellWait?.messageID === message.id) state.shellWait.id = message.shellID
      const completed = message.time.completed !== undefined
      if (!render) {
        // Suppressed history: mark settled shells rendered so live redelivery
        // stays silent. A still-running shell stays unmarked and renders in
        // full when its live shell.ended event arrives.
        if (completed) {
          state.shellStarted.add(message.shellID)
          state.shellEnded.add(message.shellID)
        }
        return
      }
      if (!state.shellStarted.has(message.shellID)) {
        state.shellStarted.add(message.shellID)
        write([
          shellCommit(message.shellID, message.command, {
            text: "running shell",
            phase: "start",
            toolState: "running",
          }),
        ])
      }
      if (completed && message.output && !state.shellEnded.has(message.shellID)) {
        state.shellEnded.add(message.shellID)
        write(
          shellTerminal(
            message.shellID,
            message.command,
            message,
            state.stoppedOutput.get(message.shellID) ?? message.output,
          ),
        )
      }
      if (completed && state.shellWait?.id === message.shellID) state.shellWait.resolve()
      return
    }
    if (message.type === "compaction") {
      const visible = state.messageIDs.has(message.id)
      state.messageIDs.add(message.id)
      if (message.status === "running") state.activeCompaction = message.id
      if (message.status !== "running" && state.activeCompaction === message.id) state.activeCompaction = undefined
      if (visible) return
      if (message.status === "failed") {
        if (render && message.error.type !== "aborted")
          write([compactionCommit(message.id), compactionError(message.id, message.error.message)])
        return
      }
      const fragment = { messageID: message.id, partID: "compaction:summary" }
      const show = render || message.status === "running"
      state.fragments.project(fragment, message.summary, show)
      if (!show) return
      write([
        compactionCommit(message.id),
        ...(message.summary ? [compactionSummary(message.id, message.summary, "progress")] : []),
        ...(message.status === "completed" ? [compactionSummary(message.id, "", "final")] : []),
      ])
      return
    }
    if (message.type !== "assistant") return
    state.messageIDs.add(message.id)
    const hasTools = message.content.some((item) => item.type === "tool")
    if (hasTools) rememberToolMessage(message.id)
    // The stored message has all the text that was held back. It prints below, or is held again while tools are hidden and
    // its step goes on.
    const hold = writing && !showTools() && !hasTools
    state.quietText.delete(message.id)
    showHeld()
    let textOrdinal = 0
    let reasoningOrdinal = 0
    for (const item of message.content) {
      if (item.type === "text") {
        const fragment = fragmentRef(message.id, "text", textOrdinal++)
        const visible = render && (showTools() || !hasTools)
        const update = state.fragments.project(fragment, item.text, visible, hold)
        const shown = showTools() ? update.previous : update.printed
        if (hold) {
          bufferQuietText(message.id, fragment.partID, item.text.slice(shown.length), true)
          continue
        }
        if (visible && item.text.length > shown.length)
          write([
            {
              kind: "assistant",
              source: "assistant",
              text: item.text.slice(shown.length),
              phase: "progress",
              messageID: message.id,
              partID: fragment.partID,
            },
          ])
        continue
      }
      if (item.type === "reasoning") {
        const fragment = fragmentRef(message.id, "reasoning", reasoningOrdinal++)
        const update = state.fragments.project(fragment, item.text, render)
        if (!input.full?.()) {
          const ended = item.time?.completed ?? (writing ? undefined : (item.time?.created ?? 0))
          if (render && input.thinking())
            think(message.id, fragment.partID, item.text, { started: item.time?.created, ended })
          else state.thoughts.add(streamPartKey(message.id, fragment.partID))
          continue
        }
        if (render && input.thinking() && item.text.length > update.previous.length)
          write([
            {
              kind: "reasoning",
              source: "reasoning",
              text: update.previous.length === 0 ? `Thinking: ${item.text}` : item.text.slice(update.previous.length),
              phase: "progress",
              messageID: message.id,
              partID: fragment.partID,
            },
          ])
        continue
      }
      renderTool(message.id, item, render)
    }
    if (message.error && !state.errors.has(message.id)) {
      state.errors.add(message.id)
      if (!render) return
      if (state.wait) state.wait.failureRendered = true
      write([
        {
          kind: "error",
          source: "system",
          text: errorMessage(message.error),
          phase: "start",
          messageID: message.id,
        },
      ])
    }
  }

  const projectedMessages = async (client: OpenCodeClient, signal: AbortSignal) => {
    const limit = input.replayLimit ?? REPLAY_LIMIT
    const listed: SessionMessageInfo[] = []
    let cursor: string | undefined
    let agent: string | undefined
    while (true) {
      const size = Math.min(limit - listed.length, 200)
      const page = await client.message.list(
        cursor
          ? { sessionID: input.sessionID, limit: size, cursor }
          : { sessionID: input.sessionID, limit: size, order: "desc" },
        { signal },
      )
      // Newest first: a sent message went to the agent that replied next, or the one a switch replaced.
      for (const message of page.data) {
        if (message.type === "assistant") agent = message.agent
        if (message.type === "agent-switched") agent = message.previous
        if (message.type === "user" && agent) state.userAgents.set(message.id, agent)
      }
      listed.push(...page.data.filter((message) => replayedTypes.has(message.type)))
      if (listed.length >= limit || page.data.length < size || !page.cursor.next) return listed.toReversed()
      cursor = page.cursor.next
    }
  }

  const waitForSession = async (initial: OpenCodeClient) => {
    let client = initial
    while (true) {
      try {
        await client.experimental.session.wait({ sessionID: input.sessionID }, { signal: controller.signal })
        return client
      } catch (error) {
        // session.wait is a long poll that only answers once the session settles, so a dropped
        // connection or a client-side request deadline ends this waiter, not the session.
        if (controller.signal.aborted || !(error instanceof ClientError) || error.reason !== "Transport") throw error
        input.trace?.write("recv.wait.retry", { error: formatUnknownError(error) })
        await wait(250, controller.signal)
        await waitUntilConnected()
        client = sdk
      }
    }
  }

  const settleSession = async (initial: OpenCodeClient) => {
    const client = await waitForSession(initial)
    await caughtUp()
    const projected = await projectedMessages(client, controller.signal)
    for (const message of projected) renderMessage(message, true)
    paintIdle(blockerStatus(state.view))
    await input.footer.idle()
  }

  const resolvePermissionSources = async (
    client: OpenCodeClient,
    permissions: PermissionRequest[],
    attempt: Attempt,
  ) => {
    const pending = new Set(
      permissions.flatMap((request) =>
        request.source?.type === "tool" ? [streamPartKey(request.source.messageID, request.source.id)] : [],
      ),
    )
    const messageIDs = [
      ...new Set(
        permissions.flatMap((request) => {
          if (request.source?.type !== "tool") return []
          const key = streamPartKey(request.source.messageID, request.source.id)
          return state.toolSources.has(key) ? [] : [request.source.messageID]
        }),
      ),
    ]
    const messages = await Promise.allSettled(
      messageIDs.map((messageID) =>
        client.session.message.get({ sessionID: input.sessionID, messageID }, { signal: attempt.signal }),
      ),
    )
    if (!current(attempt)) return permissions
    for (const result of messages) {
      if (result.status !== "fulfilled" || result.value.type !== "assistant") continue
      for (const item of result.value.content) {
        if (item.type !== "tool") continue
        const key = streamPartKey(result.value.id, item.id)
        if (pending.has(key)) state.toolSources.set(key, normalizeTool(item))
      }
    }
    return permissions.map((request) => permissionTool(request, state.toolSources))
  }

  // Reads the session, then applies and renders it.
  const hydrate = async (
    attempt: Attempt,
    next: {
      render: boolean
      reconnect?: boolean
    },
  ) => {
    const client = attempt.client
    const options = { signal: attempt.signal }
    const [projected, pending, permissions, forms, globals, active] = await Promise.all([
      projectedMessages(client, attempt.signal),
      client.session.inbox.list({ sessionID: input.sessionID }, options),
      client.permission.list({ sessionID: input.sessionID }, options),
      client.session.form.list({ sessionID: input.sessionID }, options),
      input.location
        ? client.form.list(
            {
              location: { directory: input.location.directory },
            },
            options,
          )
        : Promise.resolve(undefined),
      client.session.active(options),
    ])
    if (!current(attempt)) return
    state.pending = new Map(
      pending.flatMap((item) => {
        const prompt = pendingPrompt(item)
        return prompt ? [[prompt.messageID, prompt] as const] : []
      }),
    )
    syncPending()
    state.permissions = permissions
    pruneToolSources()
    // Messages not rendered still count as seen, so live events and a reconnect do not print them.
    for (const message of projected) {
      const writing = input.sessionID in active && message.type === "assistant" && !message.time.completed
      renderMessage(message, next.render, writing)
    }
    const last = projected.at(-1)
    state.retry = last?.type === "assistant" && last.retry ? retryStep(last.retry) : undefined
    state.permissions = await resolvePermissionSources(client, permissions, attempt)
    if (!current(attempt)) return
    pruneToolSources()
    state.forms = forms
    state.globalForms = globals
      ? globals.data.filter((form) => form.sessionID === "global").map((form) => globalForm(form, globals.location))
      : []
    state.rootActive = input.sessionID in active
    // Commands that started before Mini listened.
    if (state.rootActive && state.held && state.held.runs.size > 0)
      await client.shell
        .list({ location: input.location && { directory: input.location.directory } }, options)
        .then((shells) => shells.data.forEach(shellStarted))
        .catch(() => {})
    if (!current(attempt)) return
    syncBlockers()
    await subagents.hydrate({
      sdk: client,
      messages: [...projected],
      active,
      signal: attempt.signal,
      reconnect: next.reconnect,
    })
    if (!current(attempt)) return
    write([], {
      phase: state.rootActive ? "running" : "idle",
      status: state.rootActive ? "assistant responding" : blockerStatus(state.view),
    })
    showLive()
    if (!state.rootActive && !next.reconnect) await input.footer.idle()
    if (!current(attempt)) return
  }

  const apply = (attempt: Attempt, event: StreamEvent) => {
    if (!current(attempt)) return
    const client = attempt.client
    if (catalogEvents.has(event.type)) {
      if (input.location && event.location && event.location.directory !== input.location.directory) return
      void refreshCatalog(attempt)
      return
    }
    if (event.type === "shell.created") return shellStarted(event.data.info)
    if (event.type === "shell.exited") {
      const shell = state.shells.get(event.data.id)
      if (!shell) return
      Object.assign(shell, { ended: event.created, status: event.data.status, exit: event.data.exit })
      // A read that was going on may have missed the end.
      const read = Promise.resolve(shell.reading).then(() => readShell(shell))
      pace.hold(Promise.race([read, wait(SHELL_LAST, controller.signal)]))
      return
    }
    const source = sessionID(event)
    if (
      source === "global" &&
      (event.type === "form.created" || event.type === "form.replied" || event.type === "form.cancelled")
    ) {
      if (!sameLocation(event.location, input.location)) return
      if (event.type === "form.created") {
        if (!state.globalForms.some((item) => item.id === event.data.form.id))
          state.globalForms.push(globalForm(event.data.form, event.location!))
      } else {
        state.globalForms = state.globalForms.filter((item) => item.id !== event.data.id)
      }
      syncBlockers()
      return
    }
    if (source !== input.sessionID) {
      if (source) subagents.foreign(client, source, event, attempt.signal)
      return
    }
    input.trace?.write("recv.event", event)
    subagents.main(client, event, attempt.signal)
    if (event.type === "session.renamed") {
      input.onSessionTitle?.(event.data.title)
      return
    }
    if (event.type === "session.agent.selected") {
      state.agent = event.data.agent
      return
    }
    if (event.type === "session.inbox.enqueued") {
      if (event.data.item.type !== "user") return
      mergePending({
        id: event.data.inboxID,
        sessionID: event.data.sessionID,
        time: { created: event.created },
        ...event.data.item,
      })
      return
    }
    if (event.type === "session.inbox.delivered") {
      if (state.wait) promoteWait(state.wait, true, event.data.inboxID)
      state.admitted.delete(event.data.inboxID)
      state.promotedMessages.add(event.data.inboxID)
      const pending = state.pending.get(event.data.inboxID)
      state.pending.delete(event.data.inboxID)
      syncPending()
      if (pending) renderUser(pending.messageID, pending.prompt.text, pending.files, pending.skills)
      write([], { phase: "running", status: "waiting for assistant" })
      return
    }
    if (event.type === "session.inbox.delivery.changed") {
      const pending = state.pending.get(event.data.inboxID)
      if (!pending) return
      state.pending.set(event.data.inboxID, { ...pending, delivery: event.data.delivery })
      syncPending()
      return
    }
    if (event.type === "session.inbox.cancelled") {
      state.admitted.delete(event.data.inboxID)
      if (state.pending.delete(event.data.inboxID)) syncPending()
      return
    }
    if (event.type === "session.step.started") {
      state.stepModel = { providerID: event.data.model.providerID, modelID: event.data.model.id }
      state.retry = undefined
      showLive()
      write([], { phase: "running", status: "assistant responding" })
      return
    }
    if (event.type === "session.retry.scheduled") {
      state.retry = retryStep(event.data)
      showLive()
      return
    }
    if (event.type === "session.skill.activated") {
      const messageID = messageIDFromEvent(event.id)
      if (state.wait?.messageID === messageID) promoteWait(state.wait, true)
      if (state.skillMessages.has(messageID)) return
      state.skillMessages.add(messageID)
      if (showTools()) write([skillCommit(messageID, event.data.name)])
      return
    }
    if (event.type === "session.compaction.started") {
      const messageID = event.data.inputID ?? messageIDFromEvent(event.id)
      state.activeCompaction = messageID
      if (state.messageIDs.has(messageID)) return
      state.messageIDs.add(messageID)
      write([compactionCommit(messageID)], { phase: "running", status: "compacting session" })
      return
    }
    if (event.type === "session.compaction.delta") {
      if (!state.activeCompaction) return
      const fragment = { messageID: state.activeCompaction, partID: "compaction:summary" }
      if (!state.fragments.delta(fragment, event.data.text)) return
      write([compactionSummary(state.activeCompaction, event.data.text, "progress")])
      return
    }
    if (event.type === "session.compaction.ended") {
      if (!state.activeCompaction) return
      const messageID = state.activeCompaction
      state.activeCompaction = undefined
      const update = state.fragments.end({ messageID, partID: "compaction:summary" }, event.data.text)
      write([
        ...(event.data.text.length > update.previous.length
          ? [compactionSummary(messageID, event.data.text.slice(update.previous.length), "progress")]
          : []),
        compactionSummary(messageID, "", "final"),
      ])
      return
    }
    if (event.type === "session.compaction.failed") {
      if (!state.activeCompaction) return
      const messageID = state.activeCompaction
      state.activeCompaction = undefined
      if (event.data.error.type === "aborted") {
        write([compactionSummary(messageID, "", "final")])
        return
      }
      write([compactionSummary(messageID, "", "final"), compactionError(messageID, event.data.error.message)])
      return
    }
    if (event.type === "session.shell.started") {
      state.shellCommands.set(event.data.shell.id, event.data.shell.command)
      const wait = state.shellWait
      if (wait?.eventID === event.id) wait.id = event.data.shell.id
      if (state.shellStarted.has(event.data.shell.id)) return
      state.shellStarted.add(event.data.shell.id)
      write(
        [
          shellCommit(event.data.shell.id, event.data.shell.command, {
            text: "running shell",
            phase: "start",
            toolState: "running",
          }),
        ],
        {
          phase: "running",
          status: "running shell",
        },
      )
      return
    }
    if (event.type === "session.shell.ended") {
      const command = state.shellCommands.get(event.data.shell.id) ?? event.data.shell.command
      const commits: StreamCommit[] = []
      if (!state.shellStarted.has(event.data.shell.id)) {
        state.shellStarted.add(event.data.shell.id)
        if (command)
          commits.push(
            shellCommit(event.data.shell.id, command, { text: "running shell", phase: "start", toolState: "running" }),
          )
      }
      if (!state.shellEnded.has(event.data.shell.id)) {
        state.shellEnded.add(event.data.shell.id)
        commits.push(
          ...shellTerminal(
            event.data.shell.id,
            command,
            event.data.shell,
            state.stoppedOutput.get(event.data.shell.id) ?? event.data.output,
          ),
        )
      }
      const wait = state.shellWait
      const owned = wait?.id === event.data.shell.id
      write(commits, owned || state.wait || state.shellWait ? undefined : { phase: "idle", status: "" })
      if (owned) wait.resolve()
      return
    }
    if (event.type === "session.text.started") {
      return
    }
    if (event.type === "session.text.delta") {
      const fragment = fragmentRef(event.data.assistantMessageID, "text", event.data.ordinal)
      if (!state.fragments.delta(fragment, event.data.delta)) return
      if (holdsText(event.data.assistantMessageID)) {
        bufferQuietText(event.data.assistantMessageID, fragment.partID, event.data.delta, false)
        return
      }
      write([
        {
          kind: "assistant",
          source: "assistant",
          text: event.data.delta,
          phase: "progress",
          messageID: event.data.assistantMessageID,
          partID: fragment.partID,
        },
      ])
      return
    }
    if (event.type === "session.text.ended") {
      const update = state.fragments.end(
        fragmentRef(event.data.assistantMessageID, "text", event.data.ordinal),
        event.data.text,
      )
      if (holdsText(event.data.assistantMessageID)) {
        const held = event.data.text.slice(update.printed.length)
        bufferQuietText(event.data.assistantMessageID, update.partID, held, true)
        return
      }
      if (event.data.text.length > update.previous.length)
        write([
          {
            kind: "assistant",
            source: "assistant",
            text: event.data.text.slice(update.previous.length),
            phase: "progress",
            messageID: event.data.assistantMessageID,
            partID: update.partID,
          },
        ])
      return
    }
    if (event.type === "session.reasoning.started") {
      const { partID } = fragmentRef(event.data.assistantMessageID, "reasoning", event.data.ordinal)
      if (holdsThought(event.data.assistantMessageID, partID))
        think(event.data.assistantMessageID, partID, "", { started: event.created })
      return
    }
    if (event.type === "session.reasoning.delta") {
      const update = state.fragments.delta(
        fragmentRef(event.data.assistantMessageID, "reasoning", event.data.ordinal),
        event.data.delta,
      )
      if (!update) return
      if (holdsThought(update.messageID, update.partID)) {
        think(update.messageID, update.partID, update.text, { started: event.created })
        return
      }
      if (input.thinking())
        write([
          {
            kind: "reasoning",
            source: "reasoning",
            text: update.previous ? event.data.delta : `Thinking: ${event.data.delta}`,
            phase: "progress",
            messageID: event.data.assistantMessageID,
            partID: update.partID,
          },
        ])
      return
    }
    if (event.type === "session.reasoning.ended") {
      const update = state.fragments.end(
        fragmentRef(event.data.assistantMessageID, "reasoning", event.data.ordinal),
        event.data.text,
      )
      if (holdsThought(update.messageID, update.partID)) {
        think(update.messageID, update.partID, update.text, { started: event.created, ended: event.created })
        return
      }
      if (input.thinking() && event.data.text.length > update.previous.length)
        write([
          {
            kind: "reasoning",
            source: "reasoning",
            text: update.previous ? event.data.text.slice(update.previous.length) : `Thinking: ${event.data.text}`,
            phase: "progress",
            messageID: event.data.assistantMessageID,
            partID: update.partID,
          },
        ])
      return
    }
    if (isToolEvent(event)) {
      const messageID = event.data.assistantMessageID
      const key = streamPartKey(messageID, event.data.id)
      const item = state.finishedTools.has(key) ? undefined : toolFromEvent(event, state.tools.get(key))
      if (item) renderTool(messageID, item)
      return
    }
    if (event.type === "permission.asked") {
      if (!state.permissions.some((item) => item.id === event.data.id))
        state.permissions.push(permissionTool(event.data, state.toolSources))
      syncBlockers()
      return
    }
    if (event.type === "permission.replied") {
      state.permissions = state.permissions.filter((item) => item.id !== event.data.requestID)
      pruneToolSources()
      syncBlockers()
      return
    }
    if (event.type === "form.created") {
      if (!state.forms.some((item) => item.id === event.data.form.id)) state.forms.push(event.data.form)
      syncBlockers()
      return
    }
    if (event.type === "form.replied" || event.type === "form.cancelled") {
      state.forms = state.forms.filter((item) => item.id !== event.data.id)
      syncBlockers()
      return
    }
    if (event.type === "session.usage.updated") {
      if (event.data.sessionID !== input.sessionID) return
      state.sessionCost = event.data.cost > 0 ? event.data.cost : undefined
      if (state.lastUsage || state.sessionCost) {
        write([], {
          usage: {
            tokens: state.lastUsage?.tokens ?? 0,
            ...(state.lastUsage?.percent !== undefined ? { percent: state.lastUsage.percent } : {}),
            ...(state.lastUsage?.cacheHitPercent !== undefined
              ? { cacheHitPercent: state.lastUsage.cacheHitPercent }
              : {}),
            ...(state.sessionCost !== undefined ? { cost: state.sessionCost } : {}),
          },
        })
      }
      return
    }
    if (event.type === "session.step.ended") {
      const total =
        event.data.tokens.input +
        event.data.tokens.output +
        event.data.tokens.reasoning +
        event.data.tokens.cache.read +
        event.data.tokens.cache.write
      const cacheHitPercent =
        event.data.tokens.cache.read > 0 ? SessionTurn.cacheHitPercent(event.data.tokens) : undefined
      const limit = state.stepModel ? input.contextLimit?.(state.stepModel) : undefined
      state.stepModel = undefined
      state.retry = undefined
      flushQuietText(event.data.assistantMessageID)
      const stepUsage =
        total > 0
          ? {
              tokens: total,
              percent: limit ? Math.round((total / limit) * 100) : undefined,
              cacheHitPercent,
            }
          : undefined
      if (stepUsage) state.lastUsage = stepUsage
      if (event.data.cost > 0) state.fallbackCost = (state.fallbackCost ?? 0) + event.data.cost
      // Never add step cost onto authoritative sessionCost (avoids double-counting when usage.updated arrives before step.ended).
      const nextCost =
        state.sessionCost !== undefined ? Math.max(state.sessionCost, state.fallbackCost ?? 0) : state.fallbackCost
      if (!stepUsage) state.lastUsage = undefined
      write([], {
        usage:
          stepUsage || (nextCost !== undefined && nextCost > 0)
            ? {
                tokens: stepUsage?.tokens ?? 0,
                ...(stepUsage?.percent !== undefined ? { percent: stepUsage.percent } : {}),
                ...(stepUsage?.cacheHitPercent !== undefined ? { cacheHitPercent: stepUsage.cacheHitPercent } : {}),
                ...(nextCost !== undefined && nextCost > 0 ? { cost: nextCost } : {}),
              }
            : undefined,
      })
      return
    }
    if (event.type === "session.step.failed") {
      state.stepModel = undefined
      state.retry = undefined
      flushQuietText(event.data.assistantMessageID)
      const rendered = state.errors.has(event.data.assistantMessageID)
      state.errors.add(event.data.assistantMessageID)
      if (state.wait) state.wait.failureRendered = true
      if (rendered) return
      write([
        {
          kind: "error",
          source: "system",
          text: errorMessage(event.data.error),
          phase: "start",
          messageID: event.data.assistantMessageID,
        },
      ])
      return
    }
    if (event.type === "session.execution.started") {
      state.executionEpoch++
      state.rootActive = true
      // A call the last run left without an end is not running now.
      state.tools.clear()
      write([], { phase: "running" })
      return
    }
    if (
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    ) {
      state.executionEpoch++
      state.retry = undefined
      for (const messageID of [...state.quietText.keys()]) flushQuietText(messageID)
      if (event.type === "session.execution.interrupted") stopRuns()
      paintIdle("")
      const current = state.wait
      if (!current) return
      if (current.interrupted && event.type === "session.execution.interrupted" && event.data.reason === "user") {
        return
      }
      if (event.type === "session.execution.failed") {
        if (!current.failureRendered) current.terminalError = new Error(errorMessage(event.data.error))
        return
      }
      if (event.type === "session.execution.interrupted") {
        current.terminalError = new Error(`Session interrupted: ${event.data.reason}`)
      }
    }
  }

  type Received = { attempt: Attempt; event: StreamEvent }
  const pace = createPace<Received>({
    apply: ({ attempt, event }) => apply(attempt, event),
    // Text that waits for its step to end, as tools are hidden, needs no pace of its own.
    smooth: () => input.smooth?.() === true && showTools(),
    words({ attempt, event }, next) {
      if (event.type !== "session.text.delta" && event.type !== "session.text.ended") return
      const fragment = fragmentRef(event.data.assistantMessageID, "text", event.data.ordinal)
      // Text that may be a repeat is known by the pieces it came in.
      if (state.fragments.repeats(fragment)) return
      const delta = (text: string): Received => ({
        attempt,
        event: {
          ...event,
          type: "session.text.delta",
          data: {
            sessionID: event.data.sessionID,
            assistantMessageID: event.data.assistantMessageID,
            ordinal: event.data.ordinal,
            delta: text,
          },
        } as StreamEvent,
      })
      if (event.type === "session.text.delta") {
        const text = event.data.delta
        return {
          text,
          take: (size) => delta(text.slice(0, size)),
          rest: (size) => (size < text.length ? delta(text.slice(size)) : undefined),
        }
      }
      // The end of a text has all of it, with what was never sent before.
      const shown = state.fragments.value(fragment) ?? ""
      if (!next || !event.data.text.startsWith(shown)) return
      const text = event.data.text.slice(shown.length)
      return { text, take: (size) => delta(text.slice(0, size)), rest: () => ({ attempt, event }) }
    },
  })

  const receive = (attempt: Attempt, event: StreamEvent) => {
    if (!current(attempt)) return
    // Only the chat's own events keep their order with its text.
    if (sessionID(event) === input.sessionID) pace.push({ attempt, event })
    else apply(attempt, event)
  }

  /** Waits until the events of a session that settled are on screen. The answer that it settled can overtake them. */
  const caughtUp = async () => {
    await pace.idle()
    if (!input.smooth?.()) return
    for (let tries = 0; state.rootActive && tries < 20; tries++) await wait(25, controller.signal)
    await pace.idle()
  }

  const hydration = new Map<number, Promise<void>>()
  const serializeHydration = <A>(attempt: Attempt, run: () => Promise<A>) => {
    const previous = hydration.get(attempt.generation) ?? Promise.resolve()
    const task = previous.then(run, run)
    const tail = task.then(
      () => {},
      () => {},
    )
    hydration.set(attempt.generation, tail)
    void tail.then(() => {
      if (hydration.get(attempt.generation) === tail) hydration.delete(attempt.generation)
    })
    return task
  }
  const settleHydration = async () => {
    while (hydration.size > 0) await Promise.all(hydration.values())
  }

  const catalogRefreshes = new Map<number, Set<Promise<void>>>()
  const refreshCatalog = (attempt: Attempt) => {
    if (!current(attempt)) return Promise.resolve()
    const task = Promise.resolve(input.onCatalogRefresh?.(attempt.signal))
      .then(() => {})
      .catch(() => {})
    const refreshes = catalogRefreshes.get(attempt.generation) ?? new Set()
    refreshes.add(task)
    catalogRefreshes.set(attempt.generation, refreshes)
    void task.finally(() => {
      refreshes.delete(task)
      if (refreshes.size === 0 && catalogRefreshes.get(attempt.generation) === refreshes)
        catalogRefreshes.delete(attempt.generation)
    })
    return task
  }
  const settleCatalogRefreshes = async () => {
    while (catalogRefreshes.size > 0)
      await Promise.all([...catalogRefreshes.values()].flatMap((refreshes) => [...refreshes]))
  }

  const connect = async () => {
    while (!controller.signal.aborted && !input.footer.isClosed) {
      const client = sdk
      const error = await (async () => {
        const connection = new AbortController()
        const abortConnection = () => connection.abort()
        controller.signal.addEventListener("abort", abortConnection, { once: true })
        const attempt = { client, signal: connection.signal, generation: ++generation }
        const stream = client.event.subscribe({ signal: connection.signal })[Symbol.asyncIterator]()
        activeAttempt = attempt
        try {
          const first = await nextEvent(stream, connection.signal)
          if (first.done || first.value.type !== "server.connected") throw new Error("Event stream disconnected")
          const buffered: StreamEvent[] = []
          let booting = true
          const consume = (async () => {
            while (true) {
              const next = await nextEvent(stream, connection.signal)
              if (next.done) throw new Error("Event stream disconnected")
              if (booting) buffered.push(next.value)
              else receive(attempt, next.value)
            }
          })()
          await Promise.race([
            serializeHydration(attempt, () =>
              hydrate(attempt, {
                render: state.initial ? input.replay === true : true,
                reconnect: !state.initial,
              }),
            ),
            consume,
          ])
          if (!current(attempt)) throw new Error("Event stream disconnected")
          state.initial = false
          for (const event of buffered.splice(0)) receive(attempt, event)
          if (!current(attempt)) throw new Error("Event stream disconnected")
          booting = false
          state.connected = true
          readyResolve()
          void refreshCatalog(attempt)
          await consume
        } finally {
          pace.flush()
          connection.abort()
          if (activeAttempt === attempt) activeAttempt = undefined
          if (generation === attempt.generation) generation++
          controller.signal.removeEventListener("abort", abortConnection)
          void stream.return?.(undefined).catch(() => {})
        }
      })().catch((error) => error)
      state.connected = false
      if (controller.signal.aborted || input.footer.isClosed) return
      input.trace?.write("recv.reconnect", { error: formatUnknownError(error) })
      write([], { phase: "running", status: "reconnecting" })
      if (input.reconnect) {
        try {
          const next = await input.reconnect(controller.signal)
          if (controller.signal.aborted || input.footer.isClosed) return
          sdk = next
          input.onClient?.(next)
        } catch (resolveError) {
          if (controller.signal.aborted || input.footer.isClosed) return
          input.trace?.write("recv.reresolve", { error: formatUnknownError(resolveError) })
        }
      }
      await wait(250, controller.signal)
    }
  }
  const connection = connect()
  try {
    await ready
  } catch (error) {
    offFooterClose()
    controller.abort()
    await connection.catch(() => {})
    await settleHydration()
    await settleCatalogRefreshes()
    await subagents.ready()
    throw error
  } finally {
    controller.signal.removeEventListener("abort", abortReady)
  }

  const runShellTurn = async (next: TurnInput) => {
    if (state.wait || state.shellWait) throw new Error("prompt already running")
    await waitUntilConnected(next.signal)
    const client = sdk
    const abort = new AbortController()
    const onAbort = () => abort.abort()
    next.signal?.addEventListener("abort", onAbort, { once: true })
    let rendered!: () => void
    const output = new Promise<void>((resolve) => {
      rendered = resolve
    })
    const messageID = SessionMessage.ID.create()
    const eventID = eventIDFromMessage(messageID)
    const active: ShellWait = {
      eventID,
      messageID,
      resolve: rendered,
      abort: () => abort.abort(),
    }
    state.shellWait = active
    input.trace?.write("send.shell", { sessionID: input.sessionID, id: messageID, command: next.prompt.text })
    write([], { phase: "running", status: "running shell" })
    try {
      await client.session.shell(
        { sessionID: input.sessionID, id: messageID, command: next.prompt.text },
        { signal: abort.signal },
      )
      await Promise.race([output, wait(SHELL_OUTPUT_GRACE_MS, abort.signal)])
    } catch (error) {
      if (abort.signal.aborted) return
      throw error
    } finally {
      next.signal?.removeEventListener("abort", onAbort)
      if (state.shellWait === active) state.shellWait = undefined
    }
  }

  // Prompt-shaped turns complete through the process-local idle fence. Live
  // lifecycle events remain presentation and best-effort outcome metadata.
  const runTurnWait = async (
    next: TurnInput,
    messageID: string,
    client: OpenCodeClient,
    send: () => Promise<SessionInboxInfo | void>,
    onAdmitted?: () => void,
  ) => {
    const active: Wait = {
      messageID,
      failureMessageID: messageID,
      promoted: false,
      promotionObserved: false,
      interrupted: false,
      failureRendered: false,
    }
    state.wait = active
    const interrupt = () => {
      active.interrupted = true
      void sdk.session.interrupt({ sessionID: input.sessionID, resume: true }).catch(() => {})
    }
    next.signal?.addEventListener("abort", interrupt, { once: true })
    try {
      const admitted = await send()
      if (admitted) mergePending(admitted)
      onAdmitted?.()
      await settleSession(client)
      if (active.terminalError && !active.failureRendered)
        write([
          {
            kind: "error",
            source: "system",
            text: active.terminalError.message,
            phase: "start",
            messageID: active.failureMessageID,
          },
        ])
    } catch (error) {
      if (next.signal?.aborted) return
      throw error
    } finally {
      next.signal?.removeEventListener("abort", interrupt)
      if (state.wait === active) state.wait = undefined
    }
  }

  let closing: Promise<void> | undefined

  // Commands choose their own agent and model.
  const select = async (next: TurnInput, client: OpenCodeClient) => {
    if (next.agent)
      await client.session.switchAgent({ sessionID: input.sessionID, agent: next.agent }, { signal: next.signal })
    const model = await resolveSelectedModel(input, client, next)
    if (next.variant && !model) throw new Error("Cannot select a variant before selecting a model")
    if (model) await client.session.switchModel({ sessionID: input.sessionID, model }, { signal: next.signal })
  }

  const admitPrompt = async (next: TurnInput, client: OpenCodeClient, delivery: Delivery) => {
    const messageID = next.prompt.messageID
    if (!messageID) throw new Error("Prompt message ID is required")
    const command = next.prompt.command
    const files = promptFiles(next)
    const agents = promptAgents(next)
    const skills = promptSkills(next)
    if (!command) {
      input.trace?.write("send.prompt", { sessionID: input.sessionID, messageID, delivery })
      return client.session.prompt(
        {
          sessionID: input.sessionID,
          id: messageID,
          text: next.prompt.text,
          files: files.length ? files : undefined,
          agents: agents.length ? agents : undefined,
          skills: skills.length ? skills : undefined,
          delivery,
        },
        { signal: next.signal },
      )
    }

    input.trace?.write("send.command", { sessionID: input.sessionID, messageID, command: command.name, delivery })
    return client.session.command(
      {
        sessionID: input.sessionID,
        name: command.name,
        text: command.arguments,
        files: files.length ? files : undefined,
        agents: agents.length ? agents : undefined,
        skills: skills.length ? skills : undefined,
        delivery,
      },
      { signal: next.signal },
    )
  }

  return {
    async admitPromptTurn(next, delivery) {
      pace.flush()
      if (next.prompt.mode === "shell") throw new Error("This prompt cannot be queued")
      await waitUntilConnected(next.signal)
      const client = sdk
      if (!next.prompt.command) await select(next, client)
      const admitted = await admitPrompt(next, client, delivery)
      if (admitted) mergePending(admitted)
      settlementClient = client
    },
    async compact() {
      await waitUntilConnected()
      await sdk.session.compact({ sessionID: input.sessionID })
    },
    async waitForIdle() {
      const client = settlementClient ?? sdk
      await settleSession(client)
      if (settlementClient === client) settlementClient = undefined
    },
    async runPromptTurn(next, admitted) {
      pace.flush()
      if (next.prompt.mode === "shell") {
        await runShellTurn(next)
        return
      }
      if (state.wait || state.shellWait) throw new Error("prompt already running")
      await waitUntilConnected(next.signal)
      const client = sdk
      const messageID = next.prompt.messageID
      if (!messageID) throw new Error("Prompt message ID is required")

      if (!next.prompt.command) await select(next, client)

      await runTurnWait(
        next,
        messageID,
        client,
        () => admitPrompt(next, client, next.prompt.delivery ?? "steer"),
        admitted,
      )
    },
    hurry: pace.flush,
    async interruptActiveTurn() {
      pace.flush()
      // session.interrupt does not reach a running shell, so remove the shell itself. Its ended event prints what it
      // wrote until then.
      const shell = state.shellWait
      if (shell) {
        if (shell.id) {
          const target = { id: shell.id, location: input.location && { directory: input.location.directory } }
          // Removing it deletes its output too.
          const page = await sdk.shell.output({ ...target, limit: SHELL_PAGE }).catch(() => undefined)
          if (page) state.stoppedOutput.set(shell.id, page.data)
          // Frees the prompt even when the server cannot be reached.
          await sdk.shell.remove(target).finally(() => shell.abort())
          return
        }
        shell.abort()
        return
      }
      if (state.wait) state.wait.interrupted = true
      // Paint idle at the ack, not at settlement: the server accepts interruption immediately
      // while cleanup finishes asynchronously, and the terminal execution event re-confirms.
      // A failed request paints nothing, so the two-press gesture stays available for retry,
      // and a lifecycle event racing the ack wins via the epoch guard.
      const epoch = state.executionEpoch
      await sdk.session.interrupt({ sessionID: input.sessionID, resume: true }).then(
        () => {
          if (state.executionEpoch !== epoch) return
          stopRuns()
          paintIdle(blockerStatus(state.view))
        },
        () => {},
      )
    },
    selectSubagent(sessionID) {
      subagents.select(sdk, sessionID)
    },
    settleForm(sessionID, formID) {
      if (sessionID === input.sessionID) state.forms = state.forms.filter((item) => item.id !== formID)
      else if (sessionID === "global") state.globalForms = state.globalForms.filter((item) => item.id !== formID)
      else subagents.settleForm(sessionID, formID)
      syncBlockers()
    },
    close() {
      if (!closing) {
        // The next chat uses the same footer, and must not inherit what was running in this one.
        pace.flush()
        if (state.held) write([heldCommit(state.held)])
        clearTimeout(liveTimer)
        clearTimeout(followTimer)
        if (liveShown && !input.footer.isClosed) input.footer.event({ type: "stream.tools", steps: [] })
        state.quietText.clear()
        showHeld()
        state.closed = true
        generation++
        offFooterClose()
        controller.abort()
        closing = (async () => {
          await connection.catch(() => {})
          await settleHydration()
          await settleCatalogRefreshes()
          await subagents.ready()
        })()
      }
      return closing
    },
  }
}
