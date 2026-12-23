// Run one Mini from start to exit. Start reading here.
//
// The prompt shows before the session is known. Then Mini loads the settings, models and history, subscribes to the
// server's events, and runs prompts until the footer closes. A new local session subscribes only when it's first used.
import { SessionMessage } from "@opencode/schema/session-message"
import { copyText } from "../chat/copy"
import { createUpdate } from "../chat/update"
import type { LocationRef } from "@opencode/client/promise"
import type { Config } from "../config/settings"
import { newSessionLocation } from "../config/location"
import { errorMessage } from "../base/error"
import { loadAgents, loadCommands, loadReferences } from "../chat/catalog"
import { resolveSettings, resolveModelInfo, resolveModelInfoStrict, resolveConfig, resolveSessionInfo } from "./boot"
import { createLifecycle } from "./lifecycle"
import { cycleVariant, formatModelLabel, resolveVariant } from "../chat/variant"
import { verbosityPreset } from "../chat/verbosity"
import type { Host, Settings, Launch, Prompt, Provider, MiniConfig, Restart, Updater } from "../chat/types"

type BootContext = Pick<Launch, "sdk" | "agent" | "model" | "variant"> & {
  location: LocationRef
}

type CreateSessionInput = {
  location: LocationRef
  agent: string | undefined
  model: Launch["model"]
  variant: string | undefined
}

type CreateSession = (sdk: Launch["sdk"], input: CreateSessionInput, signal?: AbortSignal) => Promise<ResolvedSession>
type Reconnect = (signal: AbortSignal) => Promise<Launch["sdk"]>

type RuntimeInput = {
  host: Host
  directory: string
  boot: () => Promise<BootContext>
  resolveSession: (sdk: Launch["sdk"], signal: AbortSignal) => Promise<ResolvedSession>
  createSession?: CreateSession
  reconnect?: Reconnect
  initialInput?: string
  replay?: boolean
  replayLimit?: number
  miniConfig?: MiniConfig | Promise<MiniConfig>
  config?: Pick<Config.Interface, "update">
  updater?: Updater
  /** This Mini took over from one that restarted, which left the chat in the terminal. */
  restored?: { draft?: Prompt; notice?: string }
  /** A line in the chat, below what is restored. */
  warning?: string
}

export type StartInput = {
  host: Host
  sdk: Launch["sdk"]
  reconnect?: Reconnect
  directory: string
  target: (sdk: Launch["sdk"], signal: AbortSignal) => Promise<ResolvedSession>
  createSession?: CreateSession
  agent: Launch["agent"]
  model: Launch["model"]
  variant: Launch["variant"]
  initialInput?: string
  replay?: boolean
  replayLimit?: number
  miniConfig?: MiniConfig | Promise<MiniConfig>
  config?: Pick<Config.Interface, "update">
  updater?: Updater
  /** This Mini took over from one that restarted, which left the chat in the terminal. */
  restored?: { draft?: Prompt; notice?: string }
  /** A line in the chat, below what is restored. */
  warning?: string
}

type StreamTransportModule = Pick<
  Awaited<typeof import("../stream/transport")>,
  "createTransport" | "formatUnknownError"
>

export type RuntimeDeps = {
  createLifecycle?: typeof createLifecycle
  streamTransport?: Promise<StreamTransportModule>
}

type StreamState = {
  mod: StreamTransportModule
  handle: Awaited<ReturnType<StreamTransportModule["createTransport"]>>
}

type ResolvedSession = {
  sdk?: Launch["sdk"]
  sessionID: string
  sessionTitle?: string
  location: Launch["location"]
  model: Launch["model"]
  variant: string | undefined
  agent?: string | undefined
  resume?: boolean
}

type RuntimeState = {
  sdk: Launch["sdk"]
  shown: boolean
  model: Launch["model"]
  defaultModel: Launch["model"]
  providers: Provider[]
  variants: string[]
  activeVariant: string | undefined
  sessionID: string
  history: Prompt[]
  sessionTitle?: string
  agent: string | undefined
  location: LocationRef
  switching?: Promise<void>
  selectSubagent?: (sessionID: string | undefined) => void
  session?: Promise<void>
  stream?: Promise<StreamState>
}

