/** @jsxImportSource @opentui/solid */
// What is going on right now, at the end of the transcript: what the model thinks, looks at or runs, tool calls that
// change something, and a failed model call that will be tried again. Each leaves its result in the transcript.
import type { ColorInput } from "@opentui/core"
import { Index, Show, type Accessor } from "solid-js"
import stringWidth from "string-width"
import { Locale } from "../base/locale"
import { activityRows, seconds, type Row } from "../chat/activity"
import { monoText } from "../chat/mono"
import type { MiniTheme } from "../chat/theme"
import type { Activity, LiveStep } from "../chat/types"
import { Pulse } from "../component/pulse"
import { ActivityView } from "../transcript/activity"

const MAX_STEPS = 4

export type LiveRows = {
  /** What the activity takes, drawn as it will print. */
  activity: Row[]
  steps: LiveStep[]
  hidden: number
  gap: number
  height: number
}

/**
 * The rows to show, fewer in a short terminal. `gap` is the blank rows the first one will print with, so it is drawn
 * where it will print.
 */
export function liveRows(input: {
  activity?: Activity
  steps: LiveStep[]
  /** Rows of the terminal. */
  height: number
  width: number
  now: number
  gap: number
  open?: boolean
  expand?: string
}): LiveRows {
  const free = input.height - 8
  const room = Math.min(MAX_STEPS, Math.floor(free / 2))
  if (room <= 0 || (!input.activity && input.steps.length === 0))
    return { activity: [], steps: [], hidden: 0, gap: 0, height: 0 }
  const steps = input.steps.length > room ? input.steps.slice(-Math.max(1, room - 1)) : input.steps
  const hidden = room > 1 ? input.steps.length - steps.length : 0
  const all = input.activity ? activityRows(input.activity, input) : []
  const most = Math.max(1, Math.floor((free * 2) / 3) - steps.length)
  // Cut from the middle: the first row says what it is, the last ones what is new.
  const activity = input.open || all.length <= most ? all : [all[0]!, ...all.slice(all.length - most + 1)]
  const between = activity.length > 0 && steps.length > 0 ? 1 : 0
  const height = input.gap + activity.length + between + steps.length + (hidden > 0 ? 1 : 0)
  return { activity, steps, hidden, gap: input.gap, height }
}

export function LiveView(props: {
  rows: Accessor<LiveRows>
  width: Accessor<number>
  now: Accessor<number>
  theme: Accessor<MiniTheme>
  mono: boolean
  color: Accessor<ColorInput>
  // Animations are off: the marks stay still.
  still: boolean
  open?: boolean
  onToggle?: () => void
}) {
  const theme = () => props.theme().footer
  const plain = (value: string) => (props.mono ? monoText(value) : value)
  // Mono's three dots are wider than the one sign they replace.
  const clip = (value: string, width: number) =>
    stringWidth(value) <= width ? plain(value) : plain(Locale.truncateWidth(value, width - (props.mono ? 2 : 0)))
  const time = (step: LiveStep) => {
    const ms = step.started === undefined ? 0 : props.now() - step.started
    return ms < 1000 ? "" : seconds(ms)
  }
  const verb = (step: LiveStep) => (step.verb ? step.verb + (step.text ? " " : "") : "")
  const detail = (step: LiveStep) => (step.detail ? ` · ${step.detail}` : "") + (time(step) ? " · " : "")

  // The words are OpenCode's, from `routes/session/index.tsx`.
  const retry = (step: LiveStep) => {
    const left = Math.max(0, Math.ceil((step.retry!.at - props.now()) / 1000))
    return [left > 0 ? `Retrying in ${left}s` : "Retrying", `attempt ${step.retry!.attempt}`, step.text]
      .join(" · ")
      .replaceAll("\n", " ")
  }

  return (
    <Show when={props.rows().height > 0}>
      <box
        id="mini-live"
        width="100%"
        height={props.open ? undefined : props.rows().height}
        flexShrink={0}
        flexDirection="column"
        paddingTop={props.rows().gap}
      >
        <Show when={props.rows().activity.length > 0}>
          <ActivityView
            rows={props.rows().activity}
            theme={props.theme()}
            mono={props.mono}
            color={props.color()}
            still={props.still}
            open={props.open}
            onToggle={props.onToggle}
          />
          <Show when={props.rows().steps.length > 0}>
            <box height={1} flexShrink={0} />
          </Show>
        </Show>
        <Show when={props.rows().hidden > 0}>
          <text fg={theme().muted} wrapMode="none" height={1} paddingLeft={2}>
            {plain(`… ${props.rows().hidden} more`)}
          </text>
        </Show>
        <Index each={props.rows().steps}>
          {(step) => (
            <box width="100%" height={1} flexDirection="row" gap={1}>
              <box width={1} flexShrink={0}>
                <Show
                  when={step().retry}
                  fallback={<Pulse mark={props.mono ? "*" : "▪"} color={props.color()} still={props.still} />}
                >
                  <text fg={theme().warning}>{props.mono ? "!" : "⚠"}</text>
                </Show>
              </box>
              <Show
                when={step().retry}
                fallback={
                  <text fg={theme().text} wrapMode="none">
                    <span style={{ fg: theme().muted }}>{verb(step())}</span>
                    {clip(step().text, props.width() - 2 - stringWidth(verb(step()) + detail(step()) + time(step())))}
                    <span style={{ fg: theme().muted }}>{plain(detail(step()))}</span>
                    <span style={{ fg: theme().muted, bold: true }}>{time(step())}</span>
                  </text>
                }
              >
                <text fg={theme().warning} wrapMode="none">
                  {clip(retry(step()), props.width() - 2)}
                </text>
              </Show>
            </box>
          )}
        </Index>
      </box>
    </Show>
  )
}
