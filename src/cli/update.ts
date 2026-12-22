// Updates to Pair and OpenCode. For OpenCode, Pair asks the same address OpenCode does, and leaves the installing to
// `opencode upgrade`. Pair's own releases are in `release.ts`.
import { Service } from "@opencode/client/service"
import { parse } from "jsonc-parser"
import { execFile } from "node:child_process"
import { readFile, realpath } from "node:fs/promises"
import path from "node:path"
import { promisify, stripVTControlCharacters } from "node:util"
import type { Release, Updater } from "../chat/types"
import { readJson, writeJsonAtomic } from "../base/persistence"
import { createReleases, run } from "./release"
import { readVersion } from "./startup"

/**
 * `server` says whose the server is: the background service every program shares, a private one that ends with Pair, or
 * a remote one, which is updated where it runs.
 */
export function createUpdater(input: {
  config: string
  state: string
  server: "shared" | "private" | "remote"
}): Updater {
  const file = path.join(input.state, "pair", "skipped-updates.json")
  const skipped = () => readJson<string[]>(file).catch((): string[] => [])
  // OpenCode's versions are saved bare, as they were before Pair had updates of its own.
  const key = (release: Release) => (release.program === "Pair" ? `pair:${release.to}` : release.to)
  const pair = createReleases()
  const remote = input.server === "remote"
  const check = async (server: string) => {
    const looks = await Promise.allSettled([pair.check(), remote ? undefined : checkOpenCode(server)])
    const found = looks.flatMap((look) => (look.status === "fulfilled" && look.value ? [look.value] : []))
    const failed = looks.find((look) => look.status === "rejected")
    if (failed && !found.length) throw failed.reason
    return found
  }
  return {
    remote,
    check,
    async notice(server) {
      if (await checksDisabled(input.config)) return []
      const [found, skip] = await Promise.all([check(server), skipped()])
      return found.filter((release) => !skip.includes(key(release)))
    },
    async skip(releases) {
      await writeJsonAtomic(file, [...(await skipped()), ...releases.map(key)].slice(-100))
    },
    async install(release) {
      if (release.program === "Pair") return pair.install(release.to)
      await run("opencode", ["upgrade"]).catch((error: Error) => {
        throw new Error(upgradeError(error.message))
      })
      return installedRelease()
    },
    restart:
      input.server === "shared"
        ? async (onStart) => {
            // The handoff keeps open terminals alive. The session's own reconnect may start the server first; both find
            // it.
            await Service.stop({ pty: "handoff" })
            onStart()
            await Service.ensure()
          }
        : undefined,
  }
}

async function checkOpenCode(server: string): Promise<Release | undefined> {
  const installed = await installedRelease()
  const latest = await latestVersion(installed ?? server)
  if (!isRelease(installed) || !isRelease(latest)) return
  if (latest !== installed) return { program: "OpenCode", from: server, to: latest, installed: false }
  // Another OpenCode may have installed it while this server kept running.
  if (isRelease(server) && installed !== server)
    return { program: "OpenCode", from: server, to: installed, installed: true }
}

// Leaves the interface responsive, unlike `installedVersion`. Not `Bun.spawn`: it searches the PATH Pair was started
// with, and `requireOpenCode` may have added to it.
const installedRelease = async () => readVersion((await promisify(execFile)("opencode", ["--version"])).stdout)

const isRelease = (version: string | undefined): version is string => /^\d+\.\d+\.\d+$/.test(version ?? "")

/** OpenCode's own setting: `update: "disable"`, or the older `autoupdate: false`. The last file that says wins. */
export async function checksDisabled(folder: string) {
  if (["1", "true"].includes(process.env.OPENCODE_DISABLE_AUTOUPDATE?.toLowerCase() ?? "")) return true
  const files = await Promise.all(
    ["config.json", "opencode.json", "opencode.jsonc"].map((name) =>
      readFile(path.join(folder, name), "utf8").then(
        (text) => parse(text, [], { allowTrailingComma: true }),
        () => undefined,
      ),
    ),
  )
  const policy = files.map((file) => file?.update ?? file?.autoupdate).findLast((value) => value !== undefined)
  return policy === "disable" || policy === false
}

async function latestVersion(current: string): Promise<string | undefined> {
  const program = await realpath(Bun.which("opencode") ?? "").catch(() => "")
  // Homebrew's own formula comes out later than OpenCode's releases, so only Homebrew knows what it can install.
  const core = program.includes("/Cellar/opencode/")
  const source = program.includes("/Cellar/") ? "homebrew" : "npm"
  const response = await fetch(
    core
      ? "https://formulae.brew.sh/api/formula/opencode.json"
      : `https://opencode.ai/update/api/latest/cli/${source}?current=${encodeURIComponent(current)}`,
    { signal: AbortSignal.timeout(10_000) },
  )
  if (!response.ok) throw new Error(`Could not check for updates (HTTP ${response.status})`)
  const data = await response.json()
  return core ? data.versions?.stable : data.version
}

/** The error in what `opencode upgrade` printed. It draws a frame: `\u25a0` starts the error and `\u2514` ends the frame. */
export function upgradeError(output: string) {
  const error = stripVTControlCharacters(output).split("\u25a0").slice(1).at(-1)?.split("\u2514")[0]
  return error?.replace(/^[\u2502 ]+/gm, "").trim() || "opencode upgrade failed"
}
