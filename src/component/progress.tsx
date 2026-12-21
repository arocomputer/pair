/** @jsxImportSource @opentui/solid */
// OpenCode's animated update screen: with our mark, the step it is on and a glowing line. Pair shows it while OpenCode's
// server restarts after an update.
//
// From OpenCode's `update-preflight.tsx`, so compare with that file when OpenCode changes it. Two things differ: steps
// follow what really happens instead of a timer, and light terminals get readable colours.
import { CliRenderEvents, RGBA, TextAttributes } from "@opentui/core"
import { onAnimationTick, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { setTimeout } from "node:timers/promises"
import { batch, createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show, untrack } from "solid-js"
import { mark } from "../logo"
import { SPINNER_FRAMES } from "./spinner.frames"
import "./spinner.renderable"

const stageFloor = 480
const transitionDuration = 420
const completionHold = 650

type Tone = "accent" | "accentDim" | "muted"
type Header = ReadonlyArray<readonly [text: string, tone: Tone, bold?: boolean]>
type ProgressText = { stages: readonly string[]; running: Header; done: Header; failed: Header }

export const updatingText = (from: string, to: string): ProgressText => ({
  stages: ["Keeping your session safe", "Starting the new background service", "Loading OpenCode"],
  running: [
    ["OpenCode", "muted", true],
    ["is updating from", "muted"],
    [from, "accentDim"],
    ["to", "muted"],
    [to, "accent"],
  ],
  done: [
    ["OpenCode", "muted", true],
    ["updated to", "muted"],
    [to, "accent"],
  ],
  failed: [
    ["OpenCode", "muted", true],
    ["update paused", "muted"],
  ],
})

export type Progress = ReturnType<typeof createProgress>

/** Drives `ProgressView`. Every step stays long enough to be read, and `finish` resolves once "Ready" has been seen. */
export function createProgress(text: ProgressText) {
  const [active, setActive] = createSignal(0)
  const [outcome, setOutcome] = createSignal<"running" | "success" | "failure">("running")
  const [failure, setFailure] = createSignal("")
  const [animating, setAnimating] = createSignal(true)
  const settled = Promise.withResolvers<void>()
  let shownAt = performance.now()
  let steps = Promise.resolve()
  let ending: Promise<void> | undefined
  const waitForStage = async () => {
    const remaining = stageFloor - (performance.now() - shownAt)
    if (remaining > 0) await setTimeout(remaining)
  }
  const advance = (stage: number) =>
    (steps = steps.then(async () => {
      if (stage <= active()) return
      await waitForStage()
      if (outcome() !== "running") return
      setActive(stage)
      shownAt = performance.now()
    }))
  const end = async (next: "success" | "failure", hold: number) => {
    setOutcome(next)
    // Nothing settles when the view is hidden.
    await Promise.race([settled.promise, setTimeout(transitionDuration + 500)])
    setAnimating(false)
    await setTimeout(hold)
  }
  return {
    text,
    active,
    outcome,
    failure,
    animating,
    settle: settled.resolve,
    advance,
    finish: () =>
      (ending ??= advance(text.stages.length - 1)
        .then(waitForStage)
        .then(() => end("success", completionHold))),
    fail(message: string) {
      setFailure(message)
      return (ending ??= end("failure", 250))
    },
    stop: () => setAnimating(false),
  }
}

const hex = (value: string) => RGBA.fromHex(value)
const dark = {
  accent: hex("#a6b8ff"),
  accentBright: hex("#eef1ff"),
  accentDim: hex("#596998"),
  error: hex("#ff8192"),
  muted: hex("#808080"),
  success: hex("#8bd5a5"),
  text: hex("#eeeeee"),
  textDim: hex("#4c4c4c"),
  shadow: RGBA.fromValues(0, 0, 0),
}
const light: typeof dark = {
  accent: hex("#3b54c4"),
  accentBright: hex("#1b2a78"),
  accentDim: hex("#98a5da"),
  error: hex("#c0344a"),
  muted: hex("#757575"),
  success: hex("#2a8249"),
  text: hex("#1f1f1f"),
  textDim: hex("#bdbdbd"),
  shadow: RGBA.fromValues(1, 1, 1),
}

const monogram = mark
const sweepBlend = 8

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const smoothstep = (value: number) => value * value * (3 - 2 * value)
const blend = (from: RGBA, to: RGBA, amount: number) =>
  RGBA.fromValues(
    from.r + (to.r - from.r) * amount,
    from.g + (to.g - from.g) * amount,
    from.b + (to.b - from.b) * amount,
  )

type Cell = { readonly char: string; readonly color: RGBA; readonly bold?: boolean }
const styled = (text: string, color: RGBA, bold?: boolean): Cell[] =>
  Array.from(text).map((char) => ({ char, color, bold }))

type Transition = { from: Cell[]; to: Cell[]; done?: () => void }

function createTransition(render: (transition: Transition, progress: number) => Cell[]) {
  const [state, setState] = createSignal<Transition>()
  const [progress, setProgress] = createSignal(0)
  let elapsed = 0
  return {
    start(from: Cell[], to: Cell[], done?: () => void) {
      elapsed = 0
      setProgress(0)
      setState({ from, to, done })
    },
    tick(deltaTime: number) {
      const transition = state()
      if (!transition) return
      elapsed = Math.min(transitionDuration, elapsed + deltaTime)
      setProgress(elapsed / transitionDuration)
      if (elapsed < transitionDuration) return
      setState(undefined)
      transition.done?.()
    },
    cells: createMemo(() => {
      const transition = state()
      return transition && render(transition, progress())
    }),
    progress,
  }
}

/** Takes four rows. */
export function ProgressView(props: { progress: Progress }) {
  const renderer = useRenderer()
  const term = useTerminalDimensions()
  const [mode, setMode] = createSignal(renderer.themeMode)
  const readMode = () => setMode(renderer.themeMode)
  renderer.on(CliRenderEvents.THEME_MODE, readMode)
  onCleanup(() => renderer.off(CliRenderEvents.THEME_MODE, readMode))
  const colors = createMemo(() => (mode() === "light" ? light : dark))
  const dim = (color: RGBA, brightness: number) => blend(colors().textDim, color, brightness)

  const [position, setPosition] = createSignal(0)
  const [pulse, setPulse] = createSignal(0)
  const headerFade = createTransition((transition, progress) => {
    const entering = progress >= 0.5
    const brightness = smoothstep(entering ? progress * 2 - 1 : 1 - progress * 2)
    return (entering ? transition.to : transition.from).map((cell) => ({ ...cell, color: dim(cell.color, brightness) }))
  })
  const statusSweep = createTransition((transition, progress) => {
    const length = Math.max(transition.from.length, transition.to.length)
    const front = smoothstep(progress) * (length + 2 * sweepBlend) - sweepBlend
    return Array.from({ length }, (_, index) => {
      const passed = clamp((front - index) / sweepBlend)
      const cell = (passed >= 0.5 ? transition.to[index] : transition.from[index]) ?? {
        char: " ",
        color: colors().text,
      }
      return { ...cell, color: dim(cell.color, smoothstep(Math.abs(passed * 2 - 1))) }
    })
  })

  const text = props.progress.text
  const outcome = props.progress.outcome
  const phrase = (header: Header) =>
    header.flatMap(([value, tone, bold], index) => [
      ...(index > 0 ? styled(" ", colors().muted) : []),
      ...styled(value, colors()[tone], bold),
    ])
  const header = () =>
    phrase(outcome() === "success" ? text.done : outcome() === "failure" ? text.failed : text.running)
  const status = () => {
    if (outcome() === "success") return [...styled("✓", colors().success), ...styled(" Ready", colors().text)]
    if (outcome() === "failure")
      return [...styled("!", colors().error), ...styled(` ${props.progress.failure()}`, colors().text)]
    return styled(text.stages[props.progress.active()]!, colors().text)
  }

  createEffect(
    on(
      props.progress.active,
      (stage, previous) => {
        if (outcome() !== "running") return
        statusSweep.start(
          styled(text.stages[previous ?? 0]!, colors().text),
          styled(text.stages[stage]!, colors().text),
        )
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      outcome,
      () => {
        const visible =
          untrack(statusSweep.cells) ?? styled(text.stages[untrack(props.progress.active)]!, untrack(colors).text)
        headerFade.start(phrase(text.running), untrack(header))
        // The spinner leaves as this starts, so the old text keeps its place.
        statusSweep.start([...styled("  ", untrack(colors).text), ...visible], untrack(status), props.progress.settle)
      },
      { defer: true },
    ),
  )

  const ink = createMemo(() =>
    outcome() === "success"
      ? blend(colors().muted, colors().accent, smoothstep(headerFade.progress()))
      : colors().muted,
  )
  const rail = createMemo(() => {
    const width = Math.max(0, Math.min(30, term().width - 39))
    const filled = Math.round(position() * width)
    const glow = 6
    const center = pulse() * Math.max(1, filled + glow * 2) - glow
    const success = outcome() === "success"
    return Array.from({ length: width }, (_, index): Cell => {
      const color =
        index >= filled
          ? colors().muted
          : blend(colors().accentDim, colors().accentBright, clamp(1 - Math.abs(index - center) / glow) ** 2)
      return {
        char: success || index < filled ? "━" : "·",
        color: success ? blend(color, colors().accent, smoothstep(headerFade.progress())) : color,
      }
    })
  })

  let velocity = 0
  onAnimationTick(
    () => (props.progress.animating() ? 60 : undefined),
    (deltaTime) => {
      const elapsed = Math.min(0.032, deltaTime / 1_000)
      const stiffness = 110
      const target = outcome() === "success" ? 1 : (props.progress.active() + 1) / text.stages.length
      velocity += (stiffness * (target - position()) - 2 * Math.sqrt(stiffness) * velocity) * elapsed
      batch(() => {
        setPosition((value) => clamp(value + velocity * elapsed))
        setPulse((value) => (value + deltaTime / 900) % 1)
        headerFade.tick(deltaTime)
        statusSweep.tick(deltaTime)
      })
    },
  )

  return (
    <box width="100%" height={4} flexShrink={0} flexDirection="row" gap={1} paddingLeft={1}>
      <box flexDirection="column" flexShrink={0}>
        <For each={monogram}>
          {(line) => (
            <box flexDirection="row">
              <For each={Array.from(line)}>
                {(char) => (
                  <text
                    fg={ink()}
                    bg={char === "_" ? blend(colors().shadow, ink(), 0.25) : undefined}
                    selectable={false}
                  >
                    {char === "_" ? " " : char}
                  </text>
                )}
              </For>
            </box>
          )}
        </For>
      </box>
      <box flexDirection="column" flexGrow={1} overflow="hidden">
        <CellLine cells={headerFade.cells() ?? header()} />
        <box flexDirection="row" gap={1}>
          <Show when={outcome() === "running"}>
            <spinner frames={SPINNER_FRAMES} interval={80} color={colors().accent} />
          </Show>
          <CellLine cells={statusSweep.cells() ?? status()} />
        </box>
        <box flexDirection="row" gap={1}>
          <CellLine cells={rail()} />
          <text fg={colors().muted}>
            {outcome() === "success" ? text.stages.length : props.progress.active() + 1}/{text.stages.length}
          </text>
        </box>
      </box>
    </box>
  )
}

function CellLine(props: { cells: ReadonlyArray<Cell> }) {
  return (
    <text truncate>
      <Index each={props.cells}>
        {(cell) => (
          <span style={{ fg: cell().color, attributes: cell().bold ? TextAttributes.BOLD : TextAttributes.NONE }}>
            {cell().char}
          </span>
        )}
      </Index>
    </text>
  )
}
