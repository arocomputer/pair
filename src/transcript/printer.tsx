/** @jsxImportSource @opentui/solid */
// Print the chat into the terminal, above the footer, for when Mini does not take the whole screen.
//
// A row that is in the terminal's history is the terminal's: it scrolls, selects and rewraps it, and Mini cannot draw it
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
import { createEffect, createRoot, createSignal, untrack, type Accessor, type Setter } from "solid-js"
import { entryFlags } from "./body"
import { entrySyntax } from "./style"
import { Entry, type Item, type Transcript } from "./transcript"
import type { MiniTheme } from "../chat/theme"
import type { EntryBody } from "../chat/types"

// With no more entries than this left to print, the printer is following a turn and not printing a chat again.
const NEAR = 3

type Open = {
  item: Item
  surface: ScrollbackSurface
  syntax: SyntaxStyle
  dispose: () => void
  /** Rows of the surface that are in the terminal already. */
  committed: number
  /** The entry as it was last measured, for the footer to draw. */
  shown: Item
  show: (body: EntryBody) => void
}

/**
 * The reply being written, and the rows at its end that are not printed yet. The entry is the one the rows were counted
 * on, and not a word further, so the footer can make room for it in the frame that draws it.
 */
export type Live = { item: Item; rows: number }

export class Printer {
  readonly live: Accessor<Live | undefined>
  private setLive: (live: Live | undefined) => void
  private printed: Accessor<number>
  // The entries whose last rows are printed or on their way.
  private sent: Accessor<number>
  private setSent: Setter<number>
  private setPrinted: (count: number) => void
  private open: Open | undefined
  private work: Promise<void> = Promise.resolve()
  private again = false
  private busy = false
  // Rows were printed that may not be in the terminal yet.
  private waiting = false
  // Goes up on reset and destroy, so work that was waiting stops.
  private epoch = 0
  private stop: () => void
  private held: boolean

  constructor(
    private renderer: CliRenderer,
    private transcript: Transcript,
    private options: {
      theme: Accessor<MiniTheme>
      mono: () => boolean
      agentColor: (agent: string | undefined) => ColorInput
      imagePreview: boolean
      // The key that opens an entry in full.
      expand?: () => string | undefined
      /** The terminal has the chat already, so nothing prints until `resume()`. */
      held?: boolean
      /** Rows are about to go into the terminal, so the footer can give up as many in the same frame. */
      onPrint?: (rows: number) => void
    },
  ) {
    this.held = options.held === true
    const [live, setLive] = createSignal<Live | undefined>()
    this.live = live
    this.setLive = setLive
    const [printed, setPrinted] = createSignal(0)
    this.printed = printed
    this.setPrinted = setPrinted
    const [sent, setSent] = createSignal(0)
    this.sent = sent
    this.setSent = setSent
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
    this.setSent(0)
    this.pump()
  }

  /** Ends `held`. With `printed`, what the chat has so far counts as printed, up to a reply still being written. */
  public resume(printed: boolean): void {
    this.held = false
    if (printed) {
      const items = untrack(this.transcript.items)
      const open = items.findIndex((item) => untrack(item.streaming))
      const count = open === -1 ? items.length : open
      this.setSent(count)
      this.setPrinted(count)
    }
    this.pump()
  }

  public destroy(): void {
    this.epoch++
    this.stop()
    this.close()
  }

  /**
   * Whether an entry that is whole waits to be printed. What the footer shows of it until then, such as the row of the
   * call it is the result of, can stay for that long.
   */
  public behind = (): boolean => {
    const items = this.transcript.items()
    const next = items[this.sent()]
    return next !== undefined && (items.length - this.sent() > 1 || !next.streaming())
  }

  /** Resolves when the rows printed so far are in the terminal and no frame is being drawn. */
  private written(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.renderer.off("frame", done)
        this.waiting = false
        resolve()
      }
      // A renderer that is suspended draws no frame.
      const timer = setTimeout(done, 100)
      this.renderer.once("frame", done)
      this.renderer.requestRender()
    })
  }

  private pump(): void {
    if (this.held) return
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
    let drawn: EntryBody | undefined
    while (drawn !== untrack(item.body)) {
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
    const target = done ? height : Math.max(open.committed, stable(open.surface))
    const from = open.committed
    if (target > from) {
      // OpenTUI puts off a new footer height while rows wait to be written or a frame is being drawn, and the prompt
      // would go down with these rows and come back up a frame later. So that ends first, and the footer shrinks next.
      // A chat that is printed again has no footer rows to give up, and waiting a frame an entry would make it slow.
      const near = untrack(() => this.transcript.items().length - this.printed()) <= NEAR
      if (near && (this.waiting || this.renderer.getSchedulerState().isRendering)) await this.written()
      if (gone()) return false
      if (done) this.setSent(untrack(this.printed) + 1)
      this.options.onPrint?.(target - from)
    }
    open.committed = target
    // Rows in the middle of an entry end their line, which leaves the cursor on an empty row above the footer. That row
    // is the blank one the entry has there, so the footer starts a row further on.
    if (drawn) open.show(drawn)
    this.setLive(done ? undefined : { item: open.shown, rows: height - target - (target > 0 ? 1 : 0) })
    if (target > from) {
      // The banner leaves no empty row below it: it was in the footer, right above the prompt, and nothing may move.
      open.surface.commitRows(from, target, {
        trailingNewline: done ? !item.splash && entryFlags(untrack(item.commit)).trailingNewline : true,
      })
      this.waiting = true
    }
    if (!done) return false
    this.close()
    this.setPrinted(untrack(this.printed) + 1)
    this.setSent(untrack(this.printed))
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
              expand={this.options.expand?.()}
            />
          </box>
        </RendererContext.Provider>
      )) as unknown as () => BaseRenderable,
      surface.root,
    )
    const [body, show] = createSignal(untrack(item.body))
    return { item, surface, syntax, dispose, committed: 0, shown: { ...item, body }, show }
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
 * The rows of a growing entry that can be printed: Markdown blocks the renderer calls final, up to one with a blank row
 * after it, and never the last block, whose ending is not known. Plain text and code have no such row, so they wait.
 */
function stable(surface: ScrollbackSurface): number {
  const markdown = descendants(surface.root).find((node) => node instanceof MarkdownRenderable)
  if (!(markdown instanceof MarkdownRenderable)) return 0
  const blocks = markdown.getChildren()
  for (let index = Math.min(markdown.committedBlockCount, blocks.length - 1); index > 0; index--) {
    const end = blocks[index - 1]!.y + blocks[index - 1]!.height
    if (blocks[index]!.y > end) return end
  }
  return 0
}
