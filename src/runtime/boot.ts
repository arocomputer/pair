// What the first frame needs: settings and keys, the model catalog and the session's prompt history.
//
// Each loads on its own, so a slow one never holds up another.
import type { LocationRef } from "@opencode/client/promise"
import { resolve } from "../config/settings"
import { loadProviders } from "../chat/catalog"
import { resolveCurrentSession, sessionHistory } from "../chat/session"
import type { Settings, Launch, Prompt, Provider, MiniConfig } from "../chat/types"
import { pickVariant } from "../chat/variant"

export type ModelInfo = {
  providers: Provider[]
}

export type SessionInfo = {
  first: boolean
  history: Prompt[]
  model?: NonNullable<Launch["model"]>
  variant: string | undefined
}

function emptyModelInfo(): ModelInfo {
  return {
    providers: [],
  }
}

function emptySessionInfo(): SessionInfo {
  return {
    first: true,
    history: [],
    variant: undefined,
  }
}

function defaultConfig(platform: NodeJS.Platform): MiniConfig {
  return resolve({}, { terminalSuspend: platform !== "win32" })
}

async function loadModelInfo(sdk: Launch["sdk"], location: LocationRef, signal?: AbortSignal): Promise<ModelInfo> {
  return { providers: await loadProviders(sdk, location, signal) }
}

// Fetches available providers and variants.
export async function resolveModelInfo(
  sdk: Launch["sdk"],
  location: LocationRef,
  signal?: AbortSignal,
): Promise<ModelInfo> {
  return loadModelInfo(sdk, location, signal).catch(() => emptyModelInfo())
}

export function resolveModelInfoStrict(sdk: Launch["sdk"], location: LocationRef, signal?: AbortSignal) {
  return loadModelInfo(sdk, location, signal)
}

// Fetches session messages to determine if this is the first turn and build prompt history.
export async function resolveSessionInfo(
  sdk: Launch["sdk"],
  sessionID: string,
  model: Launch["model"],
  signal?: AbortSignal,
): Promise<SessionInfo> {
  return resolveCurrentSession(sdk, sessionID, signal)
    .then((session) => ({
      first: session.first,
      history: sessionHistory(session),
      model: session.model,
      variant: pickVariant(model ?? session.model, session),
    }))
    .catch(() => emptySessionInfo())
}

// Reads TUI config once for direct mode keymap setup and display preferences.
export async function resolveConfig(
  config?: MiniConfig | Promise<MiniConfig>,
  platform: NodeJS.Platform = "linux",
): Promise<MiniConfig> {
  return Promise.resolve(config)
    .then((value) => value ?? defaultConfig(platform))
    .catch(() => defaultConfig(platform))
}

export function resolveSettings(config?: { mini?: Partial<Settings> }): Settings {
  return {
    thinking: config?.mini?.thinking ?? "show",
    tools: config?.mini?.tools ?? "show",
    shell_output: config?.mini?.shell_output ?? "hide",
    turn_summary: config?.mini?.turn_summary ?? "show",
    footer: config?.mini?.footer ?? "show",
    splash: config?.mini?.splash ?? "show",
    work_spinner: config?.mini?.work_spinner ?? "block-soft-slide",
    mono: config?.mini?.mono ?? false,
    fullscreen: config?.mini?.fullscreen ?? false,
  }
}
