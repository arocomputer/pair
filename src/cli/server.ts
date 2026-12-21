// Find or start the OpenCode server that Pair talks to.
import { Service, type Endpoint } from "@opencode/client/service"
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createInterface } from "node:readline"
import { requireOpenCode, requireVersion } from "./startup"

export type Connection = {
  endpoint: Endpoint
  /** Finds the server again, or starts it, after the connection dropped. */
  reconnect?: (signal: AbortSignal) => Promise<Endpoint>
  close(): void
}

/**
 * Connects to OpenCode's server: the one at `url`, a private one that ends with Pair, or by default the background
 * service that the user's `opencode` shares. Pair never replaces a running service, whatever its version.
 */
export async function connect(input: { url?: string; standalone: boolean }): Promise<Connection> {
  if (input.url && input.standalone) throw new Error("--server and --standalone cannot be combined")
  if (input.url) {
    const password = process.env.OPENCODE_PASSWORD ?? process.env.OPENCODE_SERVER_PASSWORD
    return {
      endpoint: { url: input.url, auth: password ? { type: "basic", username: "opencode", password } : undefined },
      close() {},
    }
  }
  await requireOpenCode()
  try {
    if (input.standalone) return await standalone()
    const onStart = () => void process.stderr.write("Starting background server...\n")
    return { endpoint: await Service.ensure({ onStart }), reconnect: () => Service.ensure(), close() {} }
  } catch (error) {
    // Asking for the version takes as long as half a start, so only a failed start asks.
    requireVersion()
    throw error
  }
}

async function standalone(): Promise<Connection> {
  let server = startPrivate()
  return {
    endpoint: (await server).endpoint,
    reconnect: async () => {
      const last = server
      const current = await last.catch(() => undefined)
      if (current?.running()) return current.endpoint
      if (server === last) server = startPrivate()
      return (await server).endpoint
    },
    close: () =>
      void server.then(
        (current) => current.close(),
        () => {},
      ),
  }
}

async function startPrivate() {
  const password = randomBytes(32).toString("base64url")
  // The server ends when this pipe closes, so it cannot outlive Pair even if Pair is killed.
  const child = spawn("opencode", ["serve", "--stdio", "--port", "0"], {
    env: { ...process.env, OPENCODE_PASSWORD: password },
    stdio: ["pipe", "pipe", "ignore"],
  })
  const url = await new Promise<string>((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", () => reject(new Error("OpenCode's server stopped before it was ready")))
    // Reading on after the first line keeps the server from blocking on a full pipe.
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        resolve(JSON.parse(line).url)
      } catch {
        reject(new Error(`Unexpected output from OpenCode's server: ${line}`))
      }
    })
  })
  return {
    endpoint: { url, auth: { type: "basic", username: "opencode", password } } satisfies Endpoint,
    running: () => child.exitCode === null && child.signalCode === null,
    close: () => child.stdin.end(),
  }
}
