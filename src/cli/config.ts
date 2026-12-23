// Read and change `cli.json`.
import { Flock } from "@opencode/util/flock"
import { Result, Schema, SchemaIssue } from "effect"
import { produce, type Draft } from "immer"
import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from "jsonc-parser"
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { Config } from "../config/settings"

const Info = Schema.Struct({ $schema: Schema.optional(Schema.String), ...Config.Info.fields })
type Info = typeof Info.Type
const decode = Schema.decodeUnknownResult(Info)
const issues = SchemaIssue.makeFormatterStandardSchemaV1()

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
    async get(): Promise<Read> {
      const text = await read()
      return text === undefined ? { info: {}, ignored: [] } : parseInfo(text, file)
    },
    async update(change: (draft: Draft<Info>) => void): Promise<Info> {
      const lock = await Flock.acquire(file, { dir: path.join(paths.state, "locks") })
      try {
        const text = (await read()) ?? "{}"
        const current = parseInfo(text, file).info
        const edits = changes(current, produce(current, change))
        if (edits.length === 0) return current
        const formattingOptions = { tabSize: 2, insertSpaces: true }
        const updated = edits.reduce(
          (text, edit) => applyEdits(text, modify(text, edit.path, edit.value, { formattingOptions })),
          text,
        )
        const { info } = parseInfo(updated, file)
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

type Read = { info: Info; ignored: string[] }

/**
 * A newer OpenCode may write a value that Mini does not know. That one is left out, and named in `ignored`, so the rest
 * still counts. It stays in the file.
 */
function parseInfo(text: string, file: string): Read {
  const errors: ParseError[] = []
  // An empty file has no settings, as no file has none.
  const settings: unknown = parse(text, errors, { allowTrailingComma: true, allowEmptyContent: true }) ?? {}
  if (errors[0]) throw new Error(`cli.json isn't valid JSON: ${place(text, file, errors[0])}`)
  const ignored: string[] = []
  while (true) {
    const read = decode(settings)
    if (Result.isSuccess(read)) return { info: read.success, ignored }
    const left = leaveOut(settings, issues(read.failure.issue).issues[0]?.path ?? [])
    if (!left) throw new Error(`cli.json needs its settings in { }\n${file}`)
    ignored.push(left)
  }
}

/** What the parser stumbled over, and below it the file with the row and column, which many terminals open. */
function place(text: string, file: string, error: ParseError) {
  const said = printParseErrorCode(error.error)
    .replace(/(?!^)([A-Z])/g, " $1")
    .toLowerCase()
  const rows = text.slice(0, error.offset).split("\n")
  return `${said}\n${file}:${rows.length}:${rows.at(-1)!.length + 1}`
}

/** Removes the setting at `path`, or the one around it when that is part of a list or not there. Returns its name. */
function leaveOut(settings: unknown, path: readonly unknown[]): string | undefined {
  const keys = path.map((key) => String(isRecord(key) ? key.key : key))
  const at = (keys: string[]) =>
    keys.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), settings)
  while (keys.length > 0 && at(keys) === undefined) keys.pop()
  const parent = at(keys.slice(0, -1))
  if (keys.length === 0 || !isRecord(parent)) return
  delete parent[keys.at(-1)!]
  return keys.join(".")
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
