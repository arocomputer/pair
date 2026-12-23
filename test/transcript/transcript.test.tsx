/** @jsxImportSource @opentui/solid */
// The chat Mini holds and draws: how commits become entries, and how the view follows, scrolls and resizes.
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createTestRenderer } from "@opentui/core/testing"
import { TextAttributes, type RGBA, type Renderable } from "@opentui/core"
import { createRoot, createSignal } from "solid-js"
import { Keymap } from "../../src/context/keymap"
import { THEME_DARK, THEME_MONO, resolveTheme } from "../../src/chat/theme"
import { Transcript, TranscriptView, transcriptText } from "../../src/transcript/transcript"
import type { StreamCommit } from "../../src/chat/types"
import { testConfig } from "../fixture/config"

const user = (text: string, messageID = text): StreamCommit => ({
  kind: "user",
  text,
  phase: "start",
  source: "system",
  messageID,
})

function transcript() {
  return createRoot(() => new Transcript({ shellOutput: () => false, mono: () => false }))
}

async function view(
  chat: Transcript,
  size: { width: number; height: number },
  props: Partial<Parameters<typeof TranscriptView>[0]> = {},
) {
  const app = await testRender(
    () => (
      <Keymap.Provider config={testConfig()}>
        <TranscriptView
          transcript={chat}
          theme={() => THEME_DARK}
          mono={false}
          agentColor={() => "#ffffff"}
          footer={() => 0}
          busy={() => false}
          tail={() => null}
          keys={() => true}
          opened={() => new Set()}
          onOpen={() => {}}
          mouse={false}
          {...props}
        />
      </Keymap.Provider>
    ),
    size,
  )
  return {
    ...app,
    // The entries measure in one pass and the view picks what to lay out from that in the next.
    async frame() {
      for (let pass = 0; pass < 3; pass += 1) await app.renderOnce()
      return app.captureCharFrame()
    },
    rows(frame: string) {
      return frame
        .replace(/\n$/, "")
        .split("\n")
        .map((row) => row.trimEnd())
    },
  }
}

test("a reply grows one entry while it streams, a blank row below the message it answers", () => {
  const chat = transcript()
  chat.append(user("why is it slow", "msg_1"))
  const reply = { kind: "assistant", source: "assistant", messageID: "msg_1", partID: "prt_1" } as const
  chat.append({ ...reply, phase: "progress", text: "It reads " })
  chat.append({ ...reply, phase: "progress", text: "twice." })
  const items = chat.items()
  expect(items).toHaveLength(2)
  expect(items[1]!.gap).toBe(1)
  expect(items[1]!.body()).toEqual({ type: "markdown", content: "It reads twice." })
  expect(items[1]!.streaming()).toBe(true)
  chat.append({ ...reply, phase: "final", text: "" })
  expect(items[1]!.streaming()).toBe(false)
  expect(chat.items()).toHaveLength(2)
})

test("the view follows the end of the chat", async () => {
  const chat = transcript()
  for (let index = 0; index < 30; index += 1) chat.append(user(`message ${index}`))
  const app = await view(chat, { width: 40, height: 10 })
  try {
    const rows = app.rows(await app.frame())
    expect(rows.at(-1)).toContain("message 29")
    expect(rows.join("\n")).not.toContain("message 0\n")
    chat.append(user("message 30"))
    expect(app.rows(await app.frame()).at(-1)).toContain("message 30")
  } finally {
    app.renderer.destroy()
  }
})

test("a chat shorter than the screen starts at the top", async () => {
  const chat = transcript()
  chat.append(user("only message"))
  const app = await view(chat, { width: 40, height: 10 })
  try {
    expect(app.rows(await app.frame())[0]).toContain("only message")
  } finally {
    app.renderer.destroy()
  }
})

