/** @jsxImportSource @opentui/solid */
// What the model thought, ran or changed, opened in full in place of the prompt: every command of a group with all it
// printed, or the whole diffs of a script. One at a time, newest first.
import type { ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { Index, Show, createMemo, createSignal } from "solid-js"
import { useTerminalDimensions } from "../base/dimensions"
import { EntryContent } from "../transcript/entry"
import type { StreamCommit } from "../chat/types"
import type { MiniTheme } from "../chat/theme"

export function OutputView(props: {
  active: () => boolean
  theme: () => MiniTheme
  // The entries it shows, one below the other.
  commits: () => StreamCommit[]
  // 1 is the newest.
  index: () => number
  total: () => number
  onCycle: (dir: -1 | 1) => void
  onClose: () => void
  mono?: boolean
}) {
  const dims = useTerminalDimensions()
  const [size, setSize] = createSignal(dims())
  const compact = () => size().width < 56 || size().height < 12
  const footer = createMemo(() => props.theme().footer)
  let scroll: ScrollBoxRenderable | undefined

  useKeyboard((event) => {
    if (!props.active()) return
    const move = (run: () => void) => {
      event.preventDefault()
      run()
    }
    if (event.name === "escape") return move(props.onClose)
    if (event.name === "tab") return move(() => props.onCycle(event.shift ? -1 : 1))
    if (event.name === "up" || event.name === "k") return move(() => scroll?.scrollBy(-1))
    if (event.name === "down" || event.name === "j") return move(() => scroll?.scrollBy(1))
    if (event.name === "pageup" || event.name === "pagedown")
      return move(() => scroll?.scrollBy(event.name === "pageup" ? -1 : 1, "viewport"))
  })

  return (
    <box
      width="100%"
      height="100%"
      minHeight={0}
      flexDirection="column"
      backgroundColor={footer().surface}
      paddingTop={compact() ? 0 : 1}
      paddingLeft={compact() ? 0 : 1}
      paddingRight={compact() ? 0 : 3}
      paddingBottom={compact() ? 0 : 1}
      onSizeChange={function () {
        setSize({ width: this.width, height: this.height })
      }}
    >
      <scrollbox
        width="100%"
        flexGrow={1}
        minHeight={0}
        verticalScrollbarOptions={{
          trackOptions: { backgroundColor: footer().surface, foregroundColor: footer().line },
          visible: !props.mono,
        }}
        viewportOptions={{ paddingRight: props.mono ? 0 : 1 }}
        ref={(item) => {
          scroll = item
        }}
      >
        <Index each={props.commits()}>
          {(commit, index) => (
            <box width="100%" flexShrink={0} paddingTop={index > 0 ? 1 : 0}>
              <EntryContent
                commit={commit()}
                theme={props.theme()}
                opts={{ shellOutput: true, width: size().width - (compact() ? 3 : 8), mono: props.mono }}
              />
            </box>
          )}
        </Index>
      </scrollbox>
      <box width="100%" flexDirection="row" columnGap={1} flexShrink={0} paddingTop={compact() ? 0 : 1}>
        <text height={1} fg={footer().actionSecondaryText} wrapMode="none" flexShrink={0} onMouseUp={props.onClose}>
          esc back
        </text>
        <Show when={props.total() > 1}>
          <text
            height={1}
            fg={footer().actionSecondaryText}
            wrapMode="none"
            flexShrink={0}
            onMouseUp={() => props.onCycle(1)}
          >
            tab older {props.index()}/{props.total()}
          </text>
        </Show>
        <Show when={!compact()}>
          <text height={1} fg={footer().muted} wrapMode="none" flexShrink={0}>
            ↑↓ scroll
          </text>
        </Show>
      </box>
    </box>
  )
}
