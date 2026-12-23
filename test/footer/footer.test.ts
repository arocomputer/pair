import { expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { RGBA } from "@opentui/core"
import path from "node:path"
import { Writable } from "node:stream"
import { coalesceProgressCommit, resolveAgent, Footer } from "../../src/footer/footer"
import { resolveSettings } from "../../src/runtime/boot"
import { THEME_DARK, THEME_LIGHT, THEME_MONO, type MiniTheme } from "../../src/chat/theme"
import type { SettingChange, Settings, Agent, MiniConfig, StreamCommit } from "../../src/chat/types"
import { testConfig } from "../fixture/config"
import { tmpdir } from "../fixture/folder"
import { defaultTheme } from "../../src/theme/themes"
import { toolPart } from "../fixture/tool"

function progress(input: Partial<StreamCommit> = {}): StreamCommit {
  return {
    kind: "tool",
    source: "tool",
    phase: "progress",
    text: "one",
    messageID: "msg_1",
    partID: "part_1",
    tool: "shell",
    toolState: "running",
    ...input,
  }
}

test("coalesces progress only within the same message and tool state", () => {
  expect(coalesceProgressCommit(progress(), progress({ messageID: "msg_2" }))).toBeUndefined()
  expect(coalesceProgressCommit(progress(), progress({ toolState: "completed" }))).toBeUndefined()
  expect(coalesceProgressCommit(progress(), progress({ text: "two", directory: "/latest" }))).toEqual(
    progress({ text: "onetwo", directory: "/latest" }),
  )
})

test.each(["show", "hide"] as const)("tools setting %s controls tool and skill transcript", async (tools) => {
  const app = await setup({ tools })
  try {
    app.footer.append({ kind: "user", text: "do the thing", phase: "start", source: "system" })
    app.footer.append({
      kind: "tool",
      text: "",
      phase: "final",
      source: "tool",
      tool: "read",
      messageID: "msg_1",
      partID: "prt_1",
      toolState: "completed",
      part: toolPart("read", { status: "completed", input: { path: "a.ts" }, content: [{ type: "text", text: "" }] }),
    })
    app.footer.append({
      kind: "tool",
      text: "gone",
      phase: "final",
      source: "tool",
      tool: "read",
      messageID: "msg_1",
      partID: "prt_2",
      toolState: "error",
      part: toolPart(
        "read",
        { status: "error", input: { path: "b.ts" }, error: { type: "unknown", message: "gone" } },
        "read-2",
      ),
    })
    app.footer.append({
      kind: "system",
      text: `Skill "demo"`,
      phase: "start",
      source: "system",
      messageID: "msg_skill",
      partID: "skill:demo",
    })
    app.footer.append({
      kind: "assistant",
      text: "all done",
      phase: "progress",
      source: "assistant",
      messageID: "msg_2",
      partID: "prt_text",
    })
    app.footer.append({
      kind: "tool",
      text: "shot.png",
      image: "data:image/png;base64,",
      phase: "final",
      source: "tool",
      messageID: "msg_1",
      partID: "prt_1:image:0",
    })
    const text = await screen(app)
    expect(text).toContain("do the thing")
    expect(text).toContain("all done")
    // A failure shows even when tools are hidden.
    expect(text).toContain("Read b.ts - gone")
    if (tools === "hide") {
      expect(text).not.toContain("a.ts")
      expect(text).not.toContain("Skill")
      expect(text).not.toContain("shot.png")
      return
    }
    expect(text).toContain("Read a.ts")
    expect(text).toContain("Skill")
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("falls back only when no agent is selected", () => {
  const agents: Agent[] = [
    { id: "task", name: "Task", mode: "subagent", hidden: false },
    { id: "secret", name: "Secret", mode: "primary", hidden: true },
    { id: "build", name: "Build", mode: "primary", hidden: false },
    { id: "plan", name: "Plan", mode: "primary", hidden: false },
  ]

  expect(resolveAgent(agents, undefined)?.id).toBe("build")
  expect(resolveAgent(agents, "plan")?.id).toBe("plan")
  expect(resolveAgent(agents, "missing")).toBeUndefined()
})

async function setup(
  input: {
    mono?: boolean
    tools?: Settings["tools"]
    theme?: MiniConfig["theme"]
    startup?: { version: string; detail: string }
    // Keeps what is written to the terminal, for what the screen does not show.
    capture?: boolean
    update?: (change: SettingChange) => Promise<Settings>
    markdown?: "source" | "rendered"
    copy?: Pick<ConstructorParameters<typeof Footer>[1], "onCopy" | "clipboard">
    // Prints the chat into the terminal and keeps only the footer on screen.
    printed?: boolean
    submitScroll?: "bottom" | "keep"
  } = {},
) {
  const mono = input.mono ?? true
  const output: string[] = []
  const app = await createTestRenderer({
    width: 112,
    height: 24,
    exitOnCtrlC: false,
    ...(input.printed
      ? { screenMode: "split-footer" as const, externalOutputMode: "capture-stdout" as const, footerHeight: 6 }
      : {}),
    bufferedOutput: input.capture ? "stdout" : "memory",
    stdout: input.capture
      ? (new Writable({
          write(chunk, _encoding, callback) {
            output.push(chunk.toString())
            callback()
          },
        }) as NodeJS.WriteStream)
      : undefined,
  })
  if (input.capture) await app.renderer.setupTerminal()
  const footer = new Footer(app.renderer, {
    session: () => ({ id: "ses_mini" }),
    fullscreen: !input.printed,
    ...input.copy,
    directory: () => "/project",
    findFiles: async () => [],
    agents: [{ id: "build", name: "Build", mode: "primary", hidden: false }],
    references: [],
    agent: "build",
    modelLabel: "GPT-5",
    model: undefined,
    variant: undefined,
    first: true,
    startup: input.startup,
    theme: mono ? THEME_MONO : THEME_DARK,
    miniConfig: testConfig({
      theme: input.theme,
      session: { markdown: input.markdown, submit_scroll: input.submitScroll },
    }),
    miniSettings: {
      current: { ...resolveSettings(), mono, ...(input.tools ? { tools: input.tools } : {}) },
      update: input.update,
    },
    onPermissionReply: () => {},
    onFormReply: () => {},
    onFormCancel: () => {},
    onEditorOpen: async () => undefined,
    subscribeThemeSignal: () => () => {},
  })
  return { ...app, footer, output }
}

// The screen once the transcript has measured what it shows and laid it out.
async function screen(app: Awaited<ReturnType<typeof setup>>) {
  await app.footer.idle()
  for (let pass = 0; pass < 3; pass += 1) await app.renderOnce()
  return app.captureCharFrame()
}

test("Mini reports pending work and blockers until the footer is destroyed", async () => {
  const app = await setup({ capture: true })
  try {
    await app.renderOnce()
    app.footer.event({ type: "turn.send" })
    app.footer.event({ type: "stream.patch", patch: { phase: "idle" } })
    app.footer.event({ type: "stream.patch", patch: { phase: "running", status: "assistant responding" } })
    app.resize(60, 20)
    app.footer.clear()
    await app.renderOnce()
    app.footer.event({
      type: "stream.view",
      view: {
        type: "form",
        request: {
          id: "frm_mini",
          sessionID: "ses_mini",
          title: "Deployment",
          fields: [{ key: "service", type: "string", title: "Service", required: true }],
        },
      },
    })
    app.footer.event({
      type: "stream.view",
      view: {
        type: "permission",
        request: { id: "per_mini", sessionID: "ses_child", action: "read", resources: ["src/index.ts"] },
      },
    })
    app.footer.event({ type: "stream.view", view: { type: "prompt" } })
    app.footer.event({
      type: "queued.prompts",
      prompts: [{ messageID: "msg_next", delivery: "queue", prompt: { text: "Next", parts: [] } }],
    })
    app.footer.event({ type: "turn.idle" })
    app.footer.event({
      type: "stream.subagent",
      state: {
        tabs: [{ sessionID: "ses_child", label: "Child", description: "", status: "running" }],
        details: {},
        permissions: [],
        forms: [],
      },
    })
    app.footer.event({ type: "queued.prompts", prompts: [] })
    app.footer.event({ type: "stream.subagent", state: { tabs: [], details: {}, permissions: [], forms: [] } })
    app.footer.close()
    app.footer.destroy()
    await app.renderOnce()
    const reports = Array.from(app.output.join("").matchAll(/\x1b\]7501;([^\x1b\x07]*)/g), (match) => match[1])
    expect(reports).toEqual([
      "?",
      "state=idle:app=opencode",
      "state=working:app=opencode",
      "state=working:id=ses_mini:app=opencode",
      expect.stringContaining("state=blocked:kind=question:app=opencode"),
      expect.stringContaining("state=blocked:id=ses_mini:kind=question:app=opencode"),
      expect.stringContaining("state=blocked:kind=permission:app=opencode"),
      expect.stringContaining("state=blocked:id=ses_mini:kind=permission:app=opencode"),
      "state=working:app=opencode",
      "state=working:id=ses_mini:app=opencode",
      "state=clear:id=ses_mini",
      "state=idle:app=opencode",
      "state=clear",
    ])
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

// Rendered reasoning draws a table as columns; source reasoning keeps its pipes.
test.each([
  ["rendered", false],
  ["source", true],
] as const)("reasoning in the transcript follows session.markdown %s", async (markdown, pipes) => {
  const app = await setup({ mono: false, markdown })
  try {
    const text = "| step | risk |\n| --- | --- |\n| check | low |\n\nDone."
    app.footer.append({ kind: "reasoning", text, phase: "progress", source: "reasoning" })
    app.footer.append({ kind: "reasoning", text: "", phase: "final", source: "reasoning" })
    const row = (await screen(app)).split("\n").find((row) => row.includes("check"))
    expect(row).toBeDefined()
    expect(row!.includes("|")).toBe(pipes)
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test.each(["output", "close", "panel"] as const)(
  "startup stays editable and settles exactly once before %s",
  async (finish) => {
    const app = await setup({ mono: false, startup: { version: "test", detail: "/project" } })
    try {
      await app.renderOnce()
      expect(app.renderer.root.findDescendantById("mini-startup")).toBeDefined()
      const editor = app.renderer.currentFocusedEditor
      await app.mockInput.typeText("draft")
      expect(editor?.plainText).toBe("draft")
      const banner = "oc mini vtest \u00b7 /project"
      const banners = (text: string) => text.split("\n").filter((row) => row.includes(banner)).length
      // The animated line above the prompt is the only one.
      expect(banners(await screen(app))).toBe(1)

      if (finish === "output")
        app.footer.append({ kind: "system", text: "first output", phase: "start", source: "system" })
      if (finish === "close") app.footer.close()
      if (finish === "panel") app.mockInput.pressKey("p", { ctrl: true })
      const text = await screen(app)
      expect(app.renderer.root.findDescendantById("mini-startup")).toBeUndefined()
      expect(banners(text)).toBe(1)
      if (finish === "output") expect(text.indexOf("first output")).toBeGreaterThan(text.indexOf(banner))
      if (finish !== "panel") expect(app.renderer.currentFocusedEditor).toBe(editor)
      app.footer.finishStartup()
      expect(banners(await screen(app))).toBe(1)
    } finally {
      app.footer.destroy()
      app.renderer.destroy()
    }
  },
)

test("footer usage survives unrelated patches and clears when explicitly undefined", async () => {
  const app = await setup()
  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("7.5K")
    app.footer.event({ type: "stream.patch", patch: { first: false, usage: { tokens: 7_508, percent: 5 } } })
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("7.5K")
    app.footer.event({ type: "stream.patch", patch: { model: "GPT-5.1" } })
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("7.5K")
    app.footer.event({ type: "stream.patch", patch: { usage: undefined } })
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("7.5K")
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test.each([false, true])("command menu uses its full height on first open (mono=%s)", async (mono) => {
  const app = await setup({ mono })
  try {
    await app.renderOnce()
    app.mockInput.pressKey("p", { ctrl: true })
    await app.renderOnce()
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("Open editor")
    expect(frame).toContain("Show status")
    expect(frame).toContain("Compact session")
    expect(frame).toContain("New session")
    expect(frame).toContain("Switch model")
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test.each([false, true])("production footer preserves wrapped input and status on resize (mono=%s)", async (mono) => {
  const app = await setup({ mono })
  try {
    await app.renderOnce()
    const draft =
      "Explain how this project is organized, then outline a small change and the checks needed to verify it. Do not modify files."
    await app.mockInput.typeText(draft)
    for (const width of [56, 112, 40]) {
      app.resize(width, 24)
      await app.renderOnce()
      await app.renderOnce()
      expect(app.renderer.currentFocusedEditor!.plainText).toBe(draft)
      const frame = app.captureCharFrame()
      expect(frame.split("\n").filter((line) => line.startsWith(mono ? "| " : "┃ "))).toHaveLength(
        app.renderer.currentFocusedEditor!.virtualLineCount,
      )
      expect(app.renderer.currentFocusedEditor!.virtualLineCount).toBeGreaterThan(1)
      expect(frame).toContain("Build")
      expect(frame).toContain("GPT-5")
    }
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("explicit theme refresh reloads custom colors without a palette event", async () => {
  await using tmp = await tmpdir()
  const previous = process.env.OPENCODE_CONFIG_DIR
  process.env.OPENCODE_CONFIG_DIR = tmp.path
  const app = await setup({ mono: false, theme: { name: "mini-refresh", mode: "dark" } })
  app.renderer.getPalette = async () => {
    throw new Error("no OSC response")
  }
  try {
    await app.renderOnce()
    await app.mockInput.typeText("draft")
    for (const color of ["#123456", "#abcdef"]) {
      await Bun.write(
        path.join(tmp.path, "themes", "mini-refresh.json"),
        JSON.stringify({
          base: { ...defaultTheme().base, text: { ...defaultTheme().base.text, base: color } },
          dark: { hue: defaultTheme().dark.hue },
        }),
      )
      await app.footer.refreshTheme()
      await app.renderOnce()
      expect(
        app
          .captureSpans()
          .lines.flatMap((line) => line.spans)
          .find((span) => span.text.includes("draft"))
          ?.fg.toInts(),
      ).toEqual(RGBA.fromHex(color).toInts())
    }
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
    if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = previous
  }
})

test("system fallback follows physical mode changes when palette queries remain unavailable", async () => {
  const app = await setup({ mono: false, theme: { name: "system" } })
  app.renderer.getPalette = async () => {
    throw new Error("no OSC palette response")
  }
  try {
    await app.renderOnce()
    await app.mockInput.typeText("draft")
    expect(app.footer.currentTheme()).toBe(THEME_DARK)
    await app.mockInput.pressKeys(["\x1b]10;rgb:0000/0000/0000\x07", "\x1b]11;rgb:ffff/ffff/ffff\x07"])
    expect(app.renderer.themeMode).toBe("light")
    const text = (theme: MiniTheme) => (theme.footer.text as RGBA).toInts().join()
    await app.waitFor(() => text(app.footer.currentTheme()) === text(THEME_LIGHT))
    await app.flush()
    expect(
      app
        .captureSpans()
        .lines.flatMap((line) => line.spans)
        .find((span) => span.text.includes("draft"))
        ?.fg.toInts(),
    ).toEqual((THEME_LIGHT.footer.text as RGBA).toInts())
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("/copy puts the text on the clipboard and says so", async () => {
  const written: string[] = []
  let text: string | undefined
  const app = await setup({
    copy: {
      onCopy: async () => text,
      clipboard: {
        read: async () => undefined,
        write: async (value) => void written.push(value),
        dispose: async () => {},
      },
    },
  })
  const copy = async (notice: string) => {
    await app.mockInput.typeText("/copy")
    await app.renderOnce()
    app.mockInput.pressEnter()
    await app.waitForFrame((frame) => frame.includes(notice) && !frame.includes("/copy"))
  }
  try {
    await app.renderOnce()
    await copy("no reply to copy yet")
    text = "the reply"
    await copy("reply copied")
    expect(written).toEqual(["the reply"])
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("dragging over the transcript copies what it selects", async () => {
  const written: string[] = []
  const app = await setup({
    mono: false,
    copy: {
      clipboard: {
        read: async () => undefined,
        write: async (value) => void written.push(value),
        dispose: async () => {},
      },
    },
  })
  try {
    app.footer.append({ kind: "system", text: "copy this line", phase: "start", source: "system" })
    const rows = (await screen(app)).split("\n")
    const row = rows.findIndex((line) => line.includes("copy this line"))
    const column = rows[row]!.indexOf("copy")
    await app.mockMouse.drag(column, row, column + "copy this".length - 1, row)
    await app.waitForFrame((frame) => frame.includes("copied"))
    expect(written).toEqual(["copy this"])
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("find jumps to the newest entry that holds the text, and enter steps to older ones", async () => {
  const app = await setup({ mono: false })
  try {
    for (let index = 0; index < 40; index += 1)
      app.footer.append({
        kind: "system",
        text: `line ${index}${index % 10 === 3 ? " needle" : ""}`,
        phase: "start",
        source: "system",
      })
    await screen(app)
    app.mockInput.pressKey("x", { ctrl: true })
    app.mockInput.pressKey("f")
    await app.renderOnce()
    await Bun.sleep(0)
    await app.mockInput.typeText("needle")
    expect(await screen(app)).toContain("line 33 needle")
    expect(app.captureCharFrame()).toContain("1/4")
    app.mockInput.pressEnter()
    app.mockInput.pressEnter()
    const older = await screen(app)
    expect(older).toContain("line 13 needle")
    expect(older).not.toContain("line 39")
    expect(older).toContain("3/4")
    // Esc gives the keys back to the prompt.
    app.mockInput.pressEscape()
    // A lone esc is told apart from the start of a key sequence only after a pause.
    await Bun.sleep(100)
    await app.waitForFrame((frame) => !frame.includes("Find"))
    await app.mockInput.typeText("zq")
    expect(await screen(app)).toContain("zq")
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("the prompt stays where it is as the starting banner is printed", async () => {
  const app = await setup({ mono: false, printed: true, startup: { version: "test", detail: "/project" } })
  // The terminal row the footer ends on. OpenTUI has no public name for where the footer starts.
  // oxlint-disable-next-line no-restricted-globals
  const bottom = () => (Reflect.get(app.renderer, "renderOffset") as number) + app.renderer.footerHeight
  try {
    await screen(app)
    const before = bottom()
    expect(before).toBeGreaterThan(0)
    app.footer.finishStartup()
    await screen(app)
    expect(app.renderer.root.findDescendantById("mini-startup")).toBeUndefined()
    expect(bottom()).toBe(before)
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("a sent prompt of several rows keeps the footer's height until it prints as a message", async () => {
  const app = await setup({ printed: true })
  try {
    // As the queue does when it takes a prompt.
    app.footer.onPrompt(() => app.footer.event({ type: "stream.patch", patch: { phase: "running" } }))
    await app.renderOnce()
    const empty = app.renderer.footerHeight
    await app.mockInput.typeText("one")
    app.mockInput.pressKey("j", { ctrl: true })
    await app.mockInput.typeText("two")
    app.mockInput.pressKey("j", { ctrl: true })
    await app.mockInput.typeText("three")
    await app.renderOnce()
    expect(app.renderer.footerHeight).toBe(empty + 2)

    app.mockInput.pressEnter()
    await app.waitForFrame((frame) => !frame.includes("three"))
    expect(app.renderer.footerHeight).toBe(empty + 2)

    app.footer.append({ kind: "user", text: "one\ntwo\nthree", phase: "start", source: "system" })
    await app.footer.idle()
    expect(app.renderer.footerHeight).toBe(empty)
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("full screen: the prompt sits below the chat, moves down with it, and stops at the bottom", async () => {
  const app = await setup({ mono: false })
  const say = (text: string) => app.footer.append({ kind: "system", text, phase: "start", source: "system" })
  const prompt = async () => {
    const rows = (await screen(app)).split("\n")
    return { y: app.renderer.currentFocusedEditor!.y, rows }
  }
  try {
    const empty = await prompt()
    say("first")
    const one = await prompt()
    expect(one.rows[0]).toContain("first")
    expect(one.y).toBe(empty.y + 1)
    for (let index = 0; index < 30; index += 1) say(`message ${index}`)
    const full = await prompt()
    expect(full.y).toBeGreaterThan(24 - 6)
    expect(full.rows.findIndex((row) => row.includes("message 29"))).toBe(full.y - (empty.y + 1))
    say("last")
    expect((await prompt()).y).toBe(full.y)
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("full screen: the prompt moves up only when the turn is over", async () => {
  const app = await setup({ mono: false })
  const y = async () => {
    await screen(app)
    return app.renderer.currentFocusedEditor!.y
  }
  try {
    app.footer.append({ kind: "user", text: "go", phase: "start", source: "system", messageID: "msg_1" })
    app.footer.event({ type: "stream.patch", patch: { phase: "running" } })
    const before = await y()
    const step = (id: string) => ({ id, verb: "Editing", text: `${id}.ts` })
    app.footer.event({ type: "stream.tools", steps: [step("a"), step("b"), step("c")] })
    const running = await y()
    expect(running).toBeGreaterThan(before + 2)
    app.footer.event({ type: "stream.tools", steps: [] })
    expect(await y()).toBe(running)
    app.footer.event({ type: "turn.idle" })
    expect(await y()).toBe(before)
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test.each(["bottom", "keep"] as const)(
  "full screen: sending from further up, with submit_scroll %s",
  async (scroll) => {
    const app = await setup({ mono: false, submitScroll: scroll })
    const say = (text: string) => app.footer.append({ kind: "system", text, phase: "start", source: "system" })
    try {
      app.footer.onPrompt((prompt) => say(`sent ${prompt.text}`))
      for (let index = 0; index < 60; index += 1) say(`line ${index}`)
      await screen(app)
      app.mockInput.pressKey("\x1b[5~")
      expect(await screen(app)).toContain("more below")

      await app.mockInput.typeText("hello")
      app.mockInput.pressEnter()
      await Bun.sleep(0)
      expect((await screen(app)).includes("sent hello")).toBe(scroll === "bottom")
    } finally {
      app.footer.destroy()
      app.renderer.destroy()
    }
  },
)

test("full screen: a new session starts at the top, also when the last one was scrolled up", async () => {
  const app = await setup({ mono: false })
  const say = (text: string) => app.footer.append({ kind: "system", text, phase: "start", source: "system" })
  try {
    for (let index = 0; index < 60; index += 1) say(`old ${index}`)
    const full = await screen(app)
    app.mockInput.pressKey("\x1b[5~")
    expect(await screen(app)).not.toBe(full)

    app.footer.clear()
    for (let index = 0; index < 60; index += 1) say(`new ${index}`)
    const frame = await screen(app)
    expect(frame).not.toContain("old")
    expect(frame).toContain("new 59")

    app.footer.clear()
    say("only")
    expect((await screen(app)).split("\n")[0]).toContain("only")
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("full screen: ctrl+o opens the last entry of a new session, also after one was left open", async () => {
  const app = await setup({ mono: false })
  const ran = (id: string) =>
    app.footer.append({
      kind: "tool",
      source: "tool",
      text: "",
      phase: "final",
      messageID: id,
      partID: `activity:${id}`,
      activity: { id, looks: [], commands: [{ id, command: `make ${id}`, status: "done", output: `built ${id}` }] },
    })
  try {
    for (const id of ["old", "new"]) {
      app.footer.clear()
      ran(id)
      await screen(app)
      app.mockInput.pressKey("o", { ctrl: true })
      expect(await screen(app)).toContain(`built ${id}`)
    }
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})

test("the line under a turn waits for what the turn left in the background", async () => {
  const app = await setup()
  try {
    const waits = [{ id: "a", text: "gh pr checks 17 --watch", started: Date.now() }]
    app.footer.event({ type: "turn.send" })
    app.footer.event({ type: "stream.waiting", waits })
    await Bun.sleep(0)
    app.footer.event({ type: "turn.duration", started: Date.now() - 60_000 })
    app.footer.event({ type: "turn.idle" })
    const reply = (text: string): StreamCommit => ({ kind: "assistant", text, phase: "progress", source: "assistant" })
    app.footer.append(reply("still waiting"))
    // OpenCode wakes the agent, which answers and is done.
    app.footer.event({ type: "stream.waiting", waits: [] })
    await Bun.sleep(0)
    app.footer.event({ type: "stream.patch", patch: { phase: "running" } })
    app.footer.append({ ...reply("all passed"), messageID: "msg_2" })
    app.footer.event({ type: "stream.patch", patch: { phase: "idle" } })
    const text = await screen(app)
    expect(text.match(/1m 0s/g)).toHaveLength(1)
    expect(text.indexOf("1m 0s")).toBeGreaterThan(text.indexOf("all passed"))
  } finally {
    app.footer.destroy()
    app.renderer.destroy()
  }
})
