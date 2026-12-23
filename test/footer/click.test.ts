// Clicks on the prompt while the mouse is the terminal's: when they are asked for, and where the cursor goes.
import { expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { TextareaRenderable } from "@opentui/core"
import { Writable } from "node:stream"
import { createClicks } from "../../src/footer/click"

// Only the later rows of a prompt (`k=s`) leave the status that Mini reports to Rex alone.
const START = "\x1b]133;A;k=s;redraw=0;click_events=1\x07"

async function setup(terminal: string) {
  const output: string[] = []
  const stdout = new Writable({
    write(chunk, _encoding, callback) {
      output.push(chunk.toString())
      callback()
    },
  }) as NodeJS.WriteStream
  const app = await createTestRenderer({
    width: 40,
    height: 12,
    screenMode: "split-footer",
    externalOutputMode: "capture-stdout",
    footerHeight: 4,
    useMouse: false,
    bufferedOutput: "stdout",
    stdout,
  })
  await app.renderer.setupTerminal()
  app.renderer.stdin.emit("data", Buffer.from(`\x1b[1;1R\x1bP>|${terminal}\x1b\\`))
  const area = new TextareaRenderable(app.renderer, { position: "absolute", left: 2, top: 1, width: 20, height: 2 })
  app.renderer.root.add(area)
  area.focus()
  const stop = createClicks(app.renderer)
  /** What a frame writes. */
  const frame = async () => {
    output.length = 0
    await app.renderOnce()
    await app.renderOnce()
    return output.join("")
  }
  return { ...app, area, stop, frame, print: (text: string) => stdout.write(text) }
}

test("a click in the prompt moves the cursor, and one beside it does nothing", async () => {
  const app = await setup("kitty(0.51.1)")
  try {
    app.area.setText("change behaviors")
    app.area.cursorOffset = 16
    await app.frame()
    const row = app.renderer["renderOffset"] + app.area.y + 1
    const click = (x: number, y: number) => app.renderer.stdin.emit("data", Buffer.from(`\x1b[<0;${x};${y}M`))
    click(3 + "change ".length, row)
    expect(app.area.cursorOffset).toBe(7)
    expect(app.area.hasSelection()).toBe(false)
    click(5, row - 1)
    expect(app.area.cursorOffset).toBe(7)
  } finally {
    app.renderer.destroy()
  }
})

test("the prompt's rows are marked while it has text, and not once they move or it ends", async () => {
  const app = await setup("kitty(0.51.1)")
  try {
    expect(await app.frame()).not.toContain("133;")
    app.area.setText("change")
    expect(await app.frame()).toContain(START)
    expect(await app.frame()).not.toContain("133;")

    app.print("printed\n")
    const printed = await app.frame()
    expect(printed.indexOf("133;C")).toBeGreaterThan(-1)
    expect(printed.indexOf("133;C")).toBeLessThan(printed.indexOf("printed"))
    expect(printed.lastIndexOf(START)).toBeGreaterThan(printed.indexOf("printed"))

    app.stop()
    const stopped = await app.frame()
    expect(stopped).toContain("133;C")
    expect(stopped).not.toContain(START)
  } finally {
    app.renderer.destroy()
  }
})

test("a terminal that is not known to send clicks gets no marks", async () => {
  const app = await setup("WezTerm 20240203")
  try {
    app.area.setText("change")
    expect(await app.frame()).not.toContain("133;")
  } finally {
    app.renderer.destroy()
  }
})