test("scrolled up, what is on screen stays put while new entries arrive, and the end key follows them again", async () => {
  const chat = transcript()
  for (let index = 0; index < 30; index += 1) chat.append(user(`message ${index}`))
  const app = await view(chat, { width: 40, height: 10 })
  try {
    await app.frame()
    await app.mockMouse.scroll(5, 5, "up")
    await app.mockMouse.scroll(5, 5, "up")
    const scrolled = await app.frame()
    expect(scrolled).not.toContain("message 29")
    expect(scrolled).toContain("↓ new below")
    chat.append(user("message 30"))
    const corner = /↓ .* below/
    const later = await app.frame()
    expect(later).toContain("↓ new below")
    expect(app.rows(later.replace(corner, ""))).toEqual(app.rows(scrolled.replace(corner, "")))
    app.mockInput.pressKey("END", { ctrl: true })
    const end = app.rows(await app.frame())
    expect(end.at(-1)).toContain("message 30")
    expect(end.join("\n")).not.toContain("new below")
  } finally {
    app.renderer.destroy()
  }
})

test("scrolled up, the corner stays new below when an error or a message arrives", async () => {
  const chat = transcript()
  for (let index = 0; index < 30; index += 1) chat.append(user(`message ${index}`))
  const app = await view(chat, { width: 40, height: 10 })
  const color = () =>
    app
      .captureSpans()
      .lines.flatMap((line) => line.spans)
      .find((span) => span.text.includes("new below"))
      ?.fg.toInts()
  try {
    await app.frame()
    await app.mockMouse.scroll(5, 5, "up")
    await app.mockMouse.scroll(5, 5, "up")
    expect(await app.frame()).toContain("↓ new below")
    chat.append({ kind: "error", source: "system", text: "The provider failed", phase: "start" })
    expect(await app.frame()).toContain("↓ new below")
    expect(color()).toEqual((THEME_DARK.block.muted as RGBA).toInts())
    chat.append(user("go on"))
    expect(await app.frame()).toContain("↓ new below")
  } finally {
    app.renderer.destroy()
  }
})

test("a reply after a tall command leaves no blank rows between it and the prompt, during the turn and after", async () => {
  const chat = transcript()
  chat.append(user("hi"))
  const [busy, setBusy] = createSignal(true)
  const [running, setRunning] = createSignal(true)
  // A command with its output takes five rows, and one once it is over.
  const app = await view(chat, { width: 40, height: 20 }, { busy, tail: () => <box height={running() ? 5 : 0} /> })
  const height = () => app.renderer.root.getChildren()[0]!.height
  try {
    await app.frame()
    expect(height()).toBe(6)
    // Over, but the reply is still to come: the prompt stays where it is.
    chat.append({ kind: "system", source: "system", text: "Ran ls", phase: "final" })
    setRunning(false)
    await app.frame()
    expect(height()).toBe(6)
    chat.append({
      kind: "assistant",
      source: "assistant",
      text: "Hello!",
      phase: "progress",
      messageID: "a",
      partID: "a",
    })
    await app.frame()
    expect(height()).toBe(5)
    setBusy(false)
    await app.frame()
    expect(height()).toBe(5)
  } finally {
    app.renderer.destroy()
  }
})

