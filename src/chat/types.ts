// The words Mini's modules share.
//
// The screen has two parts: the transcript, which can't change once printed, and the footer below it, which can. Server
// events become StreamCommits for the first and FooterEvents for the second. `footer.ts` applies both in order.
import type {
  FormAnswer,
  FormInfo,
  OpenCodeClient,
  LocationGetOutput,
  LocationRef,
  PermissionRequest,
  ReferenceListOutput,
  SessionMessageAssistantTool,
} from "@opencode/client/promise"
import type { Config } from "../config/settings"
import type { Todo } from "../base/todo"
import type { CliRenderer, ColorInput } from "@opentui/core"
import type { SessionInbox } from "@opencode/schema/session-inbox"

export type PromptModel = { providerID: string; modelID: string }

export type PromptPart =
  | {
      type: "file"
      url: string
      filename?: string
      mime?: string
      description?: string
      source?: {
        type: string
        text: { start: number; end: number; value: string }
        [key: string]: unknown
      }
    }
  | { type: "agent"; name: string; source?: { start: number; end: number; value: string } }
  | { type: "skill"; id: string; source?: { start: number; end: number; value: string } }

export type Command = {
  name: string
  description?: string
  source?: string
}

type ProviderModel = {
  name?: string
  cost?: {
    input: number
  }
  limit?: {
    context: number
  }
  status?: string
  variants?: Record<string, unknown>
}

export type Provider = {
  id: string
  name: string
  /** What signs in to it. OpenCode Console's is `opencode`. */
  integrationID?: string
  models: Record<string, ProviderModel>
}

export type Delivery = SessionInbox.Delivery

export type Prompt = {
  messageID?: string
  text: string
  parts: PromptPart[]
  delivery?: Delivery
  mode?: "shell"
  command?: {
    name: string
    arguments: string
    source?: string
  }
}

export type QueuedPrompt = {
  messageID: string
  prompt: Prompt
  delivery: Delivery
  skills?: ReadonlyArray<{ id: string; name: string }>
  /** Still inside Mini, so it can be taken back but not steered. */
  waiting?: true
}

export type QueuedPromptAction = "steer" | "queue" | "cancel"

export type Agent = {
  id: string
  name: string
  description?: string
  color?: string
  mode: "subagent" | "primary" | "all"
  hidden: boolean
}

export type Reference = ReferenceListOutput["data"][number]

export type Launch = {
  sdk: OpenCodeClient
  location: LocationGetOutput
  agent: string | undefined
  model: PromptModel | undefined
  variant: string | undefined
}

export type Host = {
  version: string
  terminal: {
    stdin: NodeJS.ReadStream
  }
  platform: NodeJS.Platform
  stdout: {
    write(value: string): void
  }
  editor: {
    open(input: {
      value: string
      cwd: string
      renderer: CliRenderer
      stdin: NodeJS.ReadStream
    }): Promise<string | undefined>
  }
  paths: {
    home: string
  }
  signals: {
    sigint: {
      subscribe(listener: () => void): () => void
    }
    sigusr2: {
      subscribe(listener: () => void): () => void
    }
  }
  startup: {
    showTiming: boolean
    now(): number
  }
  diagnostics: {
    trace?: {
      write(type: string, data?: unknown): void
    }
  }
  preferences: {
    resolveVariant(model: Launch["model"]): Promise<string | undefined>
    saveVariant(model: Launch["model"], variant: string | undefined): Promise<void>
    favorites(): Promise<PromptModel[]>
    setFavorite(model: PromptModel, enabled: boolean): Promise<void>
  }
}

// The semantic role of a scrollback entry. Maps 1:1 to theme colors.
export type EntryKind = "system" | "user" | "assistant" | "reasoning" | "tool" | "error"

// Whether the assistant is actively processing a turn.
type FooterPhase = "idle" | "running"

// Full snapshot of footer status bar state. Every update replaces the whole
// object in the SolidJS signal so the view re-renders atomically.
export type FooterState = {
  phase: FooterPhase
  status: string
  notice: string
  model: string
  usage: { tokens: number; percent?: number; cacheHitPercent?: number; cost?: number } | undefined
  first: boolean
  interrupt: number
  exit: number
}

// A partial update to FooterState. The footer merges this onto the current state.
export type FooterPatch = Partial<FooterState>

/** A newer version of one of the two programs. An `installed` one only needs a restart. */
export type Release = { program: "Mini" | "OpenCode"; from: string; to: string; installed: boolean }

/** Finds and installs updates to Mini and OpenCode. */
export type Updater = {
  /** The server is someone else's, so only Mini can be updated from here. */
  remote: boolean
  /** What is newer than this Mini and the server, given the version the server runs. */
  check(server: string): Promise<Release[]>
  /** The same, without skipped versions, and nothing when update checks are turned off. */
  notice(server: string): Promise<Release[]>
  /** Leaves these versions out of later notices. */
  skip(releases: Release[]): Promise<void>
  /** Installs a release and returns the version now installed. */
  install(release: Release): Promise<string | undefined>
  /** Restarts the server on the installed version. Left out when the server ends with Mini, which then restarts. */
  restart?(onStart: () => void): Promise<void>
}

