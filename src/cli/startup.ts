// Makes sure there is an OpenCode that Mini can use, and offers to install it when there is none.
import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import path from "node:path"

export const INSTALL = "curl -fsSL https://opencode.ai/v2/install | bash"

// The installer puts it here, and this shell may not have the folder on its PATH yet.
const FOLDER = path.join(homedir(), ".opencode", "bin")

export const findOpenCode = () => Bun.which("opencode") ?? Bun.which("opencode", { PATH: FOLDER })

/** The version of the `opencode` on PATH, or undefined when it doesn't say one. */
export function installedVersion(program = "opencode") {
  return readVersion(spawnSync(program, ["--version"], { encoding: "utf8" }).stdout ?? "")
}

export const readVersion = (output: string) => output.match(/\d+\.\d+\.\d+\S*/)?.[0]

/** Mini speaks the API that OpenCode 2 introduced. An older `opencode` would start a server Mini can't use. */
export function requireVersion(version = installedVersion()) {
  if (version && Number(version.split(".")[0]) < 2)
    throw new Error(`Mini needs OpenCode 2 or newer, and you have ${version}\nInstall the new one with: ${INSTALL}`)
}

/** Makes sure `opencode` can be run, offering OpenCode's own installer when it can't. */
export async function requireOpenCode() {
  if (Bun.which("opencode")) return
  if (!findOpenCode() && !(await install())) throw new Error(`Mini needs OpenCode\nInstall it with: ${INSTALL}`)
  process.env.PATH = [FOLDER, process.env.PATH].filter(Boolean).join(path.delimiter)
  if (!findOpenCode()) throw new Error(`OpenCode wasn't installed\nTry: ${INSTALL}`)
}

// The same kind of question OpenCode's own commands ask.
async function install() {
  if (!process.stdin.isTTY) return false
  const { confirm, intro, log, outro } = await import("@clack/prompts")
  intro("Install OpenCode")
  log.info("Mini needs OpenCode for your models, logins and tools.")
  log.info("The download is about 130 MB, from opencode.ai.")
  if ((await confirm({ message: "Install OpenCode now?" })) !== true) {
    outro("Cancelled")
    return false
  }
  outro("Starting OpenCode's installer")
  return spawnSync("bash", ["-c", `set -o pipefail; ${INSTALL}`], { stdio: "inherit" }).status === 0
}
