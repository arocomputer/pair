import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { createPace } from "../../src/stream/pace"

// Text to spread out is a string, and any other event a number.
type Event = string | number

function setup(smooth = true) {
  const seen: Event[] = []
  const pace = createPace<Event>({
    apply: (event) => void seen.push(event),
    smooth: () => smooth,
    words: (event) =>
      typeof event === "number"
        ? undefined
        : { text: event, take: (size) => event.slice(0, size), rest: (size) => event.slice(size) || undefined },
  })
  const said = () => seen.filter((event) => typeof event === "string").join("")
  return { pace, seen, said }
}

beforeEach(() => void jest.useFakeTimers())
afterEach(() => void jest.useRealTimers())

test("a reply sent whole is written out by words, and what follows waits for its end", () => {
  const { pace, seen, said } = setup()
  const text = "some words ".repeat(400)
  pace.push(text)
  pace.push(1)
  jest.advanceTimersByTime(1_000)
  expect(said().length).toBeGreaterThan(200)
  expect(said().length).toBeLessThan(text.length / 2)
  expect(seen).not.toContain(1)
  jest.advanceTimersByTime(4_000)
  expect(said()).toBe(text)
  expect(seen.at(-1)).toBe(1)
})

test("flush shows the rest at once, and without smooth text nothing waits", () => {
  const { pace, said, seen } = setup()
  pace.push("some words ".repeat(400))
  pace.push(1)
  pace.flush()
  expect(said()).toBe("some words ".repeat(400))
  expect(seen.at(-1)).toBe(1)
  const plain = setup(false)
  plain.pace.push("some words ".repeat(400))
  expect(plain.seen).toHaveLength(1)
})

test("held events wait, and idle tells when none do", async () => {
  const { pace, seen } = setup()
  const work = Promise.withResolvers<void>()
  pace.hold(work.promise)
  pace.push(1)
  expect(seen).toEqual([])
  const idle = pace.idle()
  work.resolve()
  await idle
  expect(seen).toEqual([1])
})
