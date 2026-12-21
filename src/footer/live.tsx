/** @jsxImportSource @opentui/solid */
// What is going on right now, at the end of the transcript: running tool calls, and a failed model call that will be tried
// again. Each tool call leaves its result in the transcript when it ends.
import { parseColor, RGBA, type ColorInput } from "@opentui/core"
import { Index, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import stringWidth from "string-width"
import { Locale } from "../base/locale"
import { monoText } from "../chat/mono"
import type { FooterTheme } from "../chat/theme"
import type { LiveStep } from "../chat/types"

const MAX_ROWS = 4

/**
 * The rows to show, at most four and fewer in a short terminal, newest last. A call on its own also shows the end of its
 * output. `gap` is the blank rows the first one will print with, so it is drawn where it will print.
 */
export function liveRows(steps: LiveStep[], height: number, gap = 1) {
  const room = Math.min(MAX_ROWS, Math.floor((height - 8) / 2))
  if (room <= 0 || steps.length === 0) return { steps: [], output: [], hidden: 0, height: 0 }
  const shown = steps.length > room ? steps.slice(-Math.max(1, room - 1)) : steps
  const hidden = room > 1 ? steps.length - shown.length : 0
  const output = steps.length === 1 ? (steps[0]!.output ?? []).slice(-(room - 1) || Infinity) : []
  return { steps: shown, output, hidden, gap, height: shown.length + output.length + (hidden > 0 ? 1 : 0) + gap }
}

export function LiveSteps(props: {
  rows: Accessor<ReturnType<typeof liveRows>>
  width: Accessor<number>
  theme: Accessor<FooterTheme>
  mono: boolean
  color: Accessor<ColorInput>
  // Animations are off: the square stays still.
  still: boolean
}) {
  const [now, setNow] = createSignal(Date.now())
  const going = createMemo(() => props.rows().steps.length > 0)
  createEffect(() => {
    if (!going()) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const plain = (value: string) => (props.mono ? monoText(value) : value)
  // Mono's three dots are wider than the one sign they replace.
  const clip = (value: string, width: number) =>
    stringWidth(value) <= width ? plain(value) : plain(Locale.truncateWidth(value, width - (props.mono ? 2 : 0)))
  const detail = (step: LiveStep) => {
    const seconds = step.started === undefined ? 0 : Math.floor((now() - step.started) / 1000)
    const time = seconds < 1 ? "" : seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    return Locale.truncateWidth(
      [step.detail, time]
        .filter(Boolean)
        .map((value) => ` · ${value}`)
        .join(""),
      props.width() - 2 - Math.min(stringWidth(step.text), 16),
    )
  }

  // The words are OpenCode's, from `routes/session/index.tsx`.
  const retry = (step: LiveStep) => {
    const seconds = Math.max(0, Math.ceil((step.retry!.at - now()) / 1000))
    return [seconds > 0 ? `Retrying in ${seconds}s` : "Retrying", `attempt ${step.retry!.attempt}`, step.text]
      .join(" · ")
      .replaceAll("\n", " ")
  }

  return (
    <Show when={going()}>
      <box
        id="mini-live"
        width="100%"
        height={props.rows().height}
        flexShrink={0}
        flexDirection="column"
        paddingTop={props.rows().gap}
      >
        <Show when={props.rows().hidden > 0}>
          <text fg={props.theme().muted} wrapMode="none" height={1} paddingLeft={2}>
            {plain(`… ${props.rows().hidden} more`)}
          </text>
        </Show>
        <Index each={props.rows().steps}>
          {(step) => (
            <box width="100%" height={1} flexDirection="row" gap={1}>
              <box width={1} flexShrink={0}>
                <Show
                  when={step().retry}
                  fallback={
                    <Switch fallback={<Pulse color={props.color()} still={props.still} mono={props.mono} />}>
                      <Match when={step().state === "failed"}>
                        <text fg={props.theme().error}>{props.mono ? "!" : "✗"}</text>
                      </Match>
                      {/* Reads and searches get no mark, running or not, as they print. */}
                      <Match when={step().quiet}>
                        <text> </text>
                      </Match>
                      <Match when={step().state === "done"}>
                        <text fg={props.theme().muted}>{props.mono ? "*" : "▪"}</text>
                      </Match>
                    </Switch>
                  }
                >
                  <text fg={props.theme().warning}>{props.mono ? "!" : "⚠"}</text>
                </Show>
              </box>
              <Show
                when={step().retry}
                fallback={
                  <text fg={step().quiet ? props.theme().muted : props.theme().text} wrapMode="none">
                    {clip(step().text, props.width() - 2 - stringWidth(detail(step())))}
                    <span style={{ fg: props.theme().muted }}>{plain(detail(step()))}</span>
                  </text>
                }
              >
                <text fg={props.theme().warning} wrapMode="none">
                  {clip(retry(step()), props.width() - 2)}
                </text>
              </Show>
            </box>
          )}
        </Index>
        <Index each={props.rows().output}>
          {(row) => (
            <text fg={props.theme().muted} wrapMode="none" paddingLeft={2} height={1}>
              {clip(row(), props.width() - 2)}
            </text>
          )}
        </Index>
      </box>
    </Show>
  )
}

/**
 * The square beside a running row. It fades slowly between full and half strength, so the row reads as going without
 * drawing the eye; with animations off it stays still.
 */
function Pulse(props: { color: ColorInput; still: boolean; mono: boolean }) {
  const [level, setLevel] = createSignal(1)
  createEffect(() => {
    if (props.still) return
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
  return <text fg={color()}>{props.mono ? "*" : "▪"}</text>
}
