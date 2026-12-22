/** @jsxImportSource @opentui/solid */
// The update box that `/update` opens, with the buttons and most of the wording of OpenCode's `dialog-update.tsx`. It
// lists Mini as well, and has the line at the left of OpenCode's `toast.tsx`.
import { parseColor, TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, type Accessor } from "solid-js"
import { ProgressView } from "../component/progress"
import { ShimmerText } from "../component/shimmer"
import { Spinner } from "../component/spinner"
import { SPINNER_FRAMES } from "../component/dots"
import { EmptyBorder } from "../ui/border"
import type { FooterTheme } from "../chat/theme"
import type { Prompt } from "../chat/types"
import type { Update } from "../chat/update"

const SPINNER = { frames: SPINNER_FRAMES, interval: 80 }

export function UpdateBox(props: {
  theme: Accessor<FooterTheme>
  update: Update
  mono: boolean
  animations?: boolean
  /** A reply is being written, which a restart would cut off. */
  busy: () => boolean
  /** The prompt being written, which a restarted Mini opens again. */
  draft: () => Prompt
  onClose: () => void
  onRows: (rows: number) => void
}) {
  const [active, setActive] = createSignal(0)
  const animated = () => !props.mono && props.animations !== false
  const state = createMemo(() => props.update.state() ?? { type: "current" as const })
  const releases = () => {
    const current = state()
    return current.type === "available" ? current.releases : []
  }
  const title = () => {
    const current = state()
    if (current.type === "installing") return `Updating ${current.release.program}`
    if (current.type === "restarting") return "Updating OpenCode"
    if (current.type === "failed") return "Update failed"
    return current.type === "available" ? "Update available" : "Update"
  }
  const working = () => {
    const current = state()
    if (current.type === "checking") return "Checking for updates…"
    if (current.type === "installing") return `Installing ${current.release.program} ${current.release.to}…`
    if (current.type === "restarting" && !animated()) return "Restarting background server…"
  }
  const progress = () => {
    const current = state()
    return current.type === "restarting" && animated() ? current.progress : undefined
  }
  const message = () => {
    const current = state()
    if (current.type === "available") return "Your chat stays open. You choose when to restart."
    if (current.type === "installed")
      return props.busy()
        ? "Update successful! You can restart when this reply is finished."
        : "Update successful! Restart to use it. Your chat stays open."
    if (current.type === "current")
      return props.update.remote
        ? "Mini is up to date. This server is updated where it runs."
        : "Mini and OpenCode are up to date."
    if (current.type === "failed") return current.message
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
    if (type === "installed" && !props.busy())
      return [skip, { label: "Restart", run: () => void props.update.restart(props.draft()) }]
    return [{ label: "Close", run: props.onClose }]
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
      border={["left"]}
      borderColor={props.theme().link}
      customBorderChars={{ ...EmptyBorder, vertical: props.mono ? "|" : "┃" }}
      paddingLeft={1}
      paddingRight={2}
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
      <Show when={releases().length > 0}>
        <box flexDirection="column">
          <For each={releases()}>
            {(release) => (
              <text fg={props.theme().muted} wrapMode="none">
                <span style={{ fg: props.theme().text }}>{release.program.padEnd(10)}</span>
                {release.from} {props.mono ? "->" : "→"} <span style={{ fg: props.theme().text }}>{release.to}</span>
                {release.installed ? " installed" : ""}
              </text>
            )}
          </For>
        </box>
      </Show>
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
