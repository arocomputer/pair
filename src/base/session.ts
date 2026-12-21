// Words for a session's numbers, such as how full its context is.
import { Locale } from "./locale"

/** How much of the context window is used, with its share when that is known. */
export function formatContextUsage(tokens: number, percent?: number) {
  const value = Locale.number(tokens)
  return percent === undefined ? value : `${value} (${percent}%)`
}
