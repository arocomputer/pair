#!/usr/bin/env bun
// The `mini` command: reads the flags, connects to OpenCode's server and runs the interface.
import { Global } from "@opencode/util/global"
import { parseArgs } from "node:util"
import { openConfig } from "./cli/config"
import { fail } from "./cli/fail"
import { openSession, requireTerminal } from "./cli/open"
import { connect } from "./cli/server"
import { createUpdater } from "./cli/update"
import { restartProgram, takeHandoff } from "./cli/restart"
import { VERSION } from "./cli/version"
import { resolve } from "./config/settings"

const HELP = `mini ${VERSION}: a small, fast terminal interface for OpenCode

Usage: mini [options]
       mini doctor        look for problems, and change nothing

  -c, --continue            continue the last session
  -s, --session ID          continue a session, or create it with this ID
      --fork                fork the session when continuing
  -m, --model MODEL         model to use, as provider/model
      --agent NAME          agent to use
  -p, --prompt TEXT         first prompt
      --fullscreen          draw the chat on a screen of Mini's own; --no-fullscreen prints it into the terminal
      --no-replay           do not restore history on resume
      --replay-limit N      restore only the newest N messages (default: 200)
      --server URL          connect to this server; its password is read from OPENCODE_PASSWORD
      --standalone          use a private server that ends with Mini
  -v, --version             print the version
  -h, --help                print this help
`

async function main() {
  const doctor = process.argv[2] === "doctor"
  const { values } = parseArgs({
    args: process.argv.slice(doctor ? 3 : 2),
    allowNegative: true,
    options: {
      continue: { type: "boolean", short: "c", default: false },
      session: { type: "string", short: "s" },
      fork: { type: "boolean", default: false },
      model: { type: "string", short: "m" },
      agent: { type: "string" },
      prompt: { type: "string", short: "p" },
      replay: { type: "boolean" },
      fullscreen: { type: "boolean" },
      "replay-limit": { type: "string" },
      server: { type: "string" },
      standalone: { type: "boolean", default: false },
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (values.help) return void process.stdout.write(HELP)
  if (values.version) return void process.stdout.write(`${VERSION}\n`)
  const paths = { ...Global.Path, config: process.env.OPENCODE_CONFIG_DIR ?? Global.Path.config }
  if (doctor) {
    if (process.argv.length > 3) throw new Error("mini doctor takes no options")
    if (!(await (await import("./cli/doctor")).doctor(paths))) process.exitCode = 1
    return
  }
  const handoff = takeHandoff()
  requireTerminal()
  const limit = values["replay-limit"]
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) throw new Error("--replay-limit must be a whole number above 0")

  const config = openConfig(paths)
  const { info, ignored } = await config.get()
  const settings = resolve(info, { terminalSuspend: process.platform !== "win32" })
  // Loads the interface while the server answers. `openSession` waits for it, and reports it if it fails.
  void import("./runtime/runtime").catch(() => {})
  const server = await connect({ url: values.server, standalone: values.standalone })
  let restart: Awaited<ReturnType<typeof openSession>>
  try {
    restart = await openSession({
      server,
      updater: createUpdater({ ...paths, server: values.server ? "remote" : values.standalone ? "private" : "shared" }),
      restored: handoff && {
        draft: handoff.draft,
        notice: handoff.from === VERSION ? undefined : `updated to Mini ${VERSION}`,
      },
      warning:
        ignored.length > 0 ? `Ignored in cli.json, as Mini doesn't know the value: ${ignored.join(", ")}` : undefined,
      continue: values.continue,
      session: values.session,
      fork: values.fork,
      model: values.model,
      agent: values.agent,
      prompt: values.prompt,
      replay: values.replay ?? settings.mini?.replay ?? true,
      replayLimit: limit === undefined ? settings.mini?.replay_limit : Number(limit),
      // The flag is for this run. The setting is not changed.
      miniConfig:
        values.fullscreen === undefined
          ? settings
          : { ...settings, mini: { ...settings.mini, fullscreen: values.fullscreen } },
      config,
      paths,
    })
  } finally {
    server.close()
  }
  if (!restart) return
  // What asked for a chat, such as `--continue` and `--prompt`, is done. What is about this run stays.
  const flags = [
    ...(values.server ? ["--server", values.server] : []),
    ...(values.standalone ? ["--standalone"] : []),
    ...(values.fullscreen === undefined ? [] : [values.fullscreen ? "--fullscreen" : "--no-fullscreen"]),
    ...(values.replay === undefined ? [] : [values.replay ? "--replay" : "--no-replay"]),
    ...(limit === undefined ? [] : ["--replay-limit", limit]),
  ]
  restartProgram(restart, flags, paths.state)
}

// The terminal closed. OpenTUI handles this signal by cleaning up without exiting, which left Mini running unseen.
process.once("SIGHUP", () => process.exit(129))

await main().then(() => process.exit(), fail)
