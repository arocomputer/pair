// The chat printed into the terminal: what goes out, and what stays for the footer to draw.
import { afterEach, expect, test } from "bun:test"
import { createTestRenderer, type TestRenderer } from "@opentui/core/testing"
import { Writable } from "node:stream"
import { THEME_DARK } from "../../src/chat/theme"
import type { StreamCommit } from "../../src/chat/types"
import { Printer } from "../../src/transcript/printer"
import { synchronizedOutput } from "../../src/transcript/sync"
import { Transcript } from "../../src/transcript/transcript"
import { diffImage } from "../fixture/image"

const decoder = new TextDecoder()
const active: TestRenderer[] = []

afterEach(async () => {
  for (const renderer of active.splice(0)) {
    renderer.destroy()
    await renderer.closed
  }
})

type Commit = { snapshot: { getRealCharBytes(breaks?: boolean): Uint8Array } }

/** Sets up a printer, and `printed()`, which gives the rows printed since its last call. */
async function setup(held = false, imagePreview = false) {
  const out = await createTestRenderer({
    width: 60,
    screenMode: "split-footer",
    footerHeight: 4,
    externalOutputMode: "capture-stdout",
    consoleMode: "disabled",
  })
  active.push(out.renderer)
  const rows: string[] = []
  // OpenTUI has no public way to see the rows it is given, and a frame takes them out of its queue.
  // oxlint-disable-next-line no-restricted-globals
  const enqueue = Reflect.get(out.renderer, "enqueueRenderedScrollbackCommit") as (commit: Commit) => void
  // oxlint-disable-next-line no-restricted-globals
  Reflect.set(out.renderer, "enqueueRenderedScrollbackCommit", (commit: Commit) => {
    const text = decoder.decode(commit.snapshot.getRealCharBytes(true)).split("\n")
    rows.push(...text.map((row) => row.trimEnd()).filter((row, index) => index < text.length - 1 || row))
    enqueue.call(out.renderer, commit)
  })
  const transcript = new Transcript({ shellOutput: () => false, mono: () => false, imagePreview })
  const told: number[] = []
  const printer = new Printer(out.renderer, transcript, {
    theme: () => THEME_DARK,
    mono: () => false,
    agentColor: () => THEME_DARK.footer.categorical[0]!,
    imagePreview,
    held,
    // How many rows were handed over when the footer heard of some.
    onPrint: () => told.push(rows.length),
  })
  return { renderer: out.renderer, transcript, printer, told, printed: () => rows.splice(0) }
}

function reply(text: string, phase: StreamCommit["phase"]): StreamCommit {
  return { kind: "assistant", source: "assistant", text, phase, messageID: "msg_1", partID: "prt_1" }
}

test("an entry that is whole prints once, below a blank row from the one before", async () => {
  const { transcript, printer, printed } = await setup()
  transcript.append({ kind: "user", source: "system", text: "hello", phase: "start", messageID: "msg_0" })
  transcript.append({ kind: "error", source: "system", text: "no model", phase: "final" })
  await printer.idle()

  expect(printed()).toEqual(["┃ hello", "", "no model"])
  expect(printer.live()).toBeUndefined()
  await printer.idle()
  expect(printed()).toEqual([])
})

test("a reply being written prints its finished blocks and leaves the last to the footer", async () => {
  const { transcript, printer, printed } = await setup()
  transcript.append(reply("First paragraph.\n\nSecond, still being wr", "progress"))
  await printer.idle()

  expect(printed()).toEqual(["First paragraph."])
  // The block that can still change. The blank row above it is the one the printed rows end on.
  expect(printer.live()?.rows).toBe(1)

  transcript.append(reply("itten.", "progress"))
  transcript.finish()
  await printer.idle()

  expect(printed()).toEqual(["", "Second, still being written."])
  expect(printer.live()).toBeUndefined()
})

test("reset prints the chat again from its first entry", async () => {
  const { transcript, printer, printed } = await setup()
  transcript.append({ kind: "error", source: "system", text: "one", phase: "final" })
  transcript.append({ kind: "error", source: "system", text: "two", phase: "final" })
  await printer.idle()
  printed()

  printer.reset()
  await printer.idle()

  expect(printed().filter(Boolean)).toEqual(["one", "two"])
})

test("the footer hears of rows before they are handed over, so it can shrink in their frame", async () => {
  const { transcript, printer, told } = await setup()
  transcript.append({ kind: "error", source: "system", text: "one", phase: "final" })
  transcript.append({ kind: "error", source: "system", text: "two", phase: "final" })
  await printer.idle()

  // Nothing of the first entry was out when it was told, and only the first when it was told of the second.
  expect(told).toEqual([0, 1])
})

test("a whole entry counts as waiting until its rows are handed over", async () => {
  const { transcript, printer } = await setup()
  expect(printer.behind()).toBe(false)

  transcript.append(reply("Still being wr", "progress"))
  expect(printer.behind()).toBe(false)

  transcript.finish()
  expect(printer.behind()).toBe(true)
  await printer.idle()
  expect(printer.behind()).toBe(false)
})

