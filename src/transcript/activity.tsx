/** @jsxImportSource @opentui/solid */
// Draw an activity's rows: above the prompt while it goes on, and in the chat once it is over.
import { MouseButton, type ColorInput, type MouseEvent } from "@opentui/core"
import { Index, Show, createSignal } from "solid-js"
import { monoText } from "../chat/mono"
import type { Row, Span } from "../chat/activity"
import type { MiniTheme } from "../chat/theme"

/** The line that ties a command's rows to the words of its group, by `Row.arm`. */
export const ARMS = { last: "└ ", next: "├ ", pass: "│ " }
export const MONO_ARMS = { last: "+ ", next: "+ ", pass: "| " }

/** Spans of one row in the theme's colours. `lit` is under the pointer: its muted text takes the colour of text. */
export function Spans(props: {
  spans: Span[]
  theme: MiniTheme["block"]
  mono?: boolean
  lit?: boolean
  error: ColorInput
}) {
  const color = (span: Span) =>
    span.tone === "error" ? props.error : span.tone === "text" || props.lit ? props.theme.text : props.theme.muted
  return (
    <Index each={props.spans}>
      {(span) => (
        <span style={{ fg: color(span()), bold: span().bold }}>{props.mono ? monoText(span().text) : span().text}</span>
      )}
    </Index>
  )
}

/**
 * The rows as they are given. Each is only as wide as its text, so with `onToggle` the pointer has to be on the words
 * themselves. Once `open`, only the first row takes it.
 */
export function ActivityView(props: {
  rows: Row[]
  theme: MiniTheme
  mono?: boolean
  open?: boolean
  onToggle?: () => void
}) {
  const [lit, setLit] = createSignal(false)
  // OpenTUI calls every press on text a drag, so a click is letting go of the same character. Selecting text is not one.
  let pressed: { x: number; y: number } | undefined
  const press = (event: MouseEvent) => {
    pressed = event.button === MouseButton.LEFT ? { x: event.x, y: event.y } : undefined
  }
  const click = (event: MouseEvent) => {
    if (pressed?.x === event.x && pressed.y === event.y) props.onToggle?.()
    pressed = undefined
  }
  // Every handler is named each time, as one that is only left out stays on.
  const mouse = (index: number) => {
    const on = props.onToggle && (index === 0 || !props.open)
    return {
      onMouseOver: on ? () => setLit(true) : undefined,
      onMouseOut: on ? () => setLit(false) : undefined,
      onMouseDown: on ? press : undefined,
      onMouseUp: on ? click : undefined,
    }
  }
  return (
    <box width="100%" flexDirection="column">
      <Index each={props.rows}>
        {(row, index) => (
          <box
            width="100%"
            height={row().wrap ? undefined : 1}
            flexShrink={0}
            flexDirection="row"
            paddingLeft={row().indent}
          >
            <text flexShrink={1} wrapMode={row().wrap ? "word" : "none"} {...mouse(index)}>
              <Show when={row().arm}>
                {(arm) => <span style={{ fg: props.theme.block.muted }}>{(props.mono ? MONO_ARMS : ARMS)[arm()]}</span>}
              </Show>
              <Spans
                spans={row().spans}
                theme={props.theme.block}
                error={props.theme.entry.error.body}
                mono={props.mono}
                lit={lit() && (index === 0 || !props.open)}
              />
            </text>
          </box>
        )}
      </Index>
    </box>
  )
}
