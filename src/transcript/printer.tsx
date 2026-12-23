/** @jsxImportSource @opentui/solid */
// Print the chat into the terminal, above the footer, for when Mini does not take the whole screen.
//
// A row that is in the terminal's history is the terminal's: it scrolls, selects and rewraps it, and Mini cannot draw it
// again. So an entry is printed once it is whole. A reply that is still being written prints the blocks that will not
// change, and `live` says how many rows are left for the footer to draw until they are. When the terminal gets a new
// width `reprint()` prints the last screen of the chat again, since rows the terminal rewrapped fit nothing. What is in
// the history stays as the terminal wrapped it.
import {
  type BaseRenderable,
  MarkdownRenderable,
  type CliRenderer,
  type ColorInput,
  type Renderable,
  type ScrollbackSurface,
  type SyntaxStyle,
} from "@opentui/core"
import { RendererContext, _render } from "@opentui/solid"
import { For, createEffect, createRoot, createSignal, untrack, type Accessor, type Setter } from "solid-js"
import { entryFlags } from "./body"
import { entrySyntax } from "./style"
import { createSync, type Sync } from "./sync"
import { Entry, type Item, type Transcript } from "./transcript"
import type { MiniTheme } from "../chat/theme"
import type { EntryBody } from "../chat/types"

// With no more entries than this left to print, the printer is following a turn and not printing a chat again.
const NEAR = 3

// Entries laid out together when the chat is printed again. OpenTUI prints 8 pages a frame, and keys wait for one page.
const PAGE = 32

// OpenTUI takes at most 349,525 cells at once.
const FRAME_CELLS = 300_000

/** Entries drawn off screen. */
type Sheet = {
  surface: ScrollbackSurface
  syntax: SyntaxStyle
  dispose: () => void
}

