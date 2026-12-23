// How Mini says that it can't go on, before its screen opens or after it closes.
import { styleText } from "node:util"
import { errorMessage } from "../base/error"

/**
 * What went wrong on one line, with any further lines of the message below it: where, or what to do. It has the mark
 * that `mini doctor` and OpenCode's own commands give a problem.
 */
export function failure(error: unknown, stream: NodeJS.WriteStream = process.stderr) {
  const [first, ...rest] = errorMessage(error).trimEnd().split("\n")
  return [
    `${styleText("red", "■", { stream })}  ${first}`,
    ...rest.map((row) => styleText("dim", `   ${row}`, { stream })),
  ]
    .map((row) => `${row}\n`)
    .join("")
}

/** Prints what went wrong and ends Mini. */
export function fail(error: unknown): never {
  process.stderr.write(failure(error))
  process.exit(1)
}
