#!/usr/bin/env bun
// The `pair` command: reads the flags, connects to OpenCode's server and runs the interface.
import { Global } from "@opencode/util/global"
import { parseArgs } from "node:util"
import { openConfig } from "./cli/config"
import { errorMessage } from "./base/error"
import { openSession, requireTerminal } from "./cli/open"
import { connect } from "./cli/server"
import { createUpdater } from "./cli/update"
import { VERSION } from "./cli/version"
import { resolve } from "./config/settings"

const HELP = `pair ${VERSION}: a small, fast terminal interface for OpenCode

Usage: pair [options]

  -c, --continue            continue the last session
  -s, --session ID          continue a session, or create it with this ID
      --fork                fork the session when continuing
  -m, --model MODEL         model to use, as provider/model
      --agent NAME          agent to use
  -p, --prompt TEXT         first prompt
      --fullscreen          draw the chat on a screen of Pair's own; --no-fullscreen prints it into the terminal
      --no-replay           do not restore history on resume
      --replay-limit N      restore only the newest N messages (default: 200)
      --server URL          connect to this server; its password is read from OPENCODE_PASSWORD
      --standalone          use a private server that ends with Pair
  -v, --version             print the version
  -h, --help                print this help
`

async function main() {
  const { values } = parseArgs({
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
  requireTerminal()
  const limit = values["replay-limit"]
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) throw new Error("--replay-limit must be a whole number above 0")

  const paths = { ...Global.Path, config: process.env.OPENCODE_CONFIG_DIR ?? Global.Path.config }
  const config = openConfig(paths)
  const settings = resolve(await config.get(), { terminalSuspend: process.platform !== "win32" })
  // Loads the interface while the server answers. `openSession` waits for it, and reports it if it fails.
  void import("./runtime/runtime").catch(() => {})
  const server = await connect({ url: values.server, standalone: values.standalone })
  try {
    await openSession({
      server,
      // A server someone else runs is theirs to update.
      updater: values.server ? undefined : createUpdater({ ...paths, restart: !values.standalone }),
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
}

// The terminal closed. OpenTUI handles this signal by cleaning up without exiting, which left Pair running unseen.
process.once("SIGHUP", () => process.exit(129))

await main().then(
  () => process.exit(),
  (error) => {
    process.stderr.write(`pair: ${errorMessage(error)}\n`)
    process.exit(1)
  },
)
