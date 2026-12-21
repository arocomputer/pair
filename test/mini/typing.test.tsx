/** @jsxImportSource @opentui/solid */
import { ManualClock } from "@opentui/core/testing"
import { testRender, useKeyboard, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { holdTyping, markTyped, TYPING_HOLD } from "../../src/util/typing"

async function question(typed: boolean) {
  const keys: string[] = []
  function Question() {
    const renderer = useRenderer()
    if (typed) markTyped(renderer)
    holdTyping(renderer)
    useKeyboard((event) => keys.push(event.name))
    return <text>question</text>
  }
  const clock = new ManualClock()
  const setup = await testRender(() => <Question />, { width: 40, height: 5, kittyKeyboard: true, clock })
  return { keys, setup, clock }
}

test("a question that appears while someone types takes no keys until they pause", async () => {
  const { keys, setup, clock } = await question(true)
  try {
    setup.mockInput.pressKey("l")
    setup.mockInput.pressEnter()
    setup.mockInput.pressKey("p", { ctrl: true })
    expect(keys).toEqual(["p"])
    clock.advance(TYPING_HOLD - 1)
    setup.mockInput.pressKey("o")
    clock.advance(TYPING_HOLD - 1)
    setup.mockInput.pressEnter()
    expect(keys).toEqual(["p"])
    clock.advance(TYPING_HOLD)
    setup.mockInput.pressEnter()
    expect(keys).toEqual(["p", "return"])
  } finally {
    setup.renderer.destroy()
  }
})

test("a question takes keys at once when nothing was typed just before", async () => {
  const { keys, setup } = await question(false)
  try {
    setup.mockInput.pressEnter()
    expect(keys).toEqual(["return"])
  } finally {
    setup.renderer.destroy()
  }
})