/** What a Mini that restarts itself opens again. */
export type Restart = Pick<Launch, "model" | "variant" | "agent"> & { sessionID?: string; draft?: Prompt }

export type TurnSummary = {
  agent: string
  model: string
  duration: string
}

export type ScrollbackOptions = {
  // The colour of the line beside a sent message, from the agent it went to.
  agentColor?: (agent: string | undefined) => ColorInput
  // Columns to print in, when they are fewer than the terminal's.
  width?: number
  shellOutput?: boolean
  // Tool calls are hidden: only the names and counts of changes print, and failures.
  quiet?: boolean
  // The key that opens an entry in full, named where rows were left out.
  expand?: string
  mono?: boolean
  // The session.markdown setting; defaults to rendered.
  markdown?: "source" | "rendered"
}

/** The result of one tool call, or of one file it changed. */
export type Step = {
  // note: a quiet row, such as a read. A file that was created, changed or deleted has a sign for it.
  kind: "running" | "done" | "failed" | "note" | "created" | "changed" | "deleted"
  title: string
  // Wraps the title instead of cutting it at the edge.
  wrap?: boolean
  note?: string
  added?: number
  removed?: number
  detail?: string
  output?: string
  diff?: { patch: string; file: string }
  // Rows of the diff that were left out.
  hidden?: number
}

/** A command the model ran, itself or in a script. */
export type CommandRun = {
  id: string
  command: string
  status: "running" | "done" | "failed"
  /** What else there is to say: why it failed, or that it goes on in the background. */
  detail?: string
  // Both unknown for a script of an earlier run.
  started?: number
  ended?: number
  /** What it printed, or only the end of it when `cut`. */
  output?: string
  cut?: boolean
}

/**
 * What the model did without changing anything or saying a word: it looked at files or ran commands. Kept above the
 * prompt while more can join it, then printed as one entry. A thought or a reply ends it.
 */
export type Activity = {
  id: string
  directory?: string
  looks: SessionMessageAssistantTool[]
  commands: CommandRun[]
  /** What the agent waits for, on its own: nothing joins it. */
  waits?: Wait[]
}

/** Something left running in the background that the agent waits for. */
export type Wait = {
  id: string
  text: string
  started: number
  ended?: number
  /** How it went wrong, in a word. */
  failed?: string
}

/** A tool call that is still going, as the footer shows it. */
export type LiveStep = {
  // Drawn muted before `text`, which names what it is about.
  verb?: string
  text: string
  detail?: string
  started?: number
  /** The model call failed with `text`, and is tried again at this time. */
  retry?: { at: number; attempt: number }
}

type ToolStepsSnapshot = {
  kind: "steps"
  items: Step[]
}

type ToolTodoSnapshot = {
  kind: "todo"
  items: Todo[]
}

type ToolQuestionSnapshot = {
  kind: "question"
  items: Array<{
    question: string
    answer: string
  }>
}

export type ToolSnapshot = ToolStepsSnapshot | ToolTodoSnapshot | ToolQuestionSnapshot
export type PendingPermission = PermissionRequest & {
  tool?: SessionMessageAssistantTool
}

export type PendingForm = FormInfo & {
  location?: LocationRef
}

export type EntryLayout = "inline" | "block"

export type EntryBody =
  | { type: "none" }
  | { type: "text"; content: string }
  | { type: "code"; content: string; filetype?: string }
  | { type: "markdown"; content: string }
  | { type: "structured"; snapshot: ToolSnapshot }
  | { type: "activity"; activity: Activity; open: boolean }

// Which interactive surface the footer is showing. Only one view is active at
// a time. The transport drives transitions: when a permission arrives the view
// switches to "permission", and when the permission resolves it falls back to
// "prompt".
export type FooterView =
  { type: "prompt" } | { type: "permission"; request: PendingPermission } | { type: "form"; request: PendingForm }

export type FooterPromptRoute =
  | { type: "composer" }
  | { type: "queued-menu" }
  | { type: "subagent-menu" }
  | { type: "subagent"; sessionID: string }
  // A command, change, script or shared line opened in full, by the part it printed as.
  | { type: "output"; partID: string }
  | { type: "command" }
  | { type: "agent" }
  | { type: "model" }
  | { type: "variant" }
  | { type: "settings" }
  | { type: "update" }
  // The find field, in place of the prompt.
  | { type: "find" }

export type FooterSubagentTab = {
  sessionID: string
  agent?: string
  label: string
  description: string
  status: "running" | "completed" | "cancelled" | "error"
  title?: string
}

export type FooterSubagentDetail = {
  commits: StreamCommit[]
}

export type FooterSubagentState = {
  tabs: FooterSubagentTab[]
  details: Record<string, FooterSubagentDetail>
  permissions: PendingPermission[]
  forms: PendingForm[]
}

