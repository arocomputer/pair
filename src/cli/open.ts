// Open Mini on a session: read piped input, choose the session, and keep trying while the server restarts.
import { Service, type Endpoint } from "@opencode/client/service"
import { ClientError, OpenCode, type OpenCodeClient } from "@opencode/client/promise"
import type { StartInput } from "../runtime/runtime"
import { noTimeoutFetch } from "@opencode/util/no-timeout-fetch"
import { setTimeout } from "node:timers/promises"
import { text } from "node:stream/consumers"
import { createHost, NO_TERMINAL, withStdin } from "./host"
import { parseModelRef, resolveSessionTarget } from "./target"
import { sessionEnvironment } from "./env"

export type Options = {
  server: {
    endpoint: Endpoint
    reconnect?: (signal: AbortSignal) => Promise<Endpoint>
  }
  continue?: boolean
  session?: string
  fork?: boolean
  model?: string
  agent?: string
  prompt?: string
  replay?: boolean
  replayLimit?: number
  miniConfig?: StartInput["miniConfig"]
  config?: StartInput["config"]
  updater?: StartInput["updater"]
  restored?: StartInput["restored"]
  warning?: StartInput["warning"]
  paths: { home: string; state: string; log: string }
}

type Model = StartInput["model"]

class InputError extends Error {}

/** Runs until the user leaves. Returns what to open again when Mini is to restart. */
export async function openSession(input: Options) {
  try {
    validate(input)
    return await withStdin(async (terminal) => {
      const initialInput = mergeInput(process.stdin.isTTY ? undefined : await text(process.stdin), input.prompt)
      const frontendTask = import("../runtime/runtime")
      const directory = process.cwd()
      const connection = createConnection(input.server)
      const sdk = connection.sdk
      const environment = input.server.reconnect ? sessionEnvironment() : undefined
      const requested = parseModel(input.model)
      const model = requested ? { providerID: requested.providerID, modelID: requested.id } : undefined
      const resolveTarget = async (initial: OpenCodeClient, signal: AbortSignal) => {
        const resolved = await resolveWithReconnect({
          sdk: initial,
          reconnect: connection.reconnect,
          signal,
          resolve: (client) =>
            resolveSessionTarget({
              client,
              location: { directory },
              continue: input.continue,
              session: input.session,
              fork: input.fork,
              model: requested,
              agent: input.agent,
              environment,
              signal,
            }).catch((error) => {
              if (error instanceof Error && error.message === "Session not found") throw new InputError(error.message)
              throw error
            }),
        })
        const target = resolved.value
        return {
          sdk: resolved.sdk,
          sessionID: target.session.id,
          sessionTitle: target.session.title,
          location: target.location,
          model: target.model ? { providerID: target.model.providerID, modelID: target.model.id } : undefined,
          variant: target.model?.variant,
          agent: target.agent,
          resume: target.resume,
        }
      }
      const create = (
        client: OpenCodeClient,
        next: {
          location: { directory: string }
          agent: string | undefined
          model: Model
          variant: string | undefined
        },
        signal?: AbortSignal,
      ) =>
        resolveSessionTarget({
          client,
          location: { directory: next.location.directory },
          agent: next.agent,
          environment,
          model: next.model
            ? { providerID: next.model.providerID, id: next.model.modelID, variant: next.variant }
            : undefined,
          signal,
        }).then((target) => ({
          sessionID: target.session.id,
          sessionTitle: target.session.title,
          location: target.location,
          model: target.model ? { providerID: target.model.providerID, modelID: target.model.id } : undefined,
          variant: target.model?.variant,
          agent: target.agent,
          resume: false,
        }))
      const frontend = await frontendTask
      return frontend.startMini({
        host: createHost({ terminal, directory, paths: input.paths }),
        sdk,
        directory,
        target: resolveTarget,
        reconnect: connection.reconnect,
        createSession: create,
        agent: input.agent,
        model,
        variant: requested?.variant,
        initialInput,
        replay: input.replay ?? true,
        replayLimit: input.replayLimit,
        miniConfig: input.miniConfig,
        config: input.config,
        updater: input.updater,
        restored: input.restored,
        warning: input.warning,
      })
    })
  } catch (error) {
    if (error instanceof InputError || (error instanceof Error && error.message === NO_TERMINAL)) fail(error.message)
    throw error
  }
}

/** @internal Exported for CLI boundary tests. */
export function createConnection(input: Options["server"]) {
  const make = (endpoint: Endpoint) =>
    OpenCode.make({
      baseUrl: endpoint.url,
      headers: Service.headers(endpoint),
      // Session waits can remain idle until background work finishes.
      fetch: noTimeoutFetch,
    })
  const reconnect = input.reconnect
  return {
    sdk: make(input.endpoint),
    reconnect: reconnect
      ? async (signal: AbortSignal) => {
          const endpoint = await reconnect(signal)
          return make(endpoint)
        }
      : undefined,
  }
}

/** @internal Exported for reconnect lifecycle tests. */
export async function resolveWithReconnect<A>(input: {
  sdk: OpenCodeClient
  reconnect?: (signal: AbortSignal) => Promise<OpenCodeClient>
  signal: AbortSignal
  resolve: (sdk: OpenCodeClient) => Promise<A>
}) {
  let sdk = input.sdk
  while (true) {
    try {
      return { sdk, value: await input.resolve(sdk) }
    } catch (error) {
      if (!input.reconnect || !(error instanceof ClientError) || error.reason !== "Transport") throw error
      while (true) {
        try {
          sdk = await input.reconnect(input.signal)
          break
        } catch (resolveError) {
          if (input.signal.aborted) throw resolveError
          await setTimeout(250, undefined, { signal: input.signal })
        }
      }
    }
  }
}

export function requireTerminal() {
  if (!process.stdout.isTTY) fail("mini requires a TTY stdout")
}

/** @internal Exported for testing. */
export function mergeInput(piped: string | undefined, prompt: string | undefined) {
  if (!prompt) return piped || undefined
  if (!piped) return prompt
  return piped + "\n" + prompt
}

function validate(input: Options) {
  requireTerminal()
  if (input.replayLimit !== undefined && (!Number.isInteger(input.replayLimit) || input.replayLimit <= 0)) {
    fail("--replay-limit must be a positive integer")
  }
  if (input.fork && !input.continue && !input.session) fail("--fork requires --continue or --session")
}

function parseModel(value?: string) {
  try {
    return parseModelRef(value)
  } catch {
    throw new InputError("--model must use the format provider/model[#variant]")
  }
}

function fail(message: string): never {
  process.stderr.write(`\x1b[91m\x1b[1mError: \x1b[0m${message}\n`)
  process.exit(1)
}
