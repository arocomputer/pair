// Restart Mini in place after an update: the installed `mini` replaces this process, in the same terminal and chat.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Prompt, Restart } from "../chat/types"
import { program } from "./release"
import { VERSION } from "./version"

// Names the file with what the flags can't carry. The next version reads it, so keep reading what older ones wrote.
const VARIABLE = "MINI_RESTART"

type Handoff = { from: string; draft?: Prompt }

/** The flags that open the same chat. `flags` are the ones about this run, such as `--server`. */
export function restartArgs(restart: Restart, flags: string[]) {
  const model = restart.model && `${restart.model.providerID}/${restart.model.modelID}`
  return [
    ...(restart.sessionID ? ["--session", restart.sessionID] : []),
    ...(model ? ["--model", restart.variant ? `${model}#${restart.variant}` : model] : []),
    ...(restart.agent ? ["--agent", restart.agent] : []),
    ...flags,
  ]
}

/** Doesn't return, unless the new Mini can't start. */
export function restartProgram(restart: Restart, flags: string[], state: string) {
  const file = path.join(state, "mini", `restart-${process.pid}.json`)
  // A checkout runs in Bun, which needs the script's name too.
  const script = Bun.main.startsWith("/$bunfs/") ? [] : [...process.execArgv, Bun.main]
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    // The draft can hold anything the user was writing, so only they can read it.
    writeFileSync(file, JSON.stringify({ from: VERSION, draft: restart.draft } satisfies Handoff), { mode: 0o600 })
    if (!process.execve) throw new Error("this system can't replace a running program")
    process.execve(program, [program, ...script, ...restartArgs(restart, flags)], { ...process.env, [VARIABLE]: file })
  } catch (error) {
    rmSync(file, { force: true })
    const command = restart.sessionID ? `mini -s ${restart.sessionID}` : "mini"
    throw new Error(`could not restart. Continue with: ${command}`, { cause: error })
  }
}

/** What the Mini before this one left, once. Nothing on an ordinary start. */
export function takeHandoff(): Handoff | undefined {
  const file = process.env[VARIABLE]
  if (!file) return
  // The commands the session runs must not see it, or a `mini` among them would take this for its own restart.
  delete process.env[VARIABLE]
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    // The chat opens all the same.
    return { from: VERSION }
  } finally {
    rmSync(file, { force: true })
  }
}
