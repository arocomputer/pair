// Read and change `cli.json`.
import { Flock } from "@opencode/util/flock"
import { Option, Schema } from "effect"
import { produce, type Draft } from "immer"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { Config } from "../config/settings"

const Info = Schema.Struct({ $schema: Schema.optional(Schema.String), ...Config.Info.fields })
type Info = typeof Info.Type
const decode = Schema.decodeUnknownOption(Info)

/**
 * OpenCode's `cli.json`, which Mini shares so themes and keys are the same in both. `update` changes only the edited
 * values, keeps comments, and takes the same lock as OpenCode.
 */
export function openConfig(paths: { config: string; state: string }) {
  const file = path.join(paths.config, "cli.json")
  const read = () =>
    readFile(file, "utf8").catch((error) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
  return {
    async get(): Promise<Info> {
      const text = await read()
      return text === undefined ? {} : parseInfo(text, file)
    },
    async update(change: (draft: Draft<Info>) => void): Promise<Info> {
      const lock = await Flock.acquire(file, { dir: path.join(paths.state, "locks") })
      try {
        const text = (await read()) ?? "{}"
        const current = parseInfo(text, file)
        const edits = changes(current, produce(current, change))
        if (edits.length === 0) return current
        const formattingOptions = { tabSize: 2, insertSpaces: true }
        const updated = edits.reduce(
          (text, edit) => applyEdits(text, modify(text, edit.path, edit.value, { formattingOptions })),
          text,
        )
        const info = parseInfo(updated, file)
        await mkdir(path.dirname(file), { recursive: true })
        // Follow a link, so that it keeps pointing at someone's dotfiles.
        const target = await realpath(file).catch(() => file)
        await writeFile(`${target}.tmp`, updated.endsWith("\n") ? updated : `${updated}\n`, { mode: 0o600 })
        await rename(`${target}.tmp`, target)
        return info
      } finally {
        await lock.release()
      }
    },
  }
}

function parseInfo(text: string, file: string) {
  const errors: ParseError[] = []
  const info = Option.getOrUndefined(decode(parse(text, errors, { allowTrailingComma: true })))
  if (errors.length > 0 || !info) throw new Error(`Invalid settings in ${file}`)
  return info
}

type Edit = { path: (string | number)[]; value: unknown }

function changes(before: unknown, after: unknown, at: (string | number)[] = []): Edit[] {
  if (Object.is(before, after)) return []
  if (!isRecord(before) || !isRecord(after)) return [{ path: at, value: after }]
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) =>
    changes(before[key], after[key], [...at, key]),
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
