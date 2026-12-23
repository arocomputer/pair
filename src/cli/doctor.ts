// `mini doctor`: what Mini finds on this machine and what is wrong with it. It only looks: it starts, saves and
// downloads nothing. It leaves out passwords and the server's address, so that it can go into a bug report.
import { fallback, Service } from "@opencode/client/service"
import { intro, log, outro } from "@clack/prompts"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import type { Writable } from "node:stream"
import { styleText } from "node:util"
import { configDirectories } from "../base/directories"
import { errorMessage } from "../base/error"
import { abbreviateHome } from "../base/path"
import { discoverThemes } from "../theme/discovery"
import { allThemes, isThemeSource, parseTheme } from "../theme/themes"
import { openConfig } from "./config"
import { findOpenCode, INSTALL, installedVersion, requireVersion } from "./startup"
import { VERSION } from "./version"

/** One row. A `problem` keeps Mini from starting and a `warning` doesn't. `more` is where it is, or what to do. */
export type Check = { name: string; found: string; trouble?: "problem" | "warning"; more?: string }

/** Prints every check, and says whether Mini can start. */
export async function doctor(paths: { config: string; state: string }) {
  const opencode = checkOpenCode()
  const checks = [
    opencode.check,
    await checkServer(opencode.version),
    ...(await checkSettings(paths, process.cwd())),
    checkTerminal(),
  ]
  report(checks)
  return !checks.some((check) => check.trouble === "problem")
}

/** Draws the frame OpenCode's own commands have. Only trouble gets a mark, so that it stands out. */
export function report(checks: Check[], output: Writable & { columns?: number } = process.stdout) {
  const label = Math.max(...checks.map((check) => check.name.length)) + 3
  // The frame takes three columns. A row that the terminal wrapped would cut through its line.
  const width = Math.max(20, (output.columns ?? Infinity) - label - 3)
  const dim = (text: string) => styleText("dim", text, { stream: output as NodeJS.WriteStream })
  const rows = (text = "") => (text ? wrap(text, width) : [])
  intro(`mini ${VERSION}`, { output })
  log.message([], { output })
  for (const check of checks) {
    const [first = "", ...rest] = rows(check.found)
    const text = [
      dim(check.name.padEnd(label)) + first,
      ...rest.map((row) => " ".repeat(label) + row),
      ...rows(check.more).map((row) => " ".repeat(label) + dim(row)),
    ]
    const options = { output, spacing: 0 }
    if (check.trouble === "problem") log.error(text.join("\n"), options)
    else if (check.trouble === "warning") log.warn(text.join("\n"), options)
    else log.message(text, options)
  }
  const count = (trouble: Check["trouble"]) => {
    const found = checks.filter((check) => check.trouble === trouble).length
    return found ? [`${found} ${trouble}${found === 1 ? "" : "s"}`] : []
  }
  outro([...count("problem"), ...count("warning")].join(", ") || "No problems found", { output })
}

const wrap = (text: string, width: number) =>
  (width === Infinity ? text : Bun.wrapAnsi(text, width, { hard: true })).split("\n")

/** An error as a row: its first line is what is wrong, and the others are where or what to do, as `failure` has it. */
function problem(name: string, error: unknown): Check {
  const [found = "", ...more] = errorMessage(error).split("\n")
  return { name, found, trouble: "problem", more: more.map(short).join("\n") }
}

const short = (file: string) => abbreviateHome(file, homedir())

function checkOpenCode(): { check: Check; version?: string } {
  const name = "OpenCode"
  const program = findOpenCode()
  if (!program) return { check: problem(name, `not installed\nInstall it with: ${INSTALL}`) }
  const version = installedVersion(program)
  if (!version) return { check: problem(name, `doesn't say its version\n${program}`) }
  try {
    requireVersion(version)
  } catch (error) {
    return { check: problem(name, error), version }
  }
  return { check: { name, found: `${version} · ${short(program)}` }, version }
}

/** Looks at the background service that `opencode` shares. `file` is where that service registers itself. */
export async function checkServer(installed?: string, file = fallback()): Promise<Check> {
  const name = "Server"
  const service: { pid: number; version?: string } | undefined = await readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => undefined)
  if (!service || !alive(service.pid)) return { name, found: "not running · Mini starts it" }
  const more = "Restart it with: opencode service restart"
  if (!(await Service.discover({ file }))) return { name, found: "doesn't answer", trouble: "warning", more }
  const version = service.version ?? "unknown version"
  if (installed && version !== installed)
    return { name, found: `${version} is running, and ${installed} is installed`, trouble: "warning", more }
  return { name, found: `running · ${version}` }
}

function alive(pid: number) {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** `cli.json`, and the theme it names. A broken file has no theme to look at. */
export async function checkSettings(paths: { config: string; state: string }, directory: string): Promise<Check[]> {
  const name = "Settings"
  const file = path.join(paths.config, "cli.json")
  try {
    const { info, ignored } = await openConfig(paths).get()
    const exists = await Bun.file(file).exists()
    const settings: Check = ignored.length
      ? {
          name,
          found: `Mini doesn't know the value of ${ignored.join(", ")}`,
          trouble: "warning",
          more: `It uses the default\n${short(file)}`,
        }
      : { name, found: exists ? short(file) : "defaults · no cli.json yet" }
    return [settings, await checkTheme(info.theme?.name ?? "opencode", configDirectories(paths.config, directory))]
  } catch (error) {
    return [problem(name, error)]
  }
}

/** Mini draws with the default theme when it can't use the one that is set, and says nothing. */
async function checkTheme(name: string, directories: string[]): Promise<Check> {
  try {
    const source = (await discoverThemes(directories))[name] ?? allThemes()[name]
    if (!source) throw new Error(`there is no theme called ${name}`)
    if (!isThemeSource(source)) throw new Error(`${name} isn't a theme`)
    parseTheme(source, name)
    return { name: "Theme", found: name }
  } catch (error) {
    const check = problem("Theme", error)
    return {
      ...check,
      trouble: "warning",
      more: [check.more, "Mini uses its default theme"].filter(Boolean).join("\n"),
    }
  }
}

function checkTerminal(): Check {
  const { TERM_PROGRAM, TERM_PROGRAM_VERSION, TERM, SSH_CONNECTION } = process.env
  const program = TERM_PROGRAM ? [TERM_PROGRAM, TERM_PROGRAM_VERSION].filter(Boolean).join(" ") : TERM
  const size = process.stdout.isTTY ? `${process.stdout.columns}×${process.stdout.rows}` : undefined
  return {
    name: "Terminal",
    found: [program || "unknown", size, SSH_CONNECTION && "over SSH"].filter(Boolean).join(" · "),
  }
}
