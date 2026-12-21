// Streamed text joined with what was on screen before a resize.
import { expect, test } from "bun:test"
import { createFragments, fragmentRef } from "../../src/mini/stream.fragment"

const reply = fragmentRef("msg_1", "text", 0)

test("after a resize, new text that repeats an earlier word still prints", () => {
  const fragments = createFragments()
  fragments.restore(reply, "Then a list: one")
  expect(fragments.delta(reply, " a")?.text).toBe("Then a list: one a")
})

test("after a resize, only text the server has beyond the stream is skipped", () => {
  const fragments = createFragments()
  fragments.delta(reply, "Then a list:")
  fragments.clear()
  fragments.project(reply, "Then a list: a", true)
  expect(fragments.delta(reply, " a")).toBeUndefined()
  expect(fragments.delta(reply, " a")?.text).toBe("Then a list: a a")
})
