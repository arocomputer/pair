/** @jsxImportSource @opentui/solid */
// A diff. Long ones are split so they never stall the terminal.
import {
  BoxRenderable,
  CodeRenderable,
  DiffRenderable,
  getTreeSitterClient,
  type ColorInput,
  type DiffGutterOptions,
  type OnHighlightCallback,
  type Renderable,
  type ScrollBoxRenderable,
  type SimpleHighlight,
} from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { useRenderer } from "@opentui/solid"
import { batch, createMemo, createSignal, For, onCleanup, Show, splitProps } from "solid-js"
import { drawControls, splitAddedPatch, splitPatchHunks, type AddedPatchChunk } from "../base/diff"

export interface PatchDiffRef {
  readonly hunks: () => readonly (DiffRenderable | BoxRenderable)[]
}

// Smaller patches render fine as a single DiffRenderable; only split files large enough to stall Mini.
const VIRTUAL_MIN_LINES = 3000
const VIRTUAL_CHUNK_LINES = 128

type Props = Omit<JSX.IntrinsicElements["diff"], "diff" | "lineNumberBg" | "ref"> & {
  diff: string
  hunkFg: ColorInput
  lineNumberBg: ColorInput
  ref?: (value: PatchDiffRef) => void
  scroll?: () => ScrollBoxRenderable | undefined
  /** Extra gutter columns before the line numbers, painted in each row's color. */
  gutterPadding?: number
}

export function PatchDiff(props: Props) {
  const [local, diffProps] = splitProps(props, ["diff", "hunkFg", "lineNumberBg", "ref", "scroll", "gutterPadding"])
  const patch = createMemo(() => drawControls(local.diff))
  const hunks = createMemo(() => splitPatchHunks(patch()))
  const chunks = createMemo(() => {
    if (!local.scroll) return
    const result = splitAddedPatch(patch(), VIRTUAL_CHUNK_LINES)
    return result && lineCount(result) > VIRTUAL_MIN_LINES ? result : undefined
  })
  // Hunks, virtual chunks and split sides each have their own gutter; give them all one width so the code lines up.
  const gutter = createMemo((): DiffGutterOptions => {
    const items = chunks()
    const paddingLeft = 1 + (local.gutterPadding ?? 0)
    if (items) return { paddingLeft, minDigits: String(lineCount(items)).length }
    const last = [...patch().matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].flatMap((match) => [
      Number(match[1]) + Number(match[2] ?? 1) - 1,
      Number(match[3]) + Number(match[4] ?? 1) - 1,
    ])
    return { paddingLeft, minDigits: String(Math.max(1, ...last)).length }
  })
  const nodes = new Map<number, DiffRenderable>()
  let virtualRoot: BoxRenderable | undefined
  local.ref?.({
    hunks: () => {
      if (chunks()) return virtualRoot && !virtualRoot.isDestroyed ? [virtualRoot] : []
      return [...nodes.entries()]
        .sort(([left], [right]) => left - right)
        .map(([, node]) => node)
        .filter((node) => !node.isDestroyed)
    },
  })
  const register = (index: number, node: DiffRenderable) => {
    nodes.set(index, node)
    onCleanup(() => nodes.delete(index))
  }

  return (
    <Show
      when={chunks()}
      fallback={
        <For each={hunks()}>
          {(hunk, index) => (
            <>
              <Show when={index() > 0}>
                <box width="100%" height={1} backgroundColor={local.lineNumberBg}>
                  <text fg={local.hunkFg} bg={local.lineNumberBg}>
                    {` ${hunk.header ?? ""}`}
                  </text>
                </box>
              </Show>
              <diff
                {...diffProps}
                ref={(node: DiffRenderable) => {
                  register(index(), node)
                  onHighlight(node, sideHighlights(hunk.patch))
                }}
                diff={hunk.patch}
                minHeight={hunk.rows}
                lineNumberBg={local.lineNumberBg}
                gutter={gutter()}
              />
            </>
          )}
        </For>
      }
    >
      {(items) => (
        <VirtualAddedPatch
          chunks={items()}
          scroll={local.scroll!}
          diffProps={diffProps}
          lineNumberBg={local.lineNumberBg}
          gutter={gutter()}
          register={register}
          registerRoot={(root) => (virtualRoot = root)}
        />
      )}
    </Show>
  )
}