// Typed messages sent to Footer.event(). The prompt queue and stream
// transport both emit these to update footer state without reaching into
// internal signals directly.
export type FooterEvent =
  // The chat a restarted Mini took over is loaded. The terminal has it already.
  | { type: "restored" }
  | {
      type: "history"
      history: Prompt[]
    }
  | {
      type: "agent"
      agent: string | undefined
    }
  | {
      type: "catalog"
      agents: Agent[]
      references: Reference[]
      commands?: Command[]
    }
  | {
      type: "models"
      providers: Provider[]
    }
  | {
      type: "variants"
      variants: string[]
      current: string | undefined
    }
  | {
      type: "queued.prompts"
      prompts: QueuedPrompt[]
    }
  | {
      /** What was sent but waits inside Mini, such as a prompt during a `!` command. The server does not know it. */
      type: "waiting.prompts"
      prompts: QueuedPrompt[]
    }
  | {
      type: "first"
      first: boolean
    }
  | {
      type: "model"
      model: string
      selection: NonNullable<Launch["model"]>
    }
  | { type: "turn.send" }
  | { type: "turn.idle" }
  | {
      /** A turn is over that began then. */
      type: "turn.duration"
      started: number
    }
  | {
      type: "stream.patch"
      patch: FooterPatch
    }
  | {
      type: "stream.tools"
      steps: LiveStep[]
      activity?: Activity
    }
  | {
      /** What still runs in the background, also while a turn goes on. */
      type: "stream.waiting"
      waits: Wait[]
    }
  | {
      /** Reply text that stays out of the transcript until its step ends, or nothing. */
      type: "stream.held"
      commit?: StreamCommit
    }
  | {
      type: "stream.view"
      view: FooterView
    }
  | {
      type: "stream.subagent"
      state: FooterSubagentState
    }

export type PermissionReply = Parameters<OpenCodeClient["permission"]["reply"]>[0]

export type FormReply = {
  sessionID: string
  formID: string
  answer: FormAnswer
  location?: LocationRef
}

export type FormCancel = {
  sessionID: string
  formID: string
  location?: LocationRef
}

export type MiniConfig = Pick<
  Config.Resolved,
  "keybinds" | "leader" | "theme" | "mini" | "prompt" | "session" | "cursor" | "animations" | "mouse" | "terminal"
>

export type Settings = {
  thinking: "show" | "hide"
  tools: "show" | "hide"
  shell_output: "show" | "hide"
  turn_summary: "show" | "hide"
  footer: "show" | "hide"
  splash: "show" | "hide"
  work_spinner: Config.WorkSpinner
  mono: boolean
  /** The chat on a screen of Mini's own. Off prints it into the terminal, above the prompt. Read once, at the start. */
  fullscreen: boolean
}

export type Verbosity = "quiet" | "default" | "everything"

type PanelSetting = Exclude<keyof Settings, "splash" | "mono" | "work_spinner">

/** A change made in the settings panel. The settings it leaves out are set in `cli.json`. */
export type SettingChange =
  | {
      [Key in PanelSetting]: { key: Key; value: Settings[Key] }
    }[PanelSetting]
  | { key: "verbosity"; value: Verbosity }

// Lifecycle phase of a scrollback entry. "start" opens the entry, "progress"
// appends content (coalesced in the footer queue), "final" closes it.
type StreamPhase = "start" | "progress" | "final"

type StreamSource = "assistant" | "reasoning" | "tool" | "system"

type StreamToolState = "running" | "completed" | "error"

// A single append-only commit to scrollback. The transport produces these from
// V2 events, and Footer.append() queues them for the next
// microtask flush. Once flushed, they become immutable terminal scrollback
// rows -- they cannot be rewritten.
export type StreamCommit = {
  kind: EntryKind
  text: string
  image?: string
  /** The message this image was sent with names it in its text. */
  mentioned?: boolean
  phase: StreamPhase
  source: StreamSource
  compaction?: true
  // The agent a sent message went to. Without one it is the current agent.
  agent?: string
  summary?: TurnSummary
  messageID?: string
  partID?: string
  tool?: string
  directory?: string
  part?: SessionMessageAssistantTool
  activity?: Activity
  // What a script changed in all, below its files. Without counts when not every file has them.
  edited?: { files: number; added?: number; removed?: number }
  // The call a script made this entry for, so its files open together.
  script?: string
  interrupted?: boolean
  toolState?: StreamToolState
  toolError?: string
  shell?: {
    command: string
  }
}

// The public contract between the stream transport / prompt queue and
// the footer. Footer implements this. The transport and queue never
// touch the renderer directly -- they go through this interface.
export type FooterApi = {
  readonly isClosed: boolean
  onPrompt(fn: (input: Prompt) => void): () => void
  onClose(fn: () => void): () => void
  event(next: FooterEvent): void
  append(commit: StreamCommit): void
  idle(): Promise<void>
  close(): void
  destroy(): void
}

/** The newest messages a resumed session shows, unless `replay_limit` says otherwise. */
export const REPLAY_LIMIT = 200
