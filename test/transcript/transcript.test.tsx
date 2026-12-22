/** @jsxImportSource @opentui/solid */
// The chat Mini holds and draws: how commits become entries, and how the view follows, scrolls and resizes.
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { TextAttributes, type Renderable } from "@opentui/core"
import { createRoot, createSignal } from "solid-js"
import { Keymap } from "../../src/context/keymap"
import { THEME_DARK, THEME_MONO } from "../../src/chat/theme"
import { Transcript, TranscriptView, transcriptText } from "../../src/transcript/transcript"
import type { StreamCommit } from "../../src/chat/types"
import { testConfig } from "../fixture/config"
import { diffImage } from "../fixture/image"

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
  imagePreview = false,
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
          imagePreview={imagePreview}
          tail={() => null}
          keys={() => true}
          onSelect={() => {}}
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
    expect(scrolled).toContain("more below")
    chat.append(user("message 30"))
    expect(await app.frame()).toBe(scrolled)
    app.mockInput.pressKey("END", { ctrl: true })
    const end = app.rows(await app.frame())
    expect(end.at(-1)).toContain("message 30")
    expect(end.join("\n")).not.toContain("more below")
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

test("an image draws below its caption, and one that cannot be decoded says so", async () => {
  const chat = transcript()
  const image = (source: string, text: string): StreamCommit => ({ ...user(text), image: source })
  chat.append(image(`data:image/png;base64,${Buffer.from(diffImage).toString("base64")}`, "sun.png"))
  chat.append(image("data:image/png;base64,AQID", "broken.png"))
  const app = await view(chat, { width: 40, height: 30 }, true)
  try {
    await app.frame()
    await Bun.sleep(50)
    const rows = app.rows(await app.frame())
    const sun = rows.findIndex((row) => row.includes("sun.png"))
    const broken = rows.findIndex((row) => row.includes("broken.png"))
    // The picture takes rows between the two captions.
    expect(broken - sun).toBeGreaterThan(3)
    expect(rows[broken + 1]).toContain("No preview")
  } finally {
    app.renderer.destroy()
  }
})

test("a sent image that its message names has no row of its own, unless it is drawn", () => {
  const commits: StreamCommit[] = [user("look at [Image 1]"), { ...user("[Image 1]"), image: "data:", mentioned: true }]
  const shown = (imagePreview: boolean) => {
    const chat = createRoot(() => new Transcript({ shellOutput: () => false, mono: () => false, imagePreview }))
    for (const commit of commits) chat.append(commit)
    return chat.items().length
  }
  expect(shown(false)).toBe(1)
  expect(shown(true)).toBe(2)
})
test("the chat prints as plain text with the blank rows the screen shows", () => {
  const chat = transcript()
  chat.append(user("why is it slow", "msg_1"))
  chat.append({
    kind: "assistant",
    source: "assistant",
    messageID: "msg_1",
    partID: "prt_1",
    phase: "progress",
    text: "It reads **twice**.",
  })
  chat.finish()
  expect(transcriptText(chat.items(), THEME_MONO, true)).toBe("| why is it slow\n\nIt reads **twice**.\n")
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
  const app = await view(chat, { width: 50, height: 12 }, false, {
    mouse: true,
    opened,
    onOpen: (key) => setOpened((keys) => new Set(keys.has(key) ? [] : [key])),
  })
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