test("a click on the corner that says new below goes to the end", async () => {
  const chat = transcript()
  for (let index = 0; index < 30; index += 1) chat.append(user(`message ${index}`))
  const app = await view(chat, { width: 40, height: 10 }, { mouse: true })
  const color = () => {
    const spans = app.captureSpans().lines.flatMap((line) => line.spans)
    return spans.find((span) => span.text.includes("new below"))?.fg.toInts()
  }
  try {
    await app.frame()
    await app.mockMouse.scroll(5, 5, "up")
    await app.mockMouse.scroll(5, 5, "up")
    const scrolled = await app.frame()
    // The corner covers the whole line, so no message shows beside it.
    expect(app.rows(scrolled).at(-1)).toMatch(/^\s+↓ new below$/)
    expect(color()).toEqual((THEME_DARK.block.muted as RGBA).toInts())
    await app.mockMouse.moveTo(35, 9)
    await app.frame()
    expect(color()).toEqual((THEME_DARK.block.text as RGBA).toInts())
    await app.mockMouse.click(35, 9)
    expect(app.rows(await app.frame()).at(-1)).toContain("message 29")
    expect(color()).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("a thought is muted whatever is in it, after a label in the theme's colour for emphasis", async () => {
  const chat = transcript()
  chat.append({
    kind: "reasoning",
    source: "reasoning",
    text: "Thinking: **Why** `cut` it?",
    phase: "progress",
    messageID: "a",
    partID: "a",
  })
  const resources = await createTestRenderer({})
  const theme = await resolveTheme(resources.renderer, { name: "opencode", mode: "dark" })
  const app = await view(chat, { width: 40, height: 5 }, { theme: () => theme })
  try {
    while (!(await app.frame()).includes("Thinking: Why cut it?")) await Bun.sleep(5)
    const spans = app.captureSpans().lines.flatMap((line) => line.spans)
    const color = (text: string) => spans.find((span) => span.text.includes(text))?.fg.toInts()
    const muted = (theme.block.muted as RGBA).toInts()
    expect(color("Thinking:")).toEqual(theme.block.syntax!.getStyle("markup.italic")!.fg!.toInts())
    expect(color("Thinking:")).not.toEqual(muted)
    for (const word of ["Why", "cut", "it?"]) expect(color(word)).toEqual(muted)
  } finally {
    app.renderer.destroy()
    theme.block.syntax?.destroy()
    resources.renderer.destroy()
  }
})

test("an error says so in red, then what went wrong and what to do in the colour of text", async () => {
  const chat = transcript()
  chat.append({ kind: "error", source: "system", text: "It broke\nTry again.", phase: "start" })
  const app = await view(chat, { width: 40, height: 5 })
  try {
    expect(app.rows(await app.frame()).slice(0, 2)).toEqual(["Error: It broke", "Try again."])
    const spans = app.captureSpans().lines.flatMap((line) => line.spans)
    const color = (text: string) => spans.find((span) => span.text.includes(text))?.fg.toInts()
    expect(color("Error:")).toEqual((THEME_DARK.entry.error.body as RGBA).toInts())
    expect(color("It broke")).toEqual((THEME_DARK.block.text as RGBA).toInts())
    expect(color("Try again.")).toEqual((THEME_DARK.block.text as RGBA).toInts())
  } finally {
    app.renderer.destroy()
  }
})

test("the wheel goes through an entry taller than the screen, down to the end and back up", async () => {
  const chat = transcript()
  const tall = Array.from({ length: 40 }, (_, index) => `row ${index}.`)
  for (const text of ["before", tall.join("\n"), "after"]) chat.append(user(text))
  const app = await view(chat, { width: 40, height: 10 })
  const read = async (direction: "up" | "down", until: string) => {
    let read = await app.frame()
    for (let notch = 0; notch < 20; notch += 1) {
      await app.mockMouse.scroll(5, 5, direction)
      const frame = await app.frame()
      read += frame
      if (frame.includes(until)) break
    }
    return ["before", ...tall, "after"].filter((row) => !read.includes(row))
  }
  try {
    expect(await read("up", "before")).toEqual([])
    expect(await read("down", "after")).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("scrolling stops at the first entry", async () => {
  const chat = transcript()
  for (let index = 0; index < 30; index += 1) chat.append(user(`message ${index}`))
  const app = await view(chat, { width: 40, height: 10 })
  try {
    await app.frame()
    for (let notch = 0; notch < 40; notch += 1) {
      await app.mockMouse.scroll(5, 5, "up")
      await app.frame()
    }
    expect(app.rows(await app.frame())[0]).toContain("message 0")
  } finally {
    app.renderer.destroy()
  }
})

test("only the entries near the screen are laid out, however long the chat", async () => {
  const chat = transcript()
  for (let index = 0; index < 1000; index += 1) chat.append(user(`message ${index}`))
  const app = await view(chat, { width: 40, height: 10 })
  try {
    await app.frame()
    const count = (node: Renderable): number => 1 + node.getChildren().reduce((sum, child) => sum + count(child), 0)
    expect(count(app.renderer.root)).toBeLessThan(200)
  } finally {
    app.renderer.destroy()
  }
})

test("a narrower screen wraps the chat again by words and keeps its end in view", async () => {
  const chat = transcript()
  for (let index = 0; index < 10; index += 1) chat.append(user(`message ${index}`))
  chat.append(user("the last message wraps onto a second row"))
  const app = await view(chat, { width: 60, height: 10 })
  try {
    await app.frame()
    app.resize(24, 10)
    const rows = app.rows(await app.frame())
    expect(rows.slice(-2)).toEqual(["┃ the last message wraps", "┃ onto a second row"])
  } finally {
    app.renderer.destroy()
  }
})

test("a sent image shows as its bold label in the message, without a row of its own", async () => {
  const chat = transcript()
  chat.append(user("look at [Image 1] here"))
  chat.append({ ...user("[Image 1]"), image: "data:", mentioned: true })
  const app = await view(chat, { width: 40, height: 6 })
  try {
    expect((await app.frame()).match(/\[Image 1\]/g)).toHaveLength(1)
    const spans = app.captureSpans().lines.flatMap((line) => line.spans)
    const label = spans.find((span) => span.text === "[Image 1]")!
    const words = spans.find((span) => span.text.includes("look at"))!
    expect(label.attributes & TextAttributes.BOLD).toBe(TextAttributes.BOLD)
    expect(words.attributes & TextAttributes.BOLD).toBe(0)
    expect(label.fg.toInts()).toEqual(words.fg.toInts())
  } finally {
    app.renderer.destroy()
  }
})

test("the chat prints as plain text with the blank rows the screen shows", () => {
  const chat = transcript()
  chat.append(user("why is it slow", "msg_1"))
  chat.append({
    kind: "reasoning",
    source: "reasoning",
    messageID: "msg_1",
    partID: "prt_0",
    phase: "progress",
    text: "Thinking: Two reads?",
  })
  chat.append({
    kind: "assistant",
    source: "assistant",
    messageID: "msg_1",
    partID: "prt_1",
    phase: "progress",
    text: "It reads **twice**.",
  })
  chat.finish()
  expect(transcriptText(chat.items(), THEME_MONO, true)).toBe(
    "| why is it slow\n\nThinking: Two reads?\n\nIt reads **twice**.\n",
  )
  expect(transcriptText([], THEME_MONO, true)).toBe("")
})

test("only the words of a group take the mouse, and once open only its first row", async () => {
  const chat = transcript()
  chat.append(user("go"))
  chat.append({
    kind: "tool",
    source: "tool",
    text: "",
    phase: "final",
    partID: "activity:a",
    activity: { id: "a", looks: [], commands: [{ id: "one", command: "bun test", status: "done", output: "42 pass" }] },
  })
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set())
  const app = await view(
    chat,
    { width: 50, height: 12 },
    {
      mouse: true,
      opened,
      onOpen: (key) => setOpened((keys) => new Set(keys.has(key) ? [] : [key])),
    },
  )
  try {
    const at = app.rows(await app.frame()).findIndex((row) => row.includes("Ran bun test"))
    await app.mockMouse.click(40, at)
    expect(await app.frame()).not.toContain("42 pass")
    // Selecting text is not a click.
    await app.mockMouse.drag(4, at, 9, at)
    expect(await app.frame()).not.toContain("42 pass")
    await app.mockMouse.click(8, at)
    const rows = app.rows(await app.frame())
    // The row that was clicked stays where it is.
    expect(rows[at]).toContain("Ran bun test")
    await app.mockMouse.click(
      6,
      rows.findIndex((row) => row.includes("42 pass")),
    )
    expect(await app.frame()).toContain("42 pass")
    await app.mockMouse.click(8, at)
    expect(await app.frame()).not.toContain("42 pass")
  } finally {
    app.renderer.destroy()
  }
})

test("the count of hidden rows is bold on screen", async () => {
  const chat = transcript()
  const output = Array.from({ length: 9 }, (_, index) => `row ${index}`).join("\n")
  chat.append({
    kind: "tool",
    source: "tool",
    text: "",
    phase: "final",
    partID: "activity:a",
    activity: { id: "a", looks: [], commands: [{ id: "one", command: "bun test", status: "failed", output }] },
  })
  const app = await view(chat, { width: 50, height: 12 })
  try {
    await app.frame()
    const spans = app.captureSpans().lines.flatMap((line) => line.spans)
    const bold = spans.filter((span) => (span.attributes & TextAttributes.BOLD) !== 0)
    expect(bold.map((span) => span.text.trim())).toEqual(["5"])
  } finally {
    app.renderer.destroy()
  }
})
