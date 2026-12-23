// What you select with the mouse: where it is copied to, and the keys and clicks that are for it and not for the chat.
// From OpenCode's `util/selection.ts` and `ui/link.tsx`.
import type { CliRenderer, KeyEvent, MouseEvent } from "@opentui/core"
import type { CopyMode } from "../config/settings"
import type { ClipboardSelections } from "../context/clipboard"

type Copy = (text: string, selections: ClipboardSelections) => void

const RELEASE = {
  select: ["clipboard"],
  primary: ["primary"],
  both: ["clipboard", "primary"],
} as const satisfies Record<Exclude<CopyMode, "manual">, ClipboardSelections>

/** Copies what is selected. False when nothing is. */
export function copySelection(renderer: CliRenderer, copy: Copy, selections: ClipboardSelections = ["clipboard"]) {
  const selection = renderer.getSelection()
  // A press selects the cell under it until the mouse moves.
  if (!selection || (selection.isStart && selection.behavior === "cell")) return false
  const text = selection.getSelectedText()
  if (!text) return false
  copy(text, selections)
  return true
}

/** The mouse button is up after selecting: copies it, unless copying is manual. */
export function releaseSelection(renderer: CliRenderer, copy: Copy, mode: CopyMode) {
  if (mode !== "manual") copySelection(renderer, copy, RELEASE[mode])
}

/**
 * A key while something is selected. Escape and ctrl+c are for the selection then, so they don't stop the agent or clear
 * the draft: escape drops it, and ctrl+c copies it first if that has not happened. Any other key drops it and goes on.
 */
export function selectionKey(renderer: CliRenderer, copy: Copy, event: KeyEvent, mode: CopyMode) {
  const selection = renderer.getSelection()
  if (!selection) return
  const editor = renderer.currentFocusedEditor
  const editing = editor?.hasSelection() === true && selection.selectedRenderables.includes(editor)
  const text = selection.isStart && selection.behavior === "cell" ? "" : selection.getSelectedText()
  const consume = () => {
    event.preventDefault()
    event.stopPropagation()
  }

  // Kitty can report a non-Latin key name with a Latin base-layout C.
  if (event.ctrl && (event.name === "c" || event.baseCode === 99 || event.baseCode === 67)) {
    const copied = mode === "select" || mode === "both"
    if (editing || !copied) copySelection(renderer, copy)
    renderer.clearSelection()
    if (text) consume()
    return
  }
  if (event.name === "escape") {
    renderer.clearSelection()
    if (text) consume()
    return
  }
  // The prompt's own keys change what is selected in it.
  if (!editing) renderer.clearSelection()
}

/**
 * The link under a plain left click. OpenTUI marks the release that ends a press with `isDragging`, and a selection that
 * is still at its start means the mouse never moved. With a modifier the click is for the terminal.
 */
export function clickedLink(renderer: CliRenderer, event: MouseEvent) {
  if (!event.isDragging || event.modifiers.ctrl || event.modifiers.alt || event.modifiers.shift) return
  const selection = renderer.getSelection()
  if (!selection?.isStart || selection.behavior !== "cell") return
  return renderer.getLinkAt(event.x, event.y) ?? undefined
}
