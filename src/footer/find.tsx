/** @jsxImportSource @opentui/solid */
// Find in the chat: a field in place of the prompt. Typing jumps to the newest entry that holds the text; enter
// and up step to older ones, down to newer ones, and esc closes the field and leaves the chat where it is.
import type { InputRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createMemo, createSignal, on, createEffect, untrack, type Accessor } from "solid-js"
import { itemText, type Item } from "../transcript/transcript"
import type { FooterTheme } from "../chat/theme"

export function FindBar(props: {
  theme: Accessor<FooterTheme>
  items: Accessor<Item[]>
  onReveal: (id: number) => void
  onClose: () => void
  mono?: boolean
}) {
  const [query, setQuery] = createSignal("")
  const [index, setIndex] = createSignal(0)
  // Newest first.
  const matches = createMemo(() => {
    const text = query().trim().toLowerCase()
    if (!text) return []
    return props
      .items()
      .filter((item) => itemText(item).toLowerCase().includes(text))
      .map((item) => item.id)
      .reverse()
  })
  createEffect(on(query, () => setIndex(0), { defer: true }))
  // Only a new query or a step jumps: entries that arrive meanwhile leave the view where it is.
  createEffect(
    on([query, index], () => {
      const id = untrack(matches)[index()]
      if (id !== undefined) props.onReveal(id)
    }),
  )
  const label = () => {
    if (!query().trim()) return ""
    if (matches().length === 0) return "no match"
    return `${index() + 1}/${matches().length}`
  }

  useKeyboard((event) => {
    if (event.defaultPrevented) return
    const ctrl = event.ctrl && !event.meta && !event.shift && !event.super
    const step = (delta: number) => {
      event.preventDefault()
      setIndex((value) => Math.max(0, Math.min(matches().length - 1, value + delta)))
    }
    if (event.name === "escape" || (ctrl && event.name === "c")) {
      event.preventDefault()
      props.onClose()
      return
    }
    if (event.name === "return" || event.name === "up" || (ctrl && event.name === "p")) return step(1)
    if (event.name === "down" || (ctrl && event.name === "n")) return step(-1)
  })

  return (
    // On the prompt's row, a blank one above it.
    <box
      id="mini-find"
      width="100%"
      height={2}
      paddingTop={1}
      flexDirection="row"
      flexShrink={0}
      backgroundColor="transparent"
    >
      <text fg={props.theme().muted} wrapMode="none" flexShrink={0}>
        {"Find "}
      </text>
      <input
        flexGrow={1}
        flexShrink={1}
        focusedBackgroundColor="transparent"
        focusedTextColor={props.theme().formfieldText}
        cursorColor={props.theme().formfieldText}
        placeholder="text in the chat"
        placeholderColor={props.theme().muted}
        onInput={setQuery}
        ref={(input: InputRenderable) => {
          queueMicrotask(() => {
            if (!input.isDestroyed) input.focus()
          })
        }}
      />
      <text fg={props.theme().muted} wrapMode="none" flexShrink={0}>
        {(label() ? `${label()} ${props.mono ? "-" : "·"} ` : "") + "esc"}
      </text>
    </box>
  )
}
