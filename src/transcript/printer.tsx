/** @jsxImportSource @opentui/solid */
// Print the chat into the terminal, above the footer, for when Pair does not take the whole screen.
//
// A row that is in the terminal's history is the terminal's: it scrolls, selects and rewraps it, and Pair cannot draw it
// again. So an entry is printed once it is whole. A reply that is still being written prints the blocks that will not
// change, and `live` says how many rows are left for the footer to draw until they are. When the terminal gets a new
// width the footer clears it and `reset()` prints the chat again, since rows the terminal rewrapped fit nothing.
import {
  ImageRenderable,
  type BaseRenderable,
  MarkdownRenderable,
  type CliRenderer,
  type ColorInput,
  type Renderable,
  type ScrollbackSurface,
  type SyntaxStyle,
} from "@opentui/core"
import { RendererContext, _render } from "@opentui/solid"
import { createEffect, createRoot, createSignal, untrack, type Accessor } from "solid-js"
import { entryFlags } from "./body"
import { entrySyntax } from "./style"
import { Entry, type Item, type Transcript } from "./transcript"
import type { MiniTheme } from "../chat/theme"

type Open = {
  item: Item
  surface: ScrollbackSurface
  syntax: SyntaxStyle
  dispose: () => void
  /** Rows of the surface that are in the terminal already. */
  committed: number
}

/** The reply being written, and the rows at its end that are not printed yet. */
export type Live = { item: Item; rows: number }

export class Printer {
  readonly live: Accessor<Live | undefined>
  private setLive: (live: Live | undefined) => void
  private printed: Accessor<number>
  private setPrinted: (count: number) => void
  private open: Open | undefined
  private work: Promise<void> = Promise.resolve()
  private again = false
  private busy = false
  // Goes up on reset and destroy, so work that was waiting stops.
  private epoch = 0
  private stop: () => void

  constructor(
    private renderer: CliRenderer,
    private transcript: Transcript,
    private options: {
      theme: Accessor<MiniTheme>
      mono: () => boolean
      agentColor: (agent: string | undefined) => ColorInput
      imagePreview: boolean
    },
  ) {
    const [live, setLive] = createSignal<Live | undefined>()
    this.live = live
    this.setLive = setLive
    const [printed, setPrinted] = createSignal(0)
    this.printed = printed
    this.setPrinted = setPrinted
    this.stop = createRoot((dispose) => {
      // Runs again when the first entry not printed yet arrives, grows or ends.
      createEffect(() => {
        const item = transcript.items()[printed()]
        if (!item) return
        item.body()
        item.streaming()
        this.pump()
      })
      return dispose
    })
  }

  /** Resolves once everything that can print has. */
  public async idle(): Promise<void> {
    // Work that an effect starts replaces `work`, so wait until it stays the same.
    for (let work; work !== this.work;) await (work = this.work)
  }

  /**
   * Starts again from the first entry: for another chat, where what is printed stays in the terminal, or to print this
   * one again after the terminal was cleared.
   */
  public reset(): void {
    this.epoch++
    this.close()
    this.setPrinted(0)
    this.pump()
  }

  public destroy(): void {
    this.epoch++
    this.stop()
    this.close()
  }

  private pump(): void {
    if (this.busy) {
      this.again = true
      return
    }
    this.busy = true
    const epoch = this.epoch
    this.work = (async () => {
      do {
        this.again = false
        while ((await this.step(epoch)) && epoch === this.epoch);
      } while (this.again && epoch === this.epoch)
    })()
      .catch(() => {})
      .finally(() => {
        this.busy = false
        // A reset during the work left entries of the next chat waiting.
        if (this.again && epoch !== this.epoch) this.pump()
      })
  }

  /** Prints what it can of the next entry. True when the entry is done and another may follow. */
  private async step(epoch: number): Promise<boolean> {
    const gone = () => epoch !== this.epoch || this.renderer.isDestroyed
    if (gone()) return false
    const item = untrack(() => this.transcript.items()[this.printed()])
    if (!item) return false
    const open = this.open?.item === item ? this.open : (this.open = this.start(item))
    // The entry can grow or end while this waits, and rows drawn before that must not be printed as its last.
    for (let drawn; drawn !== untrack(item.body);) {
      drawn = untrack(item.body)
      await open.surface.settle()
      if (gone()) return false
      // An entry that lays itself out from its own width does so after the first layout.
      open.surface.render()
      await open.surface.settle()
      if (gone()) return false
      // Settling waits for highlighting, not for a picture to load.
      const pictures = descendants(open.surface.root).filter((node) => node instanceof ImageRenderable)
      if (pictures.length > 0) {
        await Promise.all(pictures.map((picture) => picture.loadPromise?.catch(() => {})))
        if (gone()) return false
        await open.surface.settle()
        if (gone()) return false
      }
      if (untrack(item.streaming)) break
    }

    const done = !untrack(item.streaming)
    const height = open.surface.height
    const target = done ? height : Math.max(open.committed, stable(open.surface, untrack(item.body).type))
    if (target > open.committed) {
      open.surface.commitRows(open.committed, target, {
        // Rows in the middle of an entry end their line. The last ones do as the entry says.
        trailingNewline: done ? entryFlags(untrack(item.commit)).trailingNewline : true,
      })
      open.committed = target
    }
    if (!done) {
      this.setLive({ item, rows: height - open.committed })
      return false
    }
    this.close()
    this.setPrinted(untrack(this.printed) + 1)
    return true
  }

  private start(item: Item): Open {
    const surface = this.renderer.createScrollbackSurface({ startOnNewLine: true })
    // A syntax style belongs to the scene that draws with it.
    const syntax = entrySyntax(untrack(this.options.theme), surface.renderContext.nativeScene)
    const theme = () => {
      const theme = this.options.theme()
      return { ...theme, block: { ...theme.block, syntax } }
    }
    const dispose = _render(
      (() => (
        <RendererContext.Provider value={surface.renderContext as unknown as CliRenderer}>
          <box width="100%" flexDirection="column" paddingTop={item.gap}>
            <Entry
              item={item}
              theme={theme}
              mono={this.options.mono()}
              agentColor={this.options.agentColor}
              imagePreview={this.options.imagePreview}
              rows={() => Math.max(1, Math.floor(this.renderer.terminalHeight / 2))}
            />
          </box>
        </RendererContext.Provider>
      )) as unknown as () => BaseRenderable,
      surface.root,
    )
    return { item, surface, syntax, dispose, committed: 0 }
  }

  private close(): void {
    const open = this.open
    this.open = undefined
    this.setLive(undefined)
    if (!open) return
    open.dispose()
    if (!open.surface.isDestroyed) open.surface.destroy()
    open.syntax.destroy()
  }
}

function descendants(node: Renderable): Renderable[] {
  return node.getChildren().flatMap((child) => [child, ...descendants(child)])
}

/**
 * The rows of a growing entry that will not change. In Markdown those are the blocks the renderer calls final, but never
 * the last block, whose ending is not known. In plain text and code, every row but the last.
 */
function stable(surface: ScrollbackSurface, type: string): number {
  const markdown = descendants(surface.root).find((node) => node instanceof MarkdownRenderable)
  if (markdown instanceof MarkdownRenderable) {
    const blocks = markdown.getChildren()
    const last = blocks[Math.min(markdown.committedBlockCount, blocks.length - 1) - 1]
    return last ? last.y + last.height : 0
  }
  return type === "text" || type === "code" ? surface.height - 1 : 0
}
