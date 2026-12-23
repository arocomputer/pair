// Let a click put the cursor in the prompt while the mouse is the terminal's.
//
// When the chat prints into the terminal, Mini leaves the mouse alone, so the wheel and selection work as in a shell.
// Some terminals still send a shell the clicks on its prompt, if it asks for them where it marks the prompt's rows (OSC
// 133 with `click_events`, from kitty's shell integration). So Mini marks the rows of the text that is being edited.
// Other terminals may draw something beside a mark, so only the ones below get any.
import { CliRenderEvents, type CliRenderer } from "@opentui/core"

const TERMINALS = new Set(["kitty", "ghostty", "rex"])
const PRESS = /^\x1b\[<0;(\d+);(\d+)M$/

type Rows = { top: number; count: number }

const each = (rows: Rows, value: (index: number) => string) =>
  Array.from({ length: rows.count }, (_, index) => `\x1b[${rows.top + index + 1};1H\x1b]133;${value(index)}\x07`).join(
    "",
  )

// Ends the prompt, so what is written next is not part of it.
const END = "\x1b]133;D\x07"

// As the later rows of a prompt (`k=s`), which take clicks too. A first row would say that the program before it is over,
// and Rex then drops the status that Mini reports. Kitty sends clicks from the cursor's row down, not the ones above it.
const mark = (rows: Rows) => each(rows, () => "A;k=s;redraw=0;click_events=1") + END

// First back to how a shell that asks for nothing finds the terminal, since its prompt comes after Mini's.
const unmark = (rows: Rows) => each({ ...rows, count: 1 }, () => "A;k=s;redraw=1;cl=line") + each(rows, () => "C") + END

/** Keeps the focused text field marked while it has text, and moves its cursor on a click. Returns what ends that. */
export function createClicks(renderer: CliRenderer): () => void {
  let marked: Rows | undefined

  // OpenTUI has no public way to write to the terminal in order with its frames. False when too much output waits.
  const write = (value: string) => renderer["nativeSession"].write(new TextEncoder().encode(`\x1b7${value}\x1b8`))

  const rows = (): Rows | undefined => {
    const editor = renderer.currentFocusedEditor
    if (!editor?.plainText || !TERMINALS.has(renderer.capabilities?.terminal.name.toLowerCase() ?? "")) return
    return { top: renderer["renderOffset"] + editor.y, count: editor.height }
  }

  const show = (next: Rows | undefined) => {
    if (next?.top === marked?.top && next?.count === marked?.count) return
    if (write((marked ? unmark(marked) : "") + (next ? mark(next) : ""))) marked = next
  }
  // Marks move with their rows, so they come off before a frame that prints or moves the footer.
  const before = async () => {
    if (
      renderer["externalOutputQueue"].size > 0 ||
      renderer["pendingSplitFooterTransition"] ||
      renderer["pendingNativeReplay"]
    )
      show(undefined)
  }
  const after = () => show(rows())

  const click = (sequence: string) => {
    const press = PRESS.exec(sequence)
    const editor = renderer.currentFocusedEditor
    if (!press || !editor) return false
    const [x, y] = [Number(press[1]) - 1, Number(press[2]) - 1 - renderer["renderOffset"]]
    if (!editor.shouldStartSelection(x, y)) return true
    // A selection takes the cursor to where it starts.
    renderer.startSelection(editor, x, y)
    renderer.clearSelection()
    return true
  }

  renderer.setFrameCallback(before)
  renderer.on(CliRenderEvents.FRAME, after)
  renderer.addInputHandler(click)
  return () => {
    renderer.removeFrameCallback(before)
    renderer.off(CliRenderEvents.FRAME, after)
    renderer.removeInputHandler(click)
    if (!renderer.isDestroyed) show(undefined)
  }
}
