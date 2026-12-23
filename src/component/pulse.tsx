/** @jsxImportSource @opentui/solid */
// The mark beside a row that is going on.
import { parseColor, RGBA, type ColorInput } from "@opentui/core"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"

/**
 * It fades slowly between full and half strength, so the row reads as going without drawing the eye. With animations off
 * it stays still.
 */
export function Pulse(props: { mark: string; color: ColorInput; still: boolean }) {
  const [level, setLevel] = createSignal(1)
  createEffect(() => {
    if (props.still) return setLevel(1)
    const start = performance.now()
    const timer = setInterval(
      () => setLevel(0.75 + 0.25 * Math.cos(((performance.now() - start) / 2000) * 2 * Math.PI)),
      120,
    )
    onCleanup(() => clearInterval(timer))
  })
  const color = createMemo(() => {
    const color = RGBA.clone(parseColor(props.color))
    color.a *= level()
    return color
  })
  return (
    <text fg={color()} flexShrink={0}>
      {props.mark}
    </text>
  )
}
