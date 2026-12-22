// The variants and favorite models saved in `model.json`, which OpenCode shares.
import { readJson, writeJsonAtomic } from "./persistence"
import { isRecord } from "./record"
import { Flock } from "@opencode/util/flock"
import path from "node:path"

export type PreferredModel = {
  providerID: string
  modelID: string
}

/** The whole file. OpenCode keeps more in it than Pair uses, and a save must leave that as it is. */
type Saved = Record<string, unknown> & {
  variant: Record<string, string | undefined>
  favorite: PreferredModel[]
}

function models(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item): PreferredModel[] => {
    if (!isRecord(item) || typeof item.providerID !== "string" || typeof item.modelID !== "string") return []
    return item.providerID && item.modelID ? [{ providerID: item.providerID, modelID: item.modelID }] : []
  })
}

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

/** The favorites with `model` added at the front, or taken out. */
export function favoriteModels(model: PreferredModel, favorites: PreferredModel[], enabled: boolean) {
  const others = favorites.filter((item) => preferenceKey(item) !== preferenceKey(model))
  return enabled ? [{ providerID: model.providerID, modelID: model.modelID }, ...others] : others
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
  return { ...root, variant: variants(root.variant), favorite: models(root.favorite) }
}

export function createPreferences(filePath: string) {
  let pending: Promise<unknown> = Promise.resolve()
  const read = () =>
    readJson<unknown>(filePath)
      .then(decodePreference)
      .catch(() => decodePreference(undefined))

  const update = (change: (saved: Saved) => Partial<Saved>) => {
    const result = pending.then(() =>
      Flock.withLock(
        filePath,
        async () => {
          const saved = await read()
          await writeJsonAtomic(filePath, { ...saved, ...change(saved) })
        },
        { dir: path.join(path.dirname(filePath), "locks") },
      ),
    )
    pending = result.catch(() => {})
    return result
  }

  return {
    async favorites() {
      await pending
      return (await read()).favorite
    },
    setFavorite(model: PreferredModel, enabled: boolean) {
      return update((saved) => ({ favorite: favoriteModels(model, saved.favorite, enabled) }))
    },
    async resolveVariant(model: PreferredModel) {
      await pending
      return normalizeModelVariant((await read()).variant[preferenceKey(model)])
    },
    saveVariant(model: PreferredModel, value: string | undefined) {
      const next = normalizeModelVariant(value) ?? "default"
      return update((saved) => ({ variant: { ...saved.variant, [preferenceKey(model)]: next } }))
    },
  }
}
