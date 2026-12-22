import { expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { Footer } from "../../src/footer/footer"
import { resolveSettings } from "../../src/runtime/boot"
import { THEME_DARK } from "../../src/chat/theme"
import type { Prompt, Release, Updater } from "../../src/chat/types"
import { createUpdate } from "../../src/chat/update"
import { testConfig } from "../fixture/config"

const opencode: Release = { program: "OpenCode", from: "2.6.5", to: "2.6.6", installed: false }
const mini: Release = { program: "Mini", from: "0.1.0", to: "0.2.0", installed: false }

async function setup(updater: Partial<Updater> | undefined, server = () => "2.6.5", width = 100) {
  const app = await createTestRenderer({
    width,
    height: 24,
  })
  const relaunched: Array<Prompt | undefined> = []
  const update = createUpdate({
    version: async () => server(),
    relaunch: (draft) => relaunched.push(draft),
    updater: updater && {
      remote: false,
      check: async () => [opencode],
      notice: async () => [opencode],
      skip: async () => {},
      install: async (release) => release.to,
      ...updater,
    },
  })
  const footer = new Footer(app.renderer, {
    fullscreen: true,
    directory: () => "/project",
    findFiles: async () => [],
    agents: [],
    references: [],
    agent: "build",
    modelLabel: "Model",
    model: undefined,
    variant: undefined,
    first: false,
    theme: THEME_DARK,
    miniConfig: testConfig(),
    miniSettings: { current: resolveSettings() },
    update,
    onPermissionReply: () => {},
    onFormReply: () => {},
    onFormCancel: () => {},
    onEditorOpen: async () => undefined,
    subscribeThemeSignal: () => () => {},
  })
  const shows = async (text: string) => {
    const deadline = performance.now() + 6_000
    while (performance.now() < deadline) {
      await app.renderOnce()
      if (app.captureCharFrame().includes(text)) return
      await Bun.sleep(5)
    }
    throw new Error(`"${text}" never showed:\n${app.captureCharFrame()}`)
  }
  return {
    footer,
    update,
    relaunched,
    shows,
    frame: () => app.captureCharFrame(),
    enter: () => app.mockInput.pressEnter(),
    escape: () => app.mockInput.pressEscape(),
    async open() {
      await app.renderOnce()
      await app.mockInput.typeText("/update")
      await shows("update Mini and OpenCode")
      app.mockInput.pressEnter()
    },
    async [Symbol.asyncDispose]() {
      footer.destroy()
      app.renderer.destroy()
      await app.renderer.closed.catch(() => {})
    },
  }
}

test("/update installs, then restarts the server and returns to the prompt", async () => {
  const installing = Promise.withResolvers<string>()
  let server = "2.6.5"
  await using app = await setup(
    {
      install: () => installing.promise,
      restart: async (onStart) => {
        onStart()
        server = "2.6.6"
      },
    },
    () => server,
  )
  await app.update.look()
  await app.shows("/update OpenCode 2.6.6")
  await app.open()
  await app.shows("OpenCode  2.6.5 → 2.6.6")
  app.enter()
  await app.shows("Installing OpenCode 2.6.6…")
  installing.resolve("2.6.6")
  await app.shows("Update successful!")
  app.enter()
  await app.shows("OpenCode is updating from 2.6.5 to 2.6.6")
  await app.shows("Starting the new background service")
  await app.shows("✓ Ready")
  await app.shows("ctrl+p menu")
  expect(app.frame()).not.toContain("/update")
})

test("closing the box keeps the install going and says when it needs a restart", async () => {
  const installing = Promise.withResolvers<string>()
  await using app = await setup({ install: () => installing.promise, restart: async () => {} }, undefined, 40)
  await app.open()
  await app.shows("Update available")
  app.enter()
  await app.shows("Installing")
  app.escape()
  await app.shows("ctrl+p menu")
  installing.resolve("2.6.6")
  while (!app.update.notice()[0]?.installed) await Bun.sleep(1)
  await app.open()
  // The long sentence wraps, and the buttons still fit below it.
  await app.shows("Restart ")
  expect(app.frame()).toContain("Skip")
})

test("both programs update in one go, with one restart that keeps the draft", async () => {
  const order: string[] = []
  let server = "2.6.5"
  await using app = await setup(
    {
      notice: async () => [mini, opencode],
      install: async (release) => {
        order.push(release.program)
        return release.to
      },
      restart: async () => {
        order.push("server")
        server = "2.6.6"
      },
    },
    () => server,
  )
  await app.update.look()
  await app.shows("/update Mini and OpenCode")
  await app.update.open()
  await app.update.install()
  expect(app.update.state()?.type).toBe("installed")
  const draft: Prompt = { text: "half a thought", parts: [] }
  await app.update.restart(draft)
  expect(order).toEqual(["Mini", "OpenCode", "server"])
  expect(app.relaunched).toEqual([draft])
})

test("when one install fails the other stays installed and waits for a restart", async () => {
  await using app = await setup({
    notice: async () => [mini, opencode],
    install: async (release) => {
      if (release.program === "OpenCode") throw new Error("Could not detect the installation method.")
      return release.to
    },
  })
  await app.update.look()
  await app.open()
  await app.shows("OpenCode  2.6.5 → 2.6.6")
  app.enter()
  await app.shows("OpenCode: Could not detect the installation method.")
  await app.shows("Mini 0.2.0 is installed.")
  app.enter()
  await app.shows("/update OpenCode 2.6.6")
  expect(app.update.notice().map((release) => release.installed)).toEqual([true, false])
})

test("a private server ends with Mini, so its update restarts Mini", async () => {
  await using app = await setup({})
  await app.open()
  await app.shows("OpenCode  2.6.5 → 2.6.6")
  app.enter()
  await app.shows("Restart to use it.")
  app.enter()
  expect(app.relaunched).toHaveLength(1)
})

test("Restart waits until the reply is finished", async () => {
  await using app = await setup({ check: async () => [{ ...mini, installed: true }] })
  await app.open()
  app.footer.event({ type: "stream.patch", patch: { phase: "running" } })
  await app.shows("You can restart when this reply is finished.")
  expect(app.frame()).not.toContain("Restart ")
  app.footer.event({ type: "stream.patch", patch: { phase: "idle" } })
  await app.shows("Restart to use it.")
})

test("the notice is at the right end of the status line", async () => {
  await using app = await setup({})
  await app.update.look()
  await app.shows("/update OpenCode 2.6.6")
  const row = app
    .frame()
    .split("\n")
    .find((line) => line.includes("/update"))!
  expect(row).toHaveLength(100)
  expect(row).toEndWith("/update OpenCode 2.6.6")
})

test("a server that someone else runs can't be updated from here", async () => {
  await using app = await setup({ remote: true, check: async () => [] })
  await app.open()
  await app.shows("This server is updated where it runs.")
})
