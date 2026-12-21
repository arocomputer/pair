// The state behind `/update`: what the notice and the update box show, and what their buttons do. The steps are
// OpenCode's: check, install, then ask to restart.
import { setTimeout } from "node:timers/promises"
import { createSignal } from "solid-js"
import { createProgress, updatingText, type Progress } from "../component/progress"
import { errorMessage } from "../util/error"
import type { UpdateNotice, Updater } from "./types"

export type UpdateState =
  | UpdateNotice
  | { type: "checking" | "current" }
  | { type: "installing"; version: string }
  | { type: "restarting"; progress: Progress }
  | { type: "unavailable" | "failed"; message: string }

export type Update = ReturnType<typeof createUpdate>

/** `version` asks the server for the version it runs. Without an `updater`, the server belongs to someone else. */
export function createUpdate(input: { updater?: Updater; version: () => Promise<string> }) {
  const updater = input.updater
  const [state, setState] = createSignal<UpdateState>()
  const [notice, setNotice] = createSignal<UpdateNotice>()
  const fail = (error: unknown) => setState({ type: "failed", message: errorMessage(error) })

  return {
    state,
    /** The update to mention beside the prompt. */
    notice: () => (["installing", "restarting"].includes(state()?.type ?? "") ? undefined : notice()),
    /** Whether a restart happens under Pair. Otherwise Pair has to close. */
    restarts: !!updater?.restart,
    /** Looks for an update to mention. A failed look says nothing: the next start looks again. */
    async look() {
      const found = await input
        .version()
        .then((version) => updater?.notice(version))
        .catch(() => undefined)
      if (!state()) setNotice(found)
    },
    /** Continues with what is already known, or checks. */
    async open() {
      if (["checking", "installing", "installed", "restarting"].includes(state()?.type ?? "")) return
      const known = notice()
      if (known) return void setState(known)
      if (!updater) return void setState({ type: "unavailable", message: "This server is updated where it runs." })
      setState({ type: "checking" })
      await input
        .version()
        .then((version) => updater.check(version))
        .then((found) => setState(found ?? { type: "current" }), fail)
    },
    async install() {
      const current = state()
      if (!updater || current?.type !== "available") return
      setState({ type: "installing", version: current.version })
      try {
        const installed = (await updater.install()) ?? current.version
        if (installed === (await input.version())) {
          setNotice(undefined)
          return void setState({ type: "current" })
        }
        setNotice({ type: "installed", version: installed })
        setState({ type: "installed", version: installed })
      } catch (error) {
        fail(error)
      }
    },
    async restart() {
      const current = state()
      if (!updater?.restart || current?.type !== "installed") return
      try {
        const progress = createProgress(updatingText(await input.version(), current.version))
        setState({ type: "restarting", progress })
        try {
          await updater.restart(() => void progress.advance(1))
        } catch (error) {
          await progress.fail("OpenCode update could not start the new background service")
          throw error
        }
        void progress.advance(2)
        // The chat reconnects by itself. "Ready" should be true, but a slow reconnect must not hold the box open.
        const deadline = performance.now() + 10_000
        while (performance.now() < deadline && (await input.version().catch(() => undefined)) !== current.version)
          await setTimeout(100)
        await progress.finish()
        setNotice(undefined)
        setState(undefined)
      } catch (error) {
        fail(error)
      }
    },
    /** Stops mentioning this version. */
    skip() {
      const current = notice()
      if (!current) return
      setNotice(undefined)
      void updater?.skip(current.version).catch(() => {})
    },
  }
}
