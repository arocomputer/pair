// Updates to OpenCode. Pair asks the same address OpenCode does, and leaves the installing to `opencode upgrade`.
import { Service } from "@opencode/client/service"
import { parse } from "jsonc-parser"
import { execFile, spawn } from "node:child_process"
import { readFile, realpath } from "node:fs/promises"
import path from "node:path"
import { promisify, stripVTControlCharacters } from "node:util"
import type { UpdateNotice, Updater } from "../mini/types"
import { readJson, writeJsonAtomic } from "../util/persistence"
import { readVersion } from "./startup"

/** `restart` is for the shared background service. A private server ends with Pair, so the update waits for the next. */
export function createUpdater(input: { config: string; state: string; restart: boolean }): Updater {
  const file = path.join(input.state, "pair", "skipped-updates.json")
  const skipped = () => readJson<string[]>(file).catch((): string[] => [])
  const check = async (server: string): Promise<UpdateNotice | undefined> => {
    const installed = await installedRelease()
    const latest = await latestVersion(installed ?? server)
    if (!isRelease(installed) || !isRelease(latest)) return
    if (latest !== installed) return { type: "available", version: latest }
    // Another OpenCode may have installed it while this server kept running.
    if (isRelease(server) && installed !== server) return { type: "installed", version: installed }
  }
  return {
    check,
    async notice(server) {
      if (await checksDisabled(input.config)) return
      const found = await check(server)
      return found && !(await skipped()).includes(found.version) ? found : undefined
    },
    async skip(version) {
      await writeJsonAtomic(file, [...(await skipped()), version].slice(-100))
    },
    async install() {
      await upgrade()
      return installedRelease()
    },
    restart: input.restart
      ? async (onStart) => {
          // The handoff keeps open terminals alive. The session's own reconnect may start the server first; both find it.
          await Service.stop({ pty: "handoff" })
          onStart()
          await Service.ensure()
        }
      : undefined,
  }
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

function upgrade() {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("opencode", ["upgrade"], { stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    child.stdout.on("data", (data) => (output += data))
    child.stderr.on("data", (data) => (output += data))
    child.once("error", reject)
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(upgradeError(output)))))
  })
}

/** The error in what `opencode upgrade` printed. It draws a frame: `\u25a0` starts the error and `\u2514` ends the frame. */
export function upgradeError(output: string) {
  const error = stripVTControlCharacters(output).split("\u25a0").slice(1).at(-1)?.split("\u2514")[0]
  return error?.replace(/^[\u2502 ]+/gm, "").trim() || "opencode upgrade failed"
}
