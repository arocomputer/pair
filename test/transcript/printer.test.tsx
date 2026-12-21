// The chat printed into the terminal: what goes out, and what stays for the footer to draw.
import { afterEach, expect, test } from "bun:test"
import { createTestRenderer, type TestRenderer } from "@opentui/core/testing"
import { THEME_DARK } from "../../src/chat/theme"
import type { StreamCommit } from "../../src/chat/types"
import { Printer } from "../../src/transcript/printer"
import { Transcript } from "../../src/transcript/transcript"

const decoder = new TextDecoder()
const active: TestRenderer[] = []

afterEach(async () => {
  for (const renderer of active.splice(0)) {
    renderer.destroy()
    await renderer.closed
  }
})

/** What was printed since the last call, one string a row. */
function printed(renderer: TestRenderer): string[] {
  // oxlint-disable-next-line no-restricted-globals -- OpenTUI does not expose its external-output queue publicly.
  const queue = Reflect.get(renderer, "externalOutputQueue") as {
    claim(): { snapshot: { getRealCharBytes(breaks?: boolean): Uint8Array; destroy(): void } }[]
  }
  return queue.claim().flatMap((commit) => {
    const text = decoder.decode(commit.snapshot.getRealCharBytes(true))
    commit.snapshot.destroy()
    return text
      .split("\n")
      .map((row) => row.trimEnd())
      .filter((row, index, rows) => index < rows.length - 1 || row)
  })
}

async function setup() {
  const out = await createTestRenderer({
    width: 60,
    screenMode: "split-footer",
    footerHeight: 4,
    externalOutputMode: "capture-stdout",
    consoleMode: "disabled",
  })
  active.push(out.renderer)
  const transcript = new Transcript({ shellOutput: () => false, mono: () => false })
  const printer = new Printer(out.renderer, transcript, {
    theme: () => THEME_DARK,
    mono: () => false,
    agentColor: () => THEME_DARK.footer.categorical[0]!,
    imagePreview: false,
  })
  return { renderer: out.renderer, transcript, printer }
}

function reply(text: string, phase: StreamCommit["phase"]): StreamCommit {
  return { kind: "assistant", source: "assistant", text, phase, messageID: "msg_1", partID: "prt_1" }
}

test("an entry that is whole prints once, below a blank row from the one before", async () => {
  const { renderer, transcript, printer } = await setup()
  transcript.append({ kind: "user", source: "system", text: "hello", phase: "start", messageID: "msg_0" })
  transcript.append({ kind: "error", source: "system", text: "no model", phase: "final" })
  await printer.idle()

  expect(printed(renderer)).toEqual(["┃ hello", "", "no model"])
  expect(printer.live()).toBeUndefined()
  await printer.idle()
  expect(printed(renderer)).toEqual([])
})

test("a reply being written prints its finished blocks and leaves the last to the footer", async () => {
  const { renderer, transcript, printer } = await setup()
  transcript.append(reply("First paragraph.\n\nSecond, still being wr", "progress"))
  await printer.idle()

  expect(printed(renderer)).toEqual(["First paragraph."])
  // The blank row between the blocks, and the block that can still change.
  expect(printer.live()?.rows).toBe(2)

  transcript.append(reply("itten.", "progress"))
  transcript.finish()
  await printer.idle()

  expect(printed(renderer)).toEqual(["", "Second, still being written."])
  expect(printer.live()).toBeUndefined()
})

test("reset prints the chat again from its first entry", async () => {
  const { renderer, transcript, printer } = await setup()
  transcript.append({ kind: "error", source: "system", text: "one", phase: "final" })
  transcript.append({ kind: "error", source: "system", text: "two", phase: "final" })
  await printer.idle()
  printed(renderer)

  printer.reset()
  await printer.idle()

  expect(printed(renderer).filter(Boolean)).toEqual(["one", "two"])
})
