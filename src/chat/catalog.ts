// Load what the server offers (agents, commands, references, providers) in the shapes the menus use.
import type {
  AgentListOutput,
  CommandListOutput,
  LocationRef,
  ModelListOutput,
  OpenCodeClient,
  ProviderListOutput,
} from "@opencode/client/promise"
import type { Agent, Command, Provider, Reference } from "./types"

type CurrentAgent = AgentListOutput["data"][number]
type CurrentCommand = CommandListOutput["data"][number]
type CurrentProvider = ProviderListOutput["data"][number]
type CurrentModel = ModelListOutput["data"][number]

function location(ref: LocationRef) {
  return {
    location: {
      directory: ref.directory,
    },
  }
}

function defaultCost(model: CurrentModel) {
  const picked = model.cost.find((cost) => cost.tier === undefined) ?? model.cost[0]
  if (!picked) return
  return model.cost.every((cost) => cost.input === 0) ? 0 : picked.input
}

function toAgent(input: CurrentAgent): Agent {
  return {
    id: input.id,
    name: input.name,
    description: input.description,
    color: input.color,
    mode: input.mode,
    hidden: input.hidden,
  }
}

function toCommand(input: CurrentCommand): Command {
  return {
    name: input.name,
    description: input.description,
  }
}

export function toProviders(providers: CurrentProvider[], models: CurrentModel[]): Provider[] {
  const grouped = new Map<string, Provider>()

  for (const provider of providers) {
    grouped.set(provider.id, {
      id: provider.id,
      name: provider.name,
      integrationID: provider.integrationID,
      models: {},
    })
  }

  for (const model of models) {
    const provider = grouped.get(model.providerID) ?? {
      id: model.providerID,
      name: model.providerID,
      models: {},
    }
    const cost = defaultCost(model)
    provider.models[model.id] = {
      name: model.name,
      cost: cost === undefined ? undefined : { input: cost },
      limit: { context: model.limit.context },
      status: model.status,
      variants: Object.fromEntries((model.variants ?? []).map((variant) => [variant.id, {}])),
    }
    grouped.set(provider.id, provider)
  }

  return [...grouped.values()]
}

export async function loadAgents(sdk: OpenCodeClient, ref: LocationRef, signal?: AbortSignal): Promise<Agent[]> {
  const result = await sdk.agent.list(location(ref), ...requestOptions(signal))
  return result.data.map(toAgent)
}

export async function loadCommands(sdk: OpenCodeClient, ref: LocationRef, signal?: AbortSignal): Promise<Command[]> {
  const commands = await sdk.command.list(location(ref), ...requestOptions(signal))
  return commands.data.map(toCommand)
}

export async function loadReferences(
  sdk: OpenCodeClient,
  ref: LocationRef,
  signal?: AbortSignal,
): Promise<Reference[]> {
  const result = await sdk.reference.list(location(ref), ...requestOptions(signal))
  return result.data.filter((reference) => !reference.hidden)
}

export async function loadProviders(sdk: OpenCodeClient, ref: LocationRef, signal?: AbortSignal): Promise<Provider[]> {
  const [providers, models] = await Promise.all([
    sdk.provider.list(location(ref), ...requestOptions(signal)),
    sdk.model.list(location(ref), ...requestOptions(signal)),
  ])
  return toProviders([...providers.data], [...models.data])
}

export function requestOptions(signal?: AbortSignal): [] | [{ signal: AbortSignal }] {
  return signal ? [{ signal }] : []
}
