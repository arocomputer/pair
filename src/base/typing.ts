// Keep a question that appears while someone types from taking their keys as its answer.
import type { CliRenderer, KeyEvent, PasteEvent } from "@opentui/core"
import { onCleanup } from "solid-js"

/** How long the keyboard must be quiet before a question that appeared under typing takes keys. */
export const TYPING_HOLD = 750

const typed = new WeakMap<CliRenderer, number>()

/** Records a key typed into the prompt. */
export function markTyped(renderer: CliRenderer) {
  typed.set(renderer, renderer.clock.now())
}

/**
 * Call when a question takes the prompt's place. If a key was typed just before, it ignores plain keys and pastes until
 * the keyboard has been quiet for `TYPING_HOLD`. Keys held with ctrl, alt or super always work.
 */
export function holdTyping(renderer: CliRenderer) {
  const clock = renderer.clock
  const last = typed.get(renderer)
  if (last === undefined || clock.now() - last > TYPING_HOLD) return
  const hold = (event: KeyEvent | PasteEvent) => {
    event.preventDefault()
    event.stopPropagation()
    clock.clearTimeout(timer)
    timer = clock.setTimeout(release, TYPING_HOLD)
  }
  const holdKey = (event: KeyEvent) => {
    if (!event.ctrl && !event.meta && !event.super) hold(event)
  }
  const release = () => {
    clock.clearTimeout(timer)
    renderer.keyInput.off("keypress", holdKey)
    renderer.keyInput.off("paste", hold)
  }
  let timer = clock.setTimeout(release, TYPING_HOLD)
  renderer.keyInput.prependListener("keypress", holdKey)
  renderer.keyInput.prependListener("paste", hold)
  onCleanup(release)
}
