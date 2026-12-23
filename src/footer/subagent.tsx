/** @jsxImportSource @opentui/solid */
// A subagent's transcript, shown in place of the prompt.
import type { ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useTerminalDimensions } from "../base/dimensions"
import "../component/dots"
import { Show, createMemo, createSignal, indexArray } from "solid-js"
import { SPINNER_FRAMES } from "../component/dots"
import { entryBody } from "../transcript/body"
import { EntryContent, separatorRows } from "../transcript/entry"
import type { FooterSubagentDetail, FooterSubagentTab, ScrollbackOptions } from "../chat/types"
import type { MiniTheme } from "../chat/theme"
import { stringWidth } from "../base/width"
import { menuText } from "./menu"

export const SUBAGENT_INSPECTOR_ROWS = 14

/** How a subagent ended, when it is not as it should. */
function ending(status: FooterSubagentTab["status"] | undefined) {
  if (status === "error") return "failed"
  return status === "cancelled" ? "stopped" : ""
}

export function SubagentView(props: {
  active: () => boolean
  theme: () => MiniTheme
  tab: () => FooterSubagentTab | undefined
  index: () => number
  total: () => number
  detail: () => FooterSubagentDetail | undefined
  onCycle: (dir: -1 | 1) => void
  onClose: () => void
  // Formatted interrupt shortcut from the registered keymap binding; the
  // command itself is dispatched through the keymap in `view.tsx`.
  interrupt?: () => string | undefined
  shellOutput?: () => boolean
  mono?: boolean
  agentColor?: ScrollbackOptions["agentColor"]
  markdown?: ScrollbackOptions["markdown"]
}) {
  const dims = useTerminalDimensions()
  const [size, setSize] = createSignal(dims())
  const width = () => size().width
  const compact = () => width() < 56 || size().height < 12
  const theme = createMemo(() => props.theme())
  const footer = createMemo(() => theme().footer)
  const tab = createMemo(() => props.tab())
  const commits = createMemo(() => (props.detail()?.commits ?? []).filter((commit) => !commit.mentioned))
  const scrollbar = createMemo(() => ({
    trackOptions: {
      backgroundColor: footer().surface,
      foregroundColor: footer().line,
    },
    visible: !props.mono,
  }))
  const title = createMemo(() => {
    const current = tab()
    if (!current) {
      return ""
    }

    return current.description || current.title || current.label
  })
  const subtitle = createMemo(() => {
    const current = tab()
    if (!current || title() === current.label) {
      return ""
    }

    return current.label
  })
  const opts = (): ScrollbackOptions => ({
    shellOutput: props.shellOutput?.() ?? true,
    // Less the border, the padding and the scrollbar.
    width: width() - (compact() ? 3 : 8),
    mono: props.mono,
    markdown: props.markdown,
    agentColor: () => props.agentColor?.(tab()?.agent) ?? footer().categorical[0]!,
  })
  const gap = (index: number) => {
    const [above, commit] = [commits()[index - 1], commits()[index]]
    return above && commit ? separatorRows(above, commit, entryBody(commit, opts()), entryBody(above, opts())) : 0
  }
  const rows = indexArray(commits, (commit, index) => (
    <box flexDirection="column" gap={0} flexShrink={0} paddingTop={gap(index)}>
      <EntryContent commit={commit()} theme={theme()} opts={opts()} />
    </box>
  ))
  let scroll: ScrollBoxRenderable | undefined

  const interruptHint = createMemo(() => {
    if (tab()?.status !== "running") return undefined
    return props.interrupt?.()
  })
  const count = () => (props.total() > 1 && props.index() > 0 ? `${props.index()} of ${props.total()}` : "")
  const headerControlsWidth = () =>
    (interruptHint() ? stringWidth(`${interruptHint()} interrupt`) + 1 : 0) + (count() ? stringWidth(count()) + 1 : 0)
  // What comes before the title, with the space after it.
  const lead = () =>
    tab()?.status === "running" ? 2 : ending(tab()?.status) ? stringWidth(ending(tab()?.status)) + 1 : 0
  const headerControls = () => !compact() && stringWidth(title()) + lead() + headerControlsWidth() <= width() - 4
  const titleWidth = () =>
    Math.max(1, width() - (compact() ? 0 : 4) - lead() - (headerControls() ? headerControlsWidth() : 0))

  useKeyboard((event) => {
    if (!props.active()) {
      return
    }

    if (event.name === "escape") {
      event.preventDefault()
      props.onClose()
      return
    }

    if (event.name === "tab" && !event.shift) {
      event.preventDefault()
      props.onCycle(1)
      return
    }

    if (event.name === "up" || event.name === "k") {
      event.preventDefault()
      scroll?.scrollBy(-1)
      return
    }

    if (event.name === "down" || event.name === "j") {
      event.preventDefault()
      scroll?.scrollBy(1)
      return
    }

    if (event.name === "pageup" || event.name === "pagedown") {
      event.preventDefault()
      scroll?.scrollBy(event.name === "pageup" ? -1 : 1, "viewport")
    }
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
      <Show when={tab()}>
        {(current) => (
          <box
            width="100%"
            height={compact() ? 1 : 2}
            paddingBottom={compact() ? 0 : 1}
            flexDirection="row"
            gap={1}
            flexShrink={0}
          >
            <Show when={current().status === "running"}>
              <box flexShrink={0}>
                <spinner
                  frames={props.mono ? ["-", "\\", "|", "/"] : SPINNER_FRAMES}
                  interval={props.mono ? 160 : 80}
                  color={footer().running}
                />
              </box>
            </Show>
            <Show when={ending(current().status)}>
              {(word) => (
                <text fg={word() === "failed" ? footer().error : footer().muted} wrapMode="none" flexShrink={0}>
                  {word()}
                </text>
              )}
            </Show>
            <text fg={footer().text} wrapMode="none" flexGrow={1} flexShrink={1}>
              {menuText(title(), titleWidth(), props.mono)}
              <Show when={subtitle().length > 0 && titleWidth() >= stringWidth(title()) + stringWidth(subtitle()) + 2}>
                <span style={{ fg: footer().muted }}>{"  " + subtitle()}</span>
              </Show>
            </text>
            <Show when={headerControls()}>
              <Show when={interruptHint()}>
                {(hint) => (
                  <text fg={footer().muted} wrapMode="none" flexShrink={0}>
                    {hint()} interrupt
                  </text>
                )}
              </Show>
              <Show when={count()}>
                {(value) => (
                  <text fg={footer().muted} wrapMode="none" flexShrink={0}>
                    {value()}
                  </text>
                )}
              </Show>
            </Show>
          </box>
        )}
      </Show>
      <scrollbox
        width="100%"
        flexGrow={1}
        minHeight={0}
        stickyScroll={true}
        stickyStart="bottom"
        verticalScrollbarOptions={scrollbar()}
        viewportOptions={{ paddingRight: props.mono ? 0 : 1 }}
        ref={(item) => {
          scroll = item
        }}
      >
        <box width="100%" flexDirection="column" gap={0} flexShrink={0}>
          {commits().length > 0 ? (
            rows()
          ) : (
            <text width="100%" fg={footer().muted} wrapMode="word" flexShrink={0}>
              No subagent activity yet
            </text>
          )}
        </box>
      </scrollbox>
      <Show when={!headerControls()}>
        <box width="100%" flexDirection="row" flexWrap="wrap" columnGap={1} flexShrink={0}>
          <text height={1} fg={footer().actionSecondaryText} wrapMode="none" flexShrink={0} onMouseUp={props.onClose}>
            esc back
          </text>
          <Show when={interruptHint()}>
            {(hint) => (
              <text maxWidth="100%" fg={footer().actionSecondaryText} wrapMode="word" flexShrink={0}>
                {hint()} {width() >= stringWidth(hint()) + 10 ? "interrupt" : "stop"}
              </text>
            )}
          </Show>
          <Show when={width() >= 56}>
            <text height={1} fg={footer().muted} wrapMode="none" flexShrink={0}>
              pgup/pgdn scroll
            </text>
            <Show when={props.total() > 1 && props.index() > 0}>
              <text
                height={1}
                fg={footer().actionSecondaryText}
                wrapMode="none"
                flexShrink={0}
                onMouseUp={() => props.onCycle(1)}
              >
                tab next {props.index()}/{props.total()}
              </text>
            </Show>
          </Show>
        </box>
      </Show>
    </box>
  )
}