// Chunks render without wrapping so each one is exactly `rows` tall. Offscreen chunks become fixed-height
// placeholders, and the chunks overlapping the viewport (plus one on each side) follow from the scroll offset.
function VirtualAddedPatch(props: {
  chunks: readonly AddedPatchChunk[]
  scroll: () => ScrollBoxRenderable | undefined
  diffProps: Omit<JSX.IntrinsicElements["diff"], "diff" | "lineNumberBg" | "ref">
  lineNumberBg: ColorInput
  gutter: DiffGutterOptions
  register: (index: number, node: DiffRenderable) => void
  registerRoot: (root: BoxRenderable) => void
}) {
  const renderer = useRenderer()
  const [first, setFirst] = createSignal(0)
  const [last, setLast] = createSignal(0)
  // A chunk is not valid source on its own (a slice of a JSON object parses as an error), so highlight
  // the whole file once and give each chunk its slice of the result.
  const contents = createMemo(() => props.chunks.map((chunk) => chunk.lines.map((line) => line.slice(1)).join("\n")))
  const offsets = createMemo(() =>
    contents().map((_, index, all) => all.slice(0, index).reduce((sum, content) => sum + content.length + 1, 0)),
  )
  const fileHighlights = createMemo(() => {
    const filetype = props.diffProps.filetype
    if (!filetype) return
    return (
      getTreeSitterClient()
        .highlightOnce(contents().join("\n"), filetype)
        .then((result) => result.highlights)
        // Rejects when the renderer tears down the client mid-parse; chunks then keep their own highlights.
        .catch(() => undefined)
    )
  })
  const chunkHighlights =
    (index: number): OnHighlightCallback =>
    async () => {
      const all = await fileHighlights()
      if (!all) return
      const start = offsets()[index]
      const end = start + contents()[index].length
      return all.flatMap((highlight): SimpleHighlight[] =>
        highlight[0] < end && highlight[1] > start
          ? [[Math.max(highlight[0], start) - start, Math.min(highlight[1], end) - start, highlight[2], highlight[3]]]
          : [],
      )
    }

  return (
    <box
      width="100%"
      ref={(root: BoxRenderable) => {
        props.registerRoot(root)
        root.onLifecyclePass = () => {
          const scroll = props.scroll()
          if (!scroll) return
          // ScrollBox's scroll position is not a Solid signal; observe it during the render pass.
          const top = scroll.scrollTop - (root.y - scroll.content.y)
          batch(() => {
            setFirst(Math.floor(top / VIRTUAL_CHUNK_LINES))
            setLast(Math.floor((top + scroll.viewport.height) / VIRTUAL_CHUNK_LINES))
          })
        }
        renderer.registerLifecyclePass(root)
        onCleanup(() => renderer.unregisterLifecyclePass(root))
      }}
    >
      <For each={props.chunks}>
        {(chunk, index) => (
          <Show when={index() >= first() - 1 && index() <= last() + 1} fallback={<box height={chunk.rows} />}>
            <diff
              {...props.diffProps}
              ref={(node: DiffRenderable) => {
                props.register(index(), node)
                onHighlight(node, chunkHighlights(index()))
              }}
              diff={chunk.patch}
              wrapMode="none"
              height={chunk.rows}
              lineNumberBg={props.lineNumberBg}
              gutter={props.gutter}
            />
          </Show>
        )}
      </For>
    </box>
  )
}

function onHighlight(node: DiffRenderable, callback: OnHighlightCallback) {
  // DiffRenderable creates its CodeRenderable after ref runs; setting onHighlight re-highlights.
  queueMicrotask(() => {
    const code = findCode(node)
    if (code) code.onHighlight = callback
  })
}

function findCode(node: Renderable): CodeRenderable | undefined {
  if (node instanceof CodeRenderable) return node
  return node.getChildren().reduce<CodeRenderable | undefined>((found, child) => found ?? findCode(child), undefined)
}

function lineCount(chunks: readonly AddedPatchChunk[]) {
  return chunks.reduce((count, chunk) => count + chunk.rows, 0)
}

/**
 * Highlights the old and the new side of a hunk each on its own. OpenTUI highlights the rows as one text, where a quote
 * or code block that one side opens would colour the other side's rows too.
 */
function sideHighlights(patch: string): OnHighlightCallback {
  return async (_, { content, filetype }) => {
    const rows = patch
      .slice(patch.search(/^@@/m))
      .replace(/\n$/, "")
      .split("\n")
      .slice(1)
      .filter((row) => !row.startsWith("\\"))
    // One side has all rows, so they are one text.
    if (!rows.some((row) => row.startsWith("+")) || !rows.some((row) => row.startsWith("-"))) return
    if (rows.map((row) => row.slice(1)).join("\n") !== content) return
    const side = async (other: string, owns: (row: string) => boolean) => {
      let [from, to] = [0, 0]
      const lines: Array<{ from: number; to: number; size: number; own: boolean }> = []
      for (const row of rows) {
        const size = row.slice(1).length
        if (!row.startsWith(other)) {
          lines.push({ from, to, size, own: owns(row) })
          from += size + 1
        }
        to += size + 1
      }
      const text = lines.map((line) => content.slice(line.to, line.to + line.size)).join("\n")
      const result = await getTreeSitterClient().highlightOnce(text, filetype)
      const own = lines.filter((line) => line.own)
      return (result.highlights ?? []).flatMap(([start, end, ...rest]) =>
        own.flatMap((line): SimpleHighlight[] => {
          const [first, last] = [Math.max(start, line.from), Math.min(end, line.from + line.size)]
          return first < last ? [[first - line.from + line.to, last - line.from + line.to, ...rest]] : []
        }),
      )
    }
    return (
      Promise.all([side("-", () => true), side("+", (row) => row.startsWith("-"))])
        .then((sides) => sides.flat())
        // Rejects when the renderer tears down the client mid-parse.
        .catch(() => undefined)
    )
  }
}