test("a chat the terminal has already is not printed again, until it has to be", async () => {
  const { transcript, printer, printed } = await setup(true)
  transcript.append({ kind: "user", source: "system", text: "before", phase: "start", messageID: "msg_0" })
  await printer.idle()
  printer.resume(true)
  transcript.append({ kind: "error", source: "system", text: "after", phase: "final" })
  await printer.idle()
  expect(printed().filter(Boolean)).toEqual(["after"])

  printer.reset()
  await printer.idle()
  expect(printed().filter(Boolean)).toEqual(["┃ before", "after"])
})

test("a picture prints at its own size, not that of the one row it is laid out in", async () => {
  const { renderer, transcript, printer, printed } = await setup(false, true)
  // The terminal's size in pixels: 8 by 16 for each cell. The picture is 96 by 48.
  // oxlint-disable-next-line no-restricted-globals
  Reflect.set(renderer, "_resolution", { width: 480, height: 16 * renderer.terminalHeight })
  const image = `data:image/png;base64,${Buffer.from(diffImage).toString("base64")}`
  transcript.append({ kind: "user", source: "system", text: "sun.png", image, phase: "final", messageID: "msg_0" })
  await printer.idle()
  // Its name, and three rows of picture.
  expect(printed()).toHaveLength(4)
})

/** A chat of `count` entries in a terminal, with what is written to it. */
async function terminal(count: number) {
  const output: string[] = []
  const out = await createTestRenderer({
    width: 60,
    height: 20,
    screenMode: "split-footer",
    footerHeight: 4,
    externalOutputMode: "capture-stdout",
    consoleMode: "disabled",
    synchronizedOutput,
    bufferedOutput: "stdout",
    stdout: new Writable({
      write(chunk, _encoding, callback) {
        output.push(chunk.toString())
        callback()
      },
    }) as NodeJS.WriteStream,
  })
  active.push(out.renderer)
  await out.renderer.setupTerminal()
  out.renderer.stdin.emit("data", Buffer.from("\x1b[1;1R"))
  const transcript = new Transcript({ shellOutput: () => false, mono: () => false })
  for (let index = 0; index < count; index++)
    transcript.append({
      kind: "user",
      source: "system",
      text: `entry ${index}.`,
      phase: "start",
      messageID: `${index}`,
    })
  const printer = new Printer(out.renderer, transcript, {
    theme: () => THEME_DARK,
    mono: () => false,
    agentColor: () => THEME_DARK.footer.categorical[0]!,
    imagePreview: false,
  })
  const clear = () => out.renderer.resetSplitFooterForReplay({ clearSavedLines: true })
  /** The updates the terminal got since the last call, each as the text it shows at once. */
  const updates = async () => {
    await printer.idle()
    do await out.renderOnce()
    while (out.renderer["externalOutputQueue"].size > 0)
    await out.renderer.idle()
    return output.splice(0).join("").split("\x1b[?2026l")
  }
  await updates()
  return { ...out, transcript, printer, clear, updates }
}

// A multiplexer gets OpenTUI's updates, one for each frame.
const own = test.skipIf(synchronizedOutput === "auto")

own("a chat that is printed again replaces the old one in a single update", async () => {
  // More than OpenTUI prints in one frame.
  const app = await terminal(400)
  app.resize(80, 20)
  app.printer.reprint(app.clear)
  const updates = (await app.updates()).filter((update) => /\x1b\[3J|entry/.test(update))
  expect(updates).toHaveLength(1)
  expect(updates[0]!.indexOf("\x1b[?2026h")).toBeLessThan(updates[0]!.indexOf("\x1b[3J"))
  const entries = [...updates[0]!.matchAll(/entry (\d+)\./g)].map((match) => Number(match[1]))
  expect(entries).toEqual(Array.from({ length: 400 }, (_, index) => index))
})

own("a second resize drops the chat that was being laid out", async () => {
  const app = await terminal(100)
  app.resize(80, 20)
  app.printer.reprint(app.clear)
  await new Promise((resolve) => setImmediate(resolve))
  app.resize(100, 20)
  app.printer.reprint(app.clear)
  const text = (await app.updates()).join("")
  expect(text.split("\x1b[3J")).toHaveLength(2)
  expect(text.match(/entry 0\./g)).toHaveLength(1)
})

own("what arrives while the chat is laid out again is printed once, with the start of a reply", async () => {
  const app = await terminal(100)
  app.resize(80, 20)
  app.printer.reprint(app.clear)
  app.transcript.append({ kind: "user", source: "system", text: "entry new.", phase: "start", messageID: "new" })
  app.transcript.append(reply("First block.\n\nSecond, still being wr", "progress"))
  const updates = (await app.updates()).filter((update) => /entry|block/.test(update))
  expect(updates).toHaveLength(1)
  expect(updates[0]!.match(/entry (99|new)\.|First block/g)).toEqual(["entry 99.", "entry new.", "First block"])
  expect(app.printer.live()?.rows).toBe(1)
})