type Open = Sheet & {
  item: Item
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
  // Goes up on reprint, reset and destroy, so work that was waiting stops.
  private epoch = 0
  // Empties the screen, while the chat waits to be printed again.
  private clear: ((keep: boolean) => void) | undefined
  private sync: Sync
  private stop: () => void
  private held: boolean

  constructor(
    private renderer: CliRenderer,
    private transcript: Transcript,
    private options: {
      theme: Accessor<MiniTheme>
      mono: () => boolean
      agentColor: (agent: string | undefined) => ColorInput
      // The key that opens an entry in full.
      expand?: () => string | undefined
      /** The terminal has the chat already, so nothing prints until `resume()`. */
      held?: boolean
      /** Rows are about to go into the terminal, so the footer can give up as many in the same frame. */
      onPrint?: (rows: number) => void
    },
  ) {
    this.held = options.held === true
    this.sync = createSync(renderer)
    // Each page listens to the renderer, and Node warns about more than ten, on the screen.
    renderer.setMaxListeners(0)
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

  /** Starts again from the first entry, for another chat. What is printed stays in the terminal. */
  public reset(): void {
    this.epoch++
    this.clear = undefined
    this.close()
    this.setPrinted(0)
    this.setSent(0)
    this.pump()
  }

  /**
   * Prints the end of the chat again at a new width, a screen of it. It is laid out first, while the terminal keeps what
   * it shows; then `clear` empties the screen and the rows take its place in one update. `keep` says that the chat did
   * not fill the screen, so what was there goes into the history. Another call before that starts over.
   */
  public reprint(clear: (keep: boolean) => void): void {
    this.epoch++
    this.clear = clear
    this.pump()
  }

  private async replace(clear: (keep: boolean) => void, epoch: number): Promise<void> {
    const gone = () => epoch !== this.epoch || this.renderer.isDestroyed
    const pages: Array<Sheet & { items: Item[]; geometry: string }> = []
    // Rows drawn before the terminal said how large its cells are cannot be printed after.
    const geometry = () => {
      const { terminalWidth, terminalHeight, widthMethod, resolution } = this.renderer
      return [terminalWidth, terminalHeight, widthMethod, resolution?.width, resolution?.height].join()
    }
    const rows = () => pages.reduce((sum, page) => sum + page.surface.height, 0)
    try {
      const all = untrack(this.transcript.items)
      const open = all.findIndex((item) => untrack(item.streaming))
      const count = open === -1 ? all.length : open
      const screen = this.renderer.terminalHeight
      for (let end = count; end > 0 && rows() < screen; end -= PAGE) {
        const items = all.slice(Math.max(0, end - PAGE), end)
        const page = { ...this.draw(items), items, geometry: geometry() }
        pages.unshift(page)
        await settle(page.surface)
        // Keys and frames go first.
        await new Promise((resolve) => setImmediate(resolve))
        if (gone()) return
      }
      for (const page of pages) if (page.geometry !== geometry()) page.surface.render()

      this.sync.hold()
      // A chat that does not fill the screen has something else above it.
      clear(rows() < screen)
      this.clear = undefined
      this.close()
      let skip = Math.max(0, rows() - screen)
      for (const { surface, items } of pages) {
        const from = Math.min(skip, surface.height)
        skip -= from
        this.commit(surface, from, surface.height, endsLine(items.at(-1)!))
      }
      this.setSent(count)
      this.setPrinted(count)
      // What arrived meanwhile, and the end of a reply that is being written, belong to the same update.
      while (!gone() && (await this.step(epoch)));
      while (!gone() && this.renderer["externalOutputQueue"].size > 0) await this.written()
    } finally {
      this.sync.release()
      pages.forEach(discard)
    }
  }

  /** Hands rows to the terminal, in parts when they are more than one frame takes. */
  private commit(surface: ScrollbackSurface, from: number, to: number, trailingNewline: boolean): void {
    const most = Math.max(1, Math.floor(FRAME_CELLS / surface.width))
    for (let row = from; row < to; row += most) {
      const end = Math.min(to, row + most)
      surface.commitRows(row, end, { trailingNewline: end < to || trailingNewline })
    }
    this.waiting = true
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
    this.sync.destroy()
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
        if (this.clear) await this.replace(this.clear, epoch)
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
      await settle(open.surface)
      if (gone()) return false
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
    if (target > from) this.commit(open.surface, from, target, !done || endsLine(item))
    if (!done) return false
    this.close()
    this.setPrinted(untrack(this.printed) + 1)
    this.setSent(untrack(this.printed))
    return true
  }

  private start(item: Item): Open {
    const [body, show] = createSignal(untrack(item.body))
    return { ...this.draw([item]), item, committed: 0, shown: { ...item, body }, show }
  }

  /** Draws entries below each other, off screen. */
  private draw(items: Item[]): Sheet {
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
          <For each={items}>
            {(item) => (
              <box width="100%" flexDirection="column" paddingTop={item.gap}>
                <Entry
                  item={item}
                  theme={theme}
                  mono={this.options.mono()}
                  agentColor={this.options.agentColor}
                  expand={this.options.expand?.()}
                />
              </box>
            )}
          </For>
        </RendererContext.Provider>
      )) as unknown as () => BaseRenderable,
      surface.root,
    )
    return { surface, syntax, dispose }
  }

  private close(): void {
    const open = this.open
    this.open = undefined
    this.setLive(undefined)
    if (open) discard(open)
  }
}

function discard(sheet: Sheet): void {
  sheet.dispose()
  if (!sheet.surface.isDestroyed) sheet.surface.destroy()
  sheet.syntax.destroy()
}

/** Lays a surface out until its colours are in. */
async function settle(surface: ScrollbackSurface): Promise<void> {
  await surface.settle()
  // An entry that lays itself out from its own width does so after the first layout.
  surface.render()
  await surface.settle()
}

/** The banner leaves no empty row below it: it was in the footer, right above the prompt, and nothing may move. */
function endsLine(item: Item): boolean {
  return !item.splash && entryFlags(untrack(item.commit)).trailingNewline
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