type ClientAttempt = {
  sdk: Launch["sdk"]
  generation: number
  signal: AbortSignal
}

function variantsFor(providers: Provider[], model: Launch["model"]) {
  if (!model) {
    return []
  }

  return Object.keys(providers.find((item) => item.id === model.providerID)?.models?.[model.modelID]?.variants ?? {})
}

function formRequestOptions(location: LocationRef | undefined) {
  if (!location) return
  return {
    headers: {
      "x-opencode-directory": encodeURIComponent(location.directory),
    },
  }
}

function formAlreadySettled(error: unknown) {
  return !!error && typeof error === "object" && "_tag" in error && error._tag === "FormAlreadySettledError"
}

function abortable<A>(task: Promise<A>, signal: AbortSignal): Promise<A | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const abort = () => {
      signal.removeEventListener("abort", abort)
      resolve(undefined)
    }
    signal.addEventListener("abort", abort, { once: true })
    void task.then(
      (value) => {
        signal.removeEventListener("abort", abort)
        resolve(value)
      },
      () => {
        signal.removeEventListener("abort", abort)
        resolve(undefined)
      },
    )
  })
}

// Core runtime loop. Boot resolves the SDK context, then we set up the
// lifecycle (renderer + footer), wire the stream transport for SDK events,
// and feed prompts through the queue until the user exits.
//
// Files only attach on the first prompt turn -- after that, includeFiles
// flips to false so subsequent turns don't re-send attachments.
async function run(input: RuntimeInput, deps: RuntimeDeps = {}): Promise<Restart | undefined> {
  const start = input.host.startup.now()
  const log = input.host.diagnostics.trace
  const config = input.config
  const configState: { current: Settings } = { current: resolveSettings() }
  const miniConfigTask = resolveConfig(input.miniConfig, input.host.platform).then((miniConfig) => {
    configState.current = resolveSettings(miniConfig)
    return miniConfig
  })
  const ctx = await input.boot()
  const runtimeController = new AbortController()
  const session = {
    first: true,
    history: [] as Prompt[],
    model: undefined as Launch["model"],
    variant: undefined as string | undefined,
  }
  const savedVariant = await input.host.preferences.resolveVariant(ctx.model)
  const state: RuntimeState = {
    sdk: ctx.sdk,
    shown: !session.first,
    model: ctx.model ?? session.model,
    defaultModel: undefined,
    providers: [],
    variants: [],
    activeVariant: resolveVariant(ctx.variant, session.variant, savedVariant, []),
    sessionID: "",
    history: [...session.history],
    agent: ctx.agent,
    location: ctx.location,
  }
  let cancelWaiting: ((id: string) => boolean) | undefined
  const settleForm = async (sessionID: string, formID: string) => {
    if (!state.stream) return
    const stream = await state.stream
    stream.handle.settleForm?.(sessionID, formID)
  }
  let restart: { draft?: Prompt } | undefined
  const update = createUpdate({
    updater: input.updater,
    relaunch: (draft) => {
      restart = { draft }
      footer.close()
    },
    version: () => state.sdk.server.info().then((info) => info.version),
  })
  const shell = await (deps.createLifecycle ?? createLifecycle)({
    host: input.host,
    getDirectory: () => state.location.directory,
    findFiles: (query) =>
      state.sdk.file
        .find({
          query,
          type: "file",
          location: { directory: state.location.directory },
        })
        .then((result) => result.data.map((file) => file.path))
        .catch(() => []),
    agents: [],
    references: [],
    sessionID: state.sessionID,
    sessionTitle: state.sessionTitle,
    getSessionID: () => state.sessionID,
    first: session.first,
    history: state.history,
    agent: state.agent,
    model: state.model,
    variant: state.activeVariant,
    miniConfig: miniConfigTask,
    onSettingChange: config
      ? async (change) => {
          const info = await config.update((draft) => {
            if (!draft.mini || typeof draft.mini !== "object") draft.mini = {}
            if (change.key === "verbosity") {
              Object.assign(draft.mini, verbosityPreset(change.value))
              return
            }
            draft.mini[change.key] = change.value
          })
          configState.current = resolveSettings(info)
          return configState.current
        }
      : undefined,
    onPermissionReply: async (next) => {
      log?.write("send.permission.reply", next)
      await state.sdk.permission.reply(next)
    },
    onFormReply: async (next) => {
      try {
        await state.sdk.session.form.reply(
          next,
          formRequestOptions(next.sessionID === "global" ? next.location : undefined),
        )
      } catch (error) {
        if (!formAlreadySettled(error)) throw error
      }
      await settleForm(next.sessionID, next.formID)
    },
    onFormCancel: async (next) => {
      try {
        await state.sdk.session.form.cancel(
          next,
          formRequestOptions(next.sessionID === "global" ? next.location : undefined),
        )
      } catch (error) {
        if (!formAlreadySettled(error)) throw error
      }
      await settleForm(next.sessionID, next.formID)
    },
    onCycleVariant: () => {
      const model = state.model ?? state.defaultModel
      if (!model || state.variants.length === 0) {
        return {
          status: "no variants available",
        }
      }

      if (!state.model) state.model = model
      state.activeVariant = cycleVariant(state.activeVariant, state.variants)
      void input.host.preferences.saveVariant(model, state.activeVariant)
      return {
        status: state.activeVariant ? `variant ${state.activeVariant}` : "variant default",
        modelLabel: formatModelLabel(model, state.activeVariant, state.providers),
        variant: state.activeVariant,
      }
    },
    onAgentSelect: (agent) => {
      state.agent = agent
    },
    onModelSelect: async (model) => {
      if (state.model?.providerID === model.providerID && state.model.modelID === model.modelID) {
        return
      }

      state.model = model
      state.activeVariant = undefined
      state.variants = variantsFor(state.providers, model)
      const switching = input.host.preferences.resolveVariant(model).then((saved) => {
        const current = state.model
        if (!current || current.providerID !== model.providerID || current.modelID !== model.modelID) {
          return
        }

        state.activeVariant = resolveVariant(undefined, undefined, saved, state.variants)
      })
      state.switching = switching
      await switching
      if (state.switching === switching) {
        state.switching = undefined
      }

      const current = state.model
      if (!current || current.providerID !== model.providerID || current.modelID !== model.modelID) {
        return
      }

      return {
        modelLabel: formatModelLabel(model, state.activeVariant, state.providers),
        status: `model ${model.modelID}`,
        variant: state.activeVariant,
        variants: state.variants,
      }
    },
    onVariantSelect: async (variant) => {
      const model = state.model ?? state.defaultModel
      if (!model || state.variants.length === 0) {
        return {
          status: "no variants available",
        }
      }

      if (variant && !state.variants.includes(variant)) {
        return {
          status: `variant ${variant} unavailable`,
        }
      }

      if (!state.model) state.model = model
      state.activeVariant = variant
      void input.host.preferences.saveVariant(model, state.activeVariant)
      return {
        status: state.activeVariant ? `variant ${state.activeVariant}` : "variant default",
        modelLabel: formatModelLabel(model, state.activeVariant, state.providers),
        variant: state.activeVariant,
        variants: state.variants,
      }
    },
    onHurry: () => void state.stream?.then((item) => item.handle.hurry()).catch(() => {}),
    onInterrupt: () => {
      if (!state.sessionID) {
        return false
      }

      // No in-flight guard: interruption acknowledges immediately server-side and repeating
      // it is an idempotent no-op, so repeated presses are never swallowed.
      void (
        state.stream
          ? state.stream.then((item) => item.handle.interruptActiveTurn())
          : state.sdk.session.interrupt({ sessionID: state.sessionID, resume: true })
      ).catch(() => {})
      return true
    },
    update,
    restored: input.restored,
    onCopy: async (target) => {
      if (!state.sessionID) return
      const page = await state.sdk.message.list(
        { sessionID: state.sessionID, limit: 200, order: "desc" },
        { signal: runtimeController.signal },
      )
      return copyText(page.data, target)
    },
    onQueuedPromptAction: async (action, inboxID) => {
      if (action === "cancel" && cancelWaiting?.(inboxID)) return
      if (!state.sessionID) return
      log?.write(`send.pending.${action}`, { sessionID: state.sessionID, inboxID })
      if (action === "cancel") {
        await state.sdk.session.inbox.cancel({ sessionID: state.sessionID, inboxID })
        return
      }
      await state.sdk.session.inbox.update({ sessionID: state.sessionID, inboxID, delivery: action })
    },
    onSubagentInterrupt: (sessionID) => {
      log?.write("send.subagent.interrupt", { sessionID })
      void state.sdk.session.interrupt({ sessionID }).catch(() => {})
    },
    onSubagentSelect: (sessionID) => {
      state.selectSubagent?.(sessionID)
      log?.write("subagent.select", {
        sessionID,
      })
    },
  })
  const { animations } = await miniConfigTask
  const footer = shell.footer
  const firstPaint = footer.idle().catch(() => {})
  const offRuntimeClose = footer.onClose(() => {
    runtimeController.abort()
  })
  let warning = input.warning
  let clientGeneration = 0
  let clientController = new AbortController()
  let modelAttempt: AbortController | undefined
  let modelLoad: Promise<void> | undefined
  let modelLoadQueued = false
  let modelLoadStarted = false

  const updateClient = (sdk: Launch["sdk"]) => {
    if (state.sdk === sdk) return
    state.sdk = sdk
    clientGeneration++
    clientController.abort()
    clientController = new AbortController()
    modelAttempt?.abort()
    if (modelLoadStarted && !state.model) void requestModelLoad()
    // Another window may have updated and restarted the server.
    if (state.sessionID) void update.look()
  }

  const clientAttempt = (signal?: AbortSignal): ClientAttempt => ({
    sdk: state.sdk,
    generation: clientGeneration,
    signal: AbortSignal.any(
      signal
        ? [runtimeController.signal, clientController.signal, signal]
        : [runtimeController.signal, clientController.signal],
    ),
  })

  const currentClient = (attempt: ClientAttempt) =>
    !footer.isClosed && !attempt.signal.aborted && attempt.generation === clientGeneration && attempt.sdk === state.sdk

  const ensureSession = () => {
    if (state.sessionID) {
      return Promise.resolve()
    }

    if (state.session) {
      return state.session
    }

    const task = input
      .resolveSession(state.sdk, runtimeController.signal)
      .then(async (next) => {
        if (next.sdk) updateClient(next.sdk)
        if (footer.isClosed || runtimeController.signal.aborted) return
        state.sessionID = next.sessionID
        state.sessionTitle = next.sessionTitle ?? state.sessionTitle
        shell.setTitle(state.sessionTitle)
        state.agent = next.agent
        state.location = next.location
        state.model = next.model
        state.activeVariant = next.variant
        footer.event({ type: "agent", agent: state.agent })
        if (!next.resume) return
        const resumed = await resolveSessionInfo(state.sdk, next.sessionID, next.model, runtimeController.signal)
        if (footer.isClosed || runtimeController.signal.aborted) return
        session.first = resumed.first
        session.history = resumed.history
        session.model = resumed.model
        session.variant = resumed.variant
        state.shown = !resumed.first
        state.history = [...resumed.history]
        state.model = next.model ?? resumed.model
        const resumedSavedVariant = state.model ? await input.host.preferences.resolveVariant(state.model) : undefined
        state.activeVariant = resolveVariant(next.variant, resumed.variant, resumedSavedVariant, [])
        session.variant = state.activeVariant
        footer.event({ type: "history", history: resumed.history })
        footer.event({ type: "first", first: resumed.first })
        if (footer.isClosed || runtimeController.signal.aborted) return
        await shell.clearChat()
      })
      .catch((error) => {
        if (footer.isClosed || runtimeController.signal.aborted) return
        throw error
      })
    state.session = task
    void task.catch(() => {
      if (state.session === task) state.session = undefined
    })
    return task
  }

  const currentModelLoad = (generation: number, sdk: Launch["sdk"]) =>
    !footer.isClosed && !runtimeController.signal.aborted && generation === clientGeneration && sdk === state.sdk

  const loadCurrentModel = async () => {
    const generation = clientGeneration
    const sdk = state.sdk
    const selected = state.model
    const controller = new AbortController()
    const signal = AbortSignal.any([runtimeController.signal, controller.signal])
    modelAttempt = controller
    try {
      const info = await abortable(resolveModelInfo(sdk, state.location, signal), signal)
      if (
        !info ||
        !currentModelLoad(generation, sdk) ||
        (selected && (state.model?.providerID !== selected.providerID || state.model.modelID !== selected.modelID))
      )
        return
      applyModelInfo(
        info,
        selected ? session.variant : state.activeVariant,
        { sdk, generation, signal },
        !!selected,
        savedVariant,
      )
    } finally {
      if (modelAttempt === controller) modelAttempt = undefined
    }
  }

  function requestModelLoad(): Promise<void> {
    modelLoadQueued = true
    if (modelLoad || footer.isClosed) return modelLoad ?? Promise.resolve()
    const task = (async () => {
      while (modelLoadQueued && !footer.isClosed) {
        modelLoadQueued = false
        await loadCurrentModel()
      }
    })()
    modelLoad = task
    const cleanup = () => {
      if (modelLoad === task) modelLoad = undefined
      if (modelLoadQueued && !footer.isClosed) void requestModelLoad()
    }
    void task.then(cleanup, cleanup)
    return task
  }

  const modelTask = firstPaint.then(async () => {
    if (footer.isClosed) return
    await ensureSession()
    if (footer.isClosed) return
    modelLoadStarted = true
    return requestModelLoad()
  })
  const applyCatalog = (
    catalog: {
      agents: Awaited<ReturnType<typeof loadAgents>>
      references: Awaited<ReturnType<typeof loadReferences>>
      commands: Awaited<ReturnType<typeof loadCommands>>
    },
    attempt: ClientAttempt,
  ) => {
    if (!currentClient(attempt)) return
    footer.event({
      type: "catalog",
      agents: catalog.agents,
      references: catalog.references,
      commands: catalog.commands,
    })
  }

  const fetchCatalog = async (attempt: ClientAttempt) => {
    const [agents, references, commands] = await Promise.all([
      loadAgents(attempt.sdk, state.location, attempt.signal),
      loadReferences(attempt.sdk, state.location, attempt.signal),
      loadCommands(attempt.sdk, state.location, attempt.signal),
    ])
    return { agents, references, commands }
  }

  const loadCatalog = async (attempt: ClientAttempt) => {
    const catalog = await abortable(
      Promise.all([
        loadAgents(attempt.sdk, state.location, attempt.signal).catch(() => []),
        loadReferences(attempt.sdk, state.location, attempt.signal).catch(() => []),
        loadCommands(attempt.sdk, state.location, attempt.signal).catch(() => []),
      ]).then(([agents, references, commands]) => ({ agents, references, commands })),
      attempt.signal,
    )
    if (catalog) applyCatalog(catalog, attempt)
  }

  function applyModelInfo(
    info: Awaited<ReturnType<typeof resolveModelInfo>>,
    current: string | undefined,
    attempt: ClientAttempt,
    boot = false,
    saved = savedVariant,
  ) {
    if (!currentClient(attempt)) return
    state.providers = info.providers
    const model = state.model ?? state.defaultModel
    state.variants = variantsFor(state.providers, model)
    state.activeVariant = boot
      ? resolveVariant(ctx.variant, current, saved, state.variants)
      : current && !state.variants.includes(current)
        ? undefined
        : current
    if (footer.isClosed) return
    footer.event({ type: "models", providers: info.providers })
    footer.event({ type: "variants", variants: state.variants, current: state.activeVariant })
    if (model)
      footer.event({
        type: "model",
        model: formatModelLabel(model, state.activeVariant, state.providers),
        selection: model,
      })
  }

  let catalogRefresh:
    | {
        attempt: ClientAttempt
        source: AbortSignal | undefined
        queued: boolean
        task: Promise<void>
      }
    | undefined
  let defaultModelLoad: Promise<void> | undefined
  let defaultModelQueued = false
  const loadDefaultModel = (attempt: ClientAttempt) => {
    if (state.model || !currentClient(attempt)) return
    if (defaultModelLoad) {
      defaultModelQueued = true
      return
    }
    defaultModelQueued = false
    defaultModelLoad = attempt.sdk.model
      .default(
        {
          location: {
            directory: state.location.directory,
          },
        },
        { signal: attempt.signal },
      )
      .then(async (result) => {
        if (!result.data || state.model || !currentClient(attempt)) return
        const model = { providerID: result.data.providerID, modelID: result.data.id }
        const changed =
          state.defaultModel?.providerID !== model.providerID || state.defaultModel.modelID !== model.modelID
        const saved = changed ? await input.host.preferences.resolveVariant(model) : undefined
        if (state.model || !currentClient(attempt)) return
        state.defaultModel = model
        state.variants = variantsFor(state.providers, model)
        if (changed) state.activeVariant = resolveVariant(ctx.variant, state.activeVariant, saved, state.variants)
        if (state.activeVariant) state.model = model
        footer.event({ type: "variants", variants: state.variants, current: state.activeVariant })
        footer.event({
          type: "model",
          model: formatModelLabel(model, state.activeVariant, state.providers),
          selection: model,
        })
      })
      .catch(() => {})
      .finally(() => {
        defaultModelLoad = undefined
        if (defaultModelQueued) loadDefaultModel(clientAttempt())
      })
  }
  const requestCatalogRefresh = (signal?: AbortSignal): Promise<void> => {
    const attempt = clientAttempt(signal)
    if (!currentClient(attempt)) return Promise.resolve()
    const running = catalogRefresh
    if (
      running &&
      !running.attempt.signal.aborted &&
      running.attempt.generation === attempt.generation &&
      running.attempt.sdk === attempt.sdk
    ) {
      running.queued = true
      return running.task
    }

    const refresh = {
      attempt,
      source: signal,
      queued: true,
      task: Promise.resolve(),
    }
    const task = (async () => {
      await Promise.all([abortable(modelTask, attempt.signal), abortable(initialCatalog, attempt.signal)])
      while (refresh.queued && currentClient(attempt)) {
        refresh.queued = false
        const [catalog, info] = await Promise.all([
          abortable(fetchCatalog(attempt), attempt.signal),
          abortable(resolveModelInfoStrict(attempt.sdk, state.location, attempt.signal), attempt.signal),
        ])
        if (!currentClient(attempt)) return
        if (catalog) applyCatalog(catalog, attempt)
        if (info) applyModelInfo(info, state.activeVariant, attempt)
        loadDefaultModel(attempt)
      }
    })()
    refresh.task = task
    catalogRefresh = refresh
    const cleanup = () => {
      if (catalogRefresh !== refresh) return
      catalogRefresh = undefined
      if (refresh.queued && currentClient(attempt)) void requestCatalogRefresh(refresh.source)
    }
    void task.then(cleanup, cleanup)
    return task
  }

  void firstPaint
    .then(() => ensureSession())
    .then(() => update.look())
    .catch(() => {})

  const initialCatalog = firstPaint
    .then(() => (footer.isClosed ? undefined : ensureSession()))
    .then(() => (footer.isClosed ? undefined : loadCatalog(clientAttempt())))
    .catch(() => {})
  void initialCatalog

  if (input.host.startup.showTiming) {
    void firstPaint.then(() => {
      if (footer.isClosed) return
      footer.append({
        kind: "system",
        text: `startup ${Math.max(0, Math.round(input.host.startup.now() - start))}ms`,
        phase: "final",
        source: "system",
      })
    })
  }

  let streamTask = deps.streamTransport
  const loadStreamTransport = () => {
    if (streamTask) return streamTask
    streamTask = import("../stream/transport")
    return streamTask
  }
  const ensureStream = () => {
    if (state.stream) {
      return state.stream
    }

    // Share eager prewarm and first-turn boot through one in-flight promise,
    // but clear it if transport creation fails so a later prompt can retry.
    const next = (async () => {
      await ensureSession()
      // Earlier messages print in their agents' colours, which come with the catalog.
      if (state.shown) await initialCatalog
      if (footer.isClosed) {
        throw new Error("runtime closed")
      }

      const mod = await loadStreamTransport()
      if (footer.isClosed) {
        throw new Error("runtime closed")
      }

      const handle = await mod
        .createTransport({
          sdk: state.sdk,
          reconnect: input.reconnect,
          onClient: updateClient,
          location: state.location,
          sessionID: state.sessionID,
          thinking: () => configState.current.thinking === "show",
          tools: () => configState.current.tools === "show",
          full: () => configState.current.shell_output === "show",
          smooth: () => animations !== false,
          replay: input.replay,
          replayLimit: input.replayLimit,
          footer,
          onSessionTitle: (title) => {
            state.sessionTitle = title
            shell.setTitle(title)
          },
          trace: log,
          onCatalogRefresh: requestCatalogRefresh,
          contextLimit: (model) =>
            state.providers.find((provider) => provider.id === model.providerID)?.models[model.modelID]?.limit?.context,
        })
        // An error is printed too, so a chat that can't load must not hold up what follows it.
        .finally(() => input.restored && footer.event({ type: "restored" }))
      if (footer.isClosed) {
        await handle.close()
        throw new Error("runtime closed")
      }

      if (warning) footer.append({ kind: "system", source: "system", phase: "final", text: warning })
      warning = undefined
      state.selectSubagent = (sessionID) => handle.selectSubagent(sessionID)
      return { mod, handle }
    })()
    state.stream = next
    void next.catch(() => {
      if (state.stream === next) {
        state.stream = undefined
      }
    })
    return next
  }

  const renderPromptError = async (prompt: Pick<Prompt, "messageID">, error: unknown, signal?: AbortSignal) => {
    if (signal?.aborted || footer.isClosed) return
    const text =
      (await state.stream?.then((item) => item.mod).catch(() => undefined))?.formatUnknownError(error) ??
      errorMessage(error)
    const commit = {
      kind: "error",
      text,
      phase: "start",
      source: "system",
      messageID: prompt.messageID,
    } as const
    footer.append(commit)
  }

  const runQueue = async () => {
    await firstPaint
    if (footer.isClosed) return
    await ensureSession()
    if (footer.isClosed) return
    await modelTask
    if (footer.isClosed) return

    const mod = await import("./queue")
    const createSession = input.createSession
    await mod.runPromptQueue({
      footer,
      initialInput: input.initialInput,
      trace: log,
      onSend: (prompt) => {
        state.shown = true
        state.history.push({ ...prompt, delivery: undefined })
      },
      admit: async (prompt, delivery, signal) => {
        await state.switching?.catch(() => {})
        const next = await ensureStream()
        await next.handle.admitPromptTurn(
          {
            agent: state.agent,
            model: state.model,
            variant: state.activeVariant,
            prompt,
            signal,
          },
          delivery,
        )
      },
      onAdmissionError: renderPromptError,
      onCompact: async () => {
        const next = await ensureStream()
        await next.handle.compact()
      },
      settle: async () => {
        const next = await ensureStream()
        await next.handle.waitForIdle()
      },
      bindCancel: (cancel) => (cancelWaiting = cancel),
      onError: (error) => renderPromptError({ messageID: SessionMessage.ID.create() }, error),
      onNewSession: createSession
        ? async () => {
            try {
              await state.switching?.catch(() => {})
              const created = await createSession(
                state.sdk,
                {
                  location: newSessionLocation(
                    (await miniConfigTask).session.new_location,
                    input.directory,
                    state.location,
                  ),
                  agent: state.agent,
                  model: state.model,
                  variant: state.activeVariant,
                },
                runtimeController.signal,
              )
              if (!created.sessionID) throw new Error("Failed to create session")
              await footer.idle().catch(() => {})
              await state.stream?.then((item) => item.handle.close()).catch(() => {})
              state.stream = undefined
              state.session = undefined
              state.selectSubagent = undefined
              state.shown = false
              state.sessionID = created.sessionID
              state.sessionTitle = created.sessionTitle
              shell.setTitle(state.sessionTitle)
              state.agent = created.agent ?? state.agent
              state.location = created.location
              state.model = created.model
              state.activeVariant = created.variant
              footer.event({ type: "agent", agent: state.agent })
              state.history = []
              log?.write("session.new", {
                sessionID: state.sessionID,
              })
              footer.event({
                type: "stream.subagent",
                state: {
                  tabs: [],
                  details: {},
                  permissions: [],
                  forms: [],
                },
              })
              footer.event({ type: "stream.view", view: { type: "prompt" } })
              footer.event({ type: "queued.prompts", prompts: [] })
              footer.event({
                type: "stream.patch",
                patch: {
                  phase: "idle",
                  usage: undefined,
                  first: true,
                },
              })
              // What is printed in the terminal stays there, so a line says where the new session starts.
              if (resolveSettings(await miniConfigTask).fullscreen) await shell.clearChat()
              else
                footer.append({
                  kind: "system",
                  text: `new session ${state.sessionID}`,
                  phase: "final",
                  source: "system",
                })
              // Connect to the new session now, so its events arrive before the first prompt.
              void ensureStream().catch(() => {})
            } catch (error) {
              footer.event({
                type: "stream.patch",
                patch: {
                  phase: "idle",
                  status: "failed to start new session",
                },
              })
              const commit = {
                kind: "error",
                text: errorMessage(error),
                phase: "start",
                source: "system",
                messageID: SessionMessage.ID.create(),
              } as const
              footer.append(commit)
            }
          }
        : undefined,
      run: async (prompt, signal, admitted) => {
        await state.switching?.catch(() => {})

        try {
          const next = await ensureStream()
          await next.handle.runPromptTurn(
            {
              agent: state.agent,
              model: state.model,
              variant: state.activeVariant,
              prompt,
              signal,
            },
            admitted,
          )
        } catch (error) {
          await renderPromptError(prompt, error, signal)
        }
      },
    })
  }

  try {
    void firstPaint
      .then(() => {
        if (footer.isClosed) {
          return
        }

        return ensureStream()
      })
      .catch(() => {})

    try {
      await runQueue()
    } finally {
      await state.stream?.then((item) => item.handle.close()).catch(() => {})
    }
  } finally {
    runtimeController.abort()
    offRuntimeClose()

    await shell.close({
      showExit: state.shown && !!state.sessionID,
      restart: !!restart,
      sessionTitle: state.sessionTitle,
      sessionID: state.sessionID,
      history: state.history,
    })
  }
  return (
    restart && {
      sessionID: state.sessionID,
      model: state.model,
      variant: state.activeVariant,
      agent: state.agent,
      draft: restart.draft,
    }
  )
}

// Deferred mode paints before session resolution. The caller may back the
// generated client with a transport that is still acquiring a daemon.
// Returns what to open again when Mini ends to restart.
export async function startMini(input: StartInput, deps?: RuntimeDeps): Promise<Restart | undefined> {
  const sdk = input.sdk

  return run(
    {
      host: input.host,
      directory: input.directory,
      initialInput: input.initialInput,
      replay: input.replay,
      replayLimit: input.replayLimit,
      miniConfig: input.miniConfig,
      config: input.config,
      updater: input.updater,
      restored: input.restored,
      warning: input.warning,
      reconnect: input.reconnect,
      resolveSession: input.target,
      createSession: input.createSession,
      boot: async () => {
        return {
          sdk,
          location: { directory: input.directory },
          agent: input.agent,
          model: input.model,
          variant: input.variant,
        }
      },
    },
    deps,
  )
}
