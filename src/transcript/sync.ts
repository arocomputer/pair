// What the terminal shows at once: each frame, and a chat that is printed again in many.
//
// A synchronized update (DEC mode 2026) keeps the screen as it is until the update ends. OpenTUI ends one with every
// frame and has no way to keep it open, so when the chat prints into the terminal Mini writes these marks instead.
import type { CliRenderer } from "@opentui/core"

const BEGIN = new TextEncoder().encode("\x1b[?2026h")
const END = new TextEncoder().encode("\x1b[?2026l")

/**
 * The renderer option that goes with `createSync`. A multiplexer has rules of its own for these marks, which OpenTUI
 * knows, so there it keeps writing them, and a long chat is printed again in a few steps instead of one.
 */
export const synchronizedOutput = process.env.TMUX || process.env.STY || process.env.ZELLIJ ? "auto" : "never"

export type Sync = {
  /** Shows nothing new until `release()`. A terminal stops waiting by itself, most after a second. */
  hold: () => void
  release: () => void
  destroy: () => void
}

/** Marks every frame of a renderer that does not do so itself. */
export function createSync(renderer: CliRenderer): Sync {
  if (synchronizedOutput === "auto") return { hold() {}, release() {}, destroy() {} }
  let open = false
  let held = false

  // False when too much output waits. A terminal that is closed or lent to an editor takes none, and needs none.
  const write = (mark: Uint8Array) => {
    try {
      return renderer["nativeSession"].write(mark)
    } catch {
      return true
    }
  }
  const begin = () => {
    if (!open) open = write(BEGIN)
  }
  const end = () => {
    if (!open || held || renderer["rendering"]) return
    if (write(END)) open = false
    else void renderer["nativeSession"].idle().then(end, () => {})
  }
  const frame = async () => {
    begin()
    // Resolves when this frame is over, also one that failed or drew nothing.
    void renderer["loop"](true).then(end)
  }

  renderer.setFrameCallback(frame)
  return {
    hold() {
      held = true
      begin()
    },
    release() {
      held = false
      end()
    },
    destroy() {
      renderer.removeFrameCallback(frame)
      held = false
      end()
    },
  }
}
