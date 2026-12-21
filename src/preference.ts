// The models and variants saved in `model.json`, which OpenCode shares.
import { readJson, writeJsonAtomic } from "./util/persistence"
import { isRecord } from "./util/record"
import { Flock } from "@opencode/util/flock"
import path from "node:path"

export type PreferredModel = {
  providerID: string
  modelID: string
}

/** The whole file. OpenCode keeps more in it than variants, and a save must leave that as it is. */
type Saved = Record<string, unknown> & { variant: Record<string, string | undefined> }

function variants(value: unknown) {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (key.length === 0 || typeof item !== "string" || item.length === 0) return []
      // Preserve explicit "default" so it can override an agent's configured variant.
      return [[key, item]] as const
    }),
  )
}

export function normalizeModelVariant(value: string | undefined) {
  return value === "default" ? undefined : value
}

export function preferenceKey(model: PreferredModel) {
  return `${model.providerID}/${model.modelID}`
}

export function cycleModelVariant(current: string | undefined, variants: string[]) {
  const named = variants.filter((variant) => variant !== "default")
  if (named.length === 0) return undefined
  const value = normalizeModelVariant(current)
  if (value === undefined) return named[0]
  const index = named.indexOf(value)
  if (index === -1 || index === named.length - 1) return undefined
  return named[index + 1]
}

/** @internal Exported for testing. */
export function decodePreference(value: unknown): Saved {
  const root = isRecord(value) ? value : {}
  return { ...root, variant: variants(root.variant) }
}

export function createPreferences(filePath: string) {
  let pending: Promise<unknown> = Promise.resolve()
  const read = () =>
    readJson<unknown>(filePath)
      .then(decodePreference)
      .catch(() => decodePreference(undefined))

  return {
    async resolveVariant(model: PreferredModel) {
      await pending
      return normalizeModelVariant((await read()).variant[preferenceKey(model)])
    },
    saveVariant(model: PreferredModel, value: string | undefined) {
      const result = pending.then(() =>
        Flock.withLock(
          filePath,
          async () => {
            const saved = await read()
            const variant = { ...saved.variant, [preferenceKey(model)]: normalizeModelVariant(value) ?? "default" }
            await writeJsonAtomic(filePath, { ...saved, variant })
          },
          { dir: path.join(path.dirname(filePath), "locks") },
        ),
      )
      pending = result.catch(() => {})
      return result
    },
  }
}
