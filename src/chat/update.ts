// The state behind `/update`: what the notice and the update box show, and what their buttons do. The steps are
// OpenCode's: check, install, then ask to restart. One update covers Mini and OpenCode, with one restart at the end.
import { setTimeout } from "node:timers/promises"
import { createSignal } from "solid-js"
import { createProgress, updatingText, type Progress } from "../component/progress"
import { errorMessage } from "../base/error"
import type { Prompt, Release, Updater } from "./types"

export type UpdateState =
  | { type: "checking" | "current" }
  | { type: "available" | "installed"; releases: Release[] }
  | { type: "installing"; release: Release }
  | { type: "restarting"; progress: Progress }
  | { type: "failed"; message: string }

export type Update = ReturnType<typeof createUpdate>

/**
 * `version` asks the server for the version it runs. `relaunch` ends this Mini and starts the installed one in its
 * place, on the same chat, with the prompt that was being written.
 */
export function createUpdate(input: {
  updater?: Updater
  version: () => Promise<string>
  relaunch: (draft?: Prompt) => void
}) {
  const updater = input.updater
  const [state, setState] = createSignal<UpdateState>()
  const [notice, setNotice] = createSignal<Release[]>([])
  const fail = (error: unknown) => setState({ type: "failed", message: errorMessage(error) })
  const show = (releases: Release[]) =>
    setState(
      releases.length
        ? { type: releases.every((release) => release.installed) ? "installed" : "available", releases }
        : { type: "current" },
    )

  return {
    state,
    /** The updates to mention beside the prompt. */
    notice: () => (["installing", "restarting"].includes(state()?.type ?? "") ? [] : notice()),
    /** Whether OpenCode's updates are out of reach, because someone else runs the server. */
    remote: updater?.remote ?? true,
    /** Looks for updates to mention. A failed look changes nothing: the next one is at a reconnect or start. */
    async look() {
      const found = await input
        .version()
        .then((version) => updater?.notice(version))
        .catch(() => undefined)
      if (found && !state()) setNotice(found)
    },
    /** Continues with what is already known, or checks. */
    async open() {
      if (["checking", "installing", "installed", "restarting"].includes(state()?.type ?? "")) return
      if (notice().length || !updater) return void show(notice())
      setState({ type: "checking" })
      await input
        .version()
        .then((version) => updater.check(version))
        .then(show, fail)
    },
    /** Installs one after the other. When one fails, the others are still installed. */
    async install() {
      const current = state()
      if (!updater || current?.type !== "available") return
      const releases: Release[] = []
      const errors: string[] = []
      for (const release of current.releases) {
        if (release.installed) {
          releases.push(release)
          continue
        }
        setState({ type: "installing", release })
        try {
          const to = (await updater.install(release)) ?? release.to
          // What runs already is that version when another program restarted the server meanwhile.
          const from = release.program === "OpenCode" ? await input.version() : release.from
          if (to !== from) releases.push({ ...release, from, to, installed: true })
        } catch (error) {
          releases.push(release)
          errors.push(`${release.program}: ${errorMessage(error)}`)
        }
      }
      setNotice(releases)
      if (!errors.length) return void show(releases)
      const done = releases.filter((release) => release.installed)
      if (done.length)
        errors.push(`${done.map((release) => `${release.program} ${release.to}`).join(" and ")} is installed.`)
      setState({ type: "failed", message: errors.join("\n") })
    },
    /** Restarts what was updated: the server first, then Mini with `draft`. */
    async restart(draft?: Prompt) {
      const current = state()
      if (!updater || current?.type !== "installed") return
      const server = current.releases.find((release) => release.program === "OpenCode")
      if (server && updater.restart) {
        try {
          const progress = createProgress(updatingText(server.from, server.to))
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
          while (performance.now() < deadline && (await input.version().catch(() => undefined)) !== server.to)
            await setTimeout(100)
          await progress.finish()
        } catch (error) {
          return fail(error)
        }
        // Only what was restarted is done. Mini may still have an update to restart for.
        setNotice(current.releases.filter((release) => release !== server))
        setState(undefined)
      }
      if (!server || !updater.restart || current.releases.length > 1) input.relaunch(draft)
    },
    /** Stops mentioning these versions. */
    skip() {
      const current = notice()
      if (!current.length) return
      setNotice([])
      void updater?.skip(current).catch(() => {})
    },
  }
}
