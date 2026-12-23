import { expect, test } from "bun:test"
import { Writable } from "node:stream"
import { failure } from "../../src/cli/fail"

test("a failure is one marked line, with where or what to do below it", () => {
  const plain = new Writable() as NodeJS.WriteStream
  expect(failure(new Error("It broke\nat this place\ntry that"), plain)).toBe(
    "■  It broke\n   at this place\n   try that\n",
  )
})
