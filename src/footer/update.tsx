/** @jsxImportSource @opentui/solid */
// The update box that `/update` opens, with the wording and buttons of OpenCode's `dialog-update.tsx`.
import { parseColor, TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, type Accessor } from "solid-js"
import { ProgressView } from "../component/progress"
import { ShimmerText } from "../component/shimmer"
import { Spinner } from "../component/spinner"
import { SPINNER_FRAMES } from "../component/dots"
import type { FooterTheme } from "../chat/theme"
import type { Update } from "../chat/update"

const SPINNER = { frames: SPINNER_FRAMES, interval: 80 }

export function UpdateBox(props: {
  theme: Accessor<FooterTheme>
  update: Update
  mono: boolean
  animations?: boolean
  onClose: () => void
  onExit: () => void
  onRows: (rows: number) => void
}) {
  const [active, setActive] = createSignal(0)
  const animated = () => !props.mono && props.animations !== false
  const state = createMemo(() => props.update.state() ?? { type: "current" as const })
  const title = () => {
    const type = state().type
    if (type === "installing" || type === "restarting") return "Updating OpenCode"
    return type === "available" || type === "failed" ? "Update available" : "Update"
  }
  const working = () => {
    const current = state()
    if (current.type === "checking") return "Checking for updates…"
    if (current.type === "installing") return `Installing OpenCode ${current.version}…`
    if (current.type === "restarting" && !animated()) return "Restarting background server…"
  }
  const progress = () => {
    const current = state()
    return current.type === "restarting" && animated() ? current.progress : undefined
  }
  const message = () => {
    const current = state()
    if (current.type === "available")
      return "An update is available. After installing, you'll be prompted to restart OpenCode."
    if (current.type === "installed")
      return props.update.restarts
        ? "Update successful! Restart the background server to use the new version. Your chat stays open."
        : "Update successful! Restart closes Pair, then run pair to use the new version."
    if (current.type === "current") return "OpenCode is already up to date."
    if (current.type === "unavailable" || current.type === "failed") return current.message
  }
  const buttons = createMemo(() => {
    const type = state().type
    if (type === "installing" || type === "restarting") return []
    const skip = {
      label: "Skip",
      run() {
        props.update.skip()
        props.onClose()
      },
    }
    if (type === "available") return [skip, { label: "Update", run: () => void props.update.install() }]
    if (type === "installed")
      return [
        skip,
        { label: "Restart", run: () => (props.update.restarts ? void props.update.restart() : props.onExit()) },
      ]
    return [skip]
  })
  createEffect(() => setActive(buttons().length - 1))

  useKeyboard((event) => {
    if (event.defaultPrevented) return
    const name = event.name.toLowerCase()
    const step = name === "left" || (name === "tab" && event.shift) ? -1 : name === "right" || name === "tab" ? 1 : 0
    const close = name === "escape" || (event.ctrl && name === "c")
    if (!step && !close && name !== "return") return
    event.preventDefault()
    if (close) return props.onClose()
    if (step) return void setActive((value) => (value + step + buttons().length) % Math.max(1, buttons().length))
    buttons()[active()]?.run()
  })

  return (
    <box
      width="100%"
      flexShrink={0}
      flexDirection="column"
      gap={1}
      paddingLeft={props.mono ? 0 : 2}
      paddingRight={props.mono ? 0 : 2}
      onSizeChange={function () {
        props.onRows(this.height)
      }}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme().text} attributes={TextAttributes.BOLD}>
          {title()}
        </text>
        <text fg={props.theme().muted} flexShrink={0}>
          esc
        </text>
      </box>
      <Switch>
        <Match when={progress()}>{(progress) => <ProgressView progress={progress()} />}</Match>
        <Match when={working()}>
          {(text) => (
            <box flexDirection="row" gap={1}>
              <Show
                when={animated()}
                fallback={<text fg={props.theme().muted}>{`${props.mono ? "..." : "⋯"} ${text()}`}</text>}
              >
                <Spinner animation={SPINNER} color={props.theme().muted} />
                <ShimmerText fg={props.theme().muted} shimmer={parseColor(props.theme().text)}>
                  {text()}
                </ShimmerText>
              </Show>
            </box>
          )}
        </Match>
        <Match when={message()}>
          {(text) => (
            <text fg={state().type === "failed" ? props.theme().error : props.theme().muted} wrapMode="word">
              {text()}
            </text>
          )}
        </Match>
      </Switch>
      <Show when={buttons().length > 0}>
        <box flexDirection="row" justifyContent="flex-end">
          <For each={buttons()}>
            {(button, index) => (
              <box
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={active() === index() ? props.theme().actionFocusedBg : undefined}
              >
                <text
                  fg={active() === index() ? props.theme().actionFocusedText : props.theme().muted}
                  attributes={active() === index() && props.mono ? TextAttributes.INVERSE : undefined}
                >
                  {button.label}
                </text>
              </box>
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}
