import { expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { Footer } from "../../src/footer/footer"
import { resolveSettings } from "../../src/runtime/boot"
import { THEME_DARK } from "../../src/chat/theme"
import type { Updater } from "../../src/chat/types"
import { createUpdate } from "../../src/chat/update"
import { testConfig } from "../fixture/config"

async function setup(updater: Partial<Updater> | undefined, server = () => "2.6.5", width = 100) {
  const app = await createTestRenderer({
    width,
    height: 24,
  })
  const update = createUpdate({
    version: async () => server(),
    updater: updater && {
      check: async () => ({ type: "available", version: "2.6.6" }),
      notice: async () => ({ type: "available", version: "2.6.6" }),
      skip: async () => {},
      install: async () => "2.6.6",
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
    shows,
    frame: () => app.captureCharFrame(),
    enter: () => app.mockInput.pressEnter(),
    escape: () => app.mockInput.pressEscape(),
    async open() {
      await app.renderOnce()
      await app.mockInput.typeText("/update")
      await shows("check for")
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
  await app.shows("/update to install v2.6.6")
  await app.open()
  await app.shows("An update is available.")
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
  while (app.update.notice()?.type !== "installed") await Bun.sleep(1)
  await app.open()
  // The long sentence wraps, and the buttons still fit below it.
  await app.shows("Restart ")
  expect(app.frame()).toContain("Skip")
})

test("a failed install shows why, and the private server's restart closes Pair", async () => {
  let attempts = 0
  await using app = await setup({
    install: async () => {
      if (attempts++ === 0) throw new Error("Could not detect the installation method.")
      return "2.6.6"
    },
  })
  await app.open()
  await app.shows("An update is available.")
  app.enter()
  await app.shows("Could not detect the installation method.")
  app.enter()
  await app.shows("ctrl+p menu")
  await app.open()
  await app.shows("An update is available.")
  app.enter()
  await app.shows("Restart closes Pair")
  app.enter()
  expect(app.footer.isClosed).toBe(true)
})

test("a server that someone else runs can't be updated from here", async () => {
  await using app = await setup(undefined)
  await app.open()
  await app.shows("This server is updated where it runs.")
})
