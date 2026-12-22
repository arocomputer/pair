// Pair's own releases on GitHub: finding a newer one, and installing it over the Pair that is running.
import { spawn } from "node:child_process"
import { realpathSync } from "node:fs"
import path from "node:path"
import installer from "../../install.sh" with { type: "text" }
import type { Release } from "../chat/types"
import { readVersion } from "./startup"
import { VERSION } from "./version"

/**
 * The `pair` to start for the version that is installed. Homebrew keeps each version in a folder of its own, so there
 * it is the link on the PATH. Read once, at the start: an update moves that link away from the running program.
 */
export const program = (() => {
  const link = Bun.which("pair")
  try {
    return link && realpathSync(link) === realpathSync(process.execPath) ? link : process.execPath
  } catch {
    return process.execPath
  }
})()

/** Without arguments, the releases of the running Pair. `$PAIR_RELEASES` replaces the address, as in `install.sh`. */
export function createReleases(input: { version?: string; program?: string } = {}) {
  const running = input.version ?? VERSION
  const file = input.program ?? program
  const releases = process.env.PAIR_RELEASES ?? "https://github.com/arocomputer/pair/releases"
  const installed = async () => readVersion(await run(file, ["--version"]))
  return {
    /** Nothing for a build of a checkout, such as `0.1.0-dev`. */
    async check(): Promise<Release | undefined> {
      if (!/^\d+\.\d+\.\d+$/.test(running)) return
      const [latest, current] = await Promise.all([latestRelease(releases), installed()])
      const newer = (version: string | undefined, than: string) =>
        version !== undefined && Bun.semver.order(version, than) > 0
      if (newer(latest, current ?? running)) return { program: "Pair", from: running, to: latest!, installed: false }
      // Another Pair may have installed it while this one kept running.
      if (newer(current, running)) return { program: "Pair", from: running, to: current!, installed: true }
    },
    /** Replaces the file, which the running Pair does not notice. Returns the version now installed. */
    async install(version: string) {
      const real = realpathSync(file)
      if (real.includes("/Cellar/")) {
        await run("brew", ["update"])
        await run("brew", ["upgrade", "arocomputer/tap/pair"])
      } else {
        await run("sh", ["-s", "--", "--version", version, "--dir", path.dirname(real)], installer)
      }
      const now = await installed()
      // The tap's formula follows a release by a few minutes.
      if (!now || Bun.semver.order(now, version) < 0)
        throw new Error(`${version} can't be installed yet. Try again later.`)
      return now
    },
  }
}

// The latest release redirects to its tag. Without a release there is no tag to read.
async function latestRelease(releases: string) {
  const response = await fetch(`${releases}/latest`, { redirect: "manual", signal: AbortSignal.timeout(10_000) })
  if (response.status >= 400) throw new Error(`Could not check for updates (HTTP ${response.status})`)
  return response.headers.get("location")?.match(/\/v(\d+\.\d+\.\d+)$/)?.[1]
}

/** Runs a command and returns what it printed, or throws it when the command fails. */
export function run(command: string, args: string[], input = "") {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] })
    let output = ""
    child.stdout.on("data", (data) => (output += data))
    child.stderr.on("data", (data) => (output += data))
    child.once("error", reject)
    child.once("close", (code) => (code === 0 ? resolve(output) : reject(new Error(output.trim()))))
    // A command that ends without reading its input is not an error.
    child.stdin.on("error", () => {})
    child.stdin.end(input)
  })
}
