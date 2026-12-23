// Pass a session's events on in order, and its text at the speed it can be read. Some models send a whole reply at once,
// and it would jump onto the screen. What follows the text waits for its last words, so nothing gets ahead of it.

/** Characters a second. A long reply goes faster, so that all of it shows within `LONGEST`. */
const RATE = 300
const LONGEST = 4_000
/** How far behind a model that keeps writing the text may stay after that. */
const BEHIND = 250
const TICK = 40

export type Pace<E> = {
  push(event: E): void
  /** What comes next waits for `work`. */
  hold(work: Promise<unknown>): void
  /** Passes on everything there is, at once. */
  flush(): void
  /** Resolves when nothing waits. */
  idle(): Promise<void>
}

/** What an event has to say in words, and the event cut in two there. Nothing is left once `rest` is undefined. */
export type Words<E> = { text: string; take: (size: number) => E; rest: (size: number) => E | undefined }

export function createPace<E>(input: {
  apply: (event: E) => void
  /** Whether text is spread out. Without it events only wait for `hold`. */
  smooth: () => boolean
  /** The text of an event, if it has any to spread out. `next` says that everything before it has been applied. */
  words: (event: E, next: boolean) => Words<E> | undefined
}): Pace<E> {
  const queue: E[] = []
  const waiting: Array<() => void> = []
  let held = 0
  let busy = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // When the text that waits began to, and when some of it last passed.
  let burst: { since: number; last: number } | undefined

  // The characters that may pass now: more when much is waiting and little of the time for it is left.
  const allowance = () => {
    const now = performance.now()
    burst ??= { since: now, last: now - TICK }
    const left = queue.reduce((sum, event, index) => sum + (input.words(event, index === 0)?.text.length ?? 0), 0)
    const time = Math.max(BEHIND, LONGEST - (now - burst.since))
    const room = Math.ceil(Math.max(RATE / 1000, left / time) * Math.max(TICK, now - burst.last))
    burst.last = now
    return room
  }

  const settled = () => {
    if (queue.length > 0) return
    burst = undefined
    if (held === 0) waiting.splice(0).forEach((done) => done())
  }

  const drain = () => {
    // Applying an event can lead back here. What it adds is passed on by the loop that applies it.
    if (busy) return
    busy = true
    try {
      let room: number | undefined
      while (queue.length > 0 && held === 0) {
        const event = queue[0]!
        const words = input.smooth() ? input.words(event, true) : undefined
        if (!words?.text) {
          queue.shift()
          input.apply(event)
          continue
        }
        if (timer) break
        room ??= allowance()
        if (room <= 0) {
          timer = setTimeout(() => {
            timer = undefined
            drain()
          }, TICK)
          break
        }
        const cut = wordEnd(words.text, room)
        const rest = words.rest(cut)
        room -= cut
        if (rest === undefined) queue.shift()
        else queue[0] = rest
        input.apply(words.take(cut))
      }
    } finally {
      busy = false
    }
    settled()
  }

  return {
    push(event) {
      queue.push(event)
      drain()
    },
    hold(work) {
      held++
      const done = () => {
        held--
        drain()
      }
      void work.then(done, done)
    },
    flush() {
      if (busy) return
      clearTimeout(timer)
      timer = undefined
      busy = true
      try {
        while (queue.length > 0) input.apply(queue.shift()!)
      } finally {
        busy = false
      }
      settled()
    },
    idle() {
      return queue.length === 0 && held === 0 ? Promise.resolve() : new Promise((resolve) => waiting.push(resolve))
    },
  }
}

/** Where the word at `size` ends, so words show whole. Text without spaces is cut between characters. */
function wordEnd(text: string, size: number) {
  if (size >= text.length) return text.length
  const space = text.slice(size, size + 24).search(/\s/)
  if (space !== -1) return size + space + 1
  // Not between the halves of an emoji.
  return /[\uD800-\uDBFF]/.test(text[size - 1]!) ? size + 1 : size
}
