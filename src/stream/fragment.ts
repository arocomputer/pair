// Join streamed pieces with the stored message, so no text is lost or printed twice.
export type FragmentRef = {
  messageID: string
  partID: string
}

type FragmentState = {
  text: string
  projected?: string
  /** What is on screen, or was left out on purpose. Hidden tools hold text back, so it can be less than `text`. */
  printed?: string
}

export type FragmentUpdate = FragmentRef & {
  key: string
  previous: string
  printed: string
  text: string
}

export type FragmentRestore = { type: "append"; suffix: string } | { type: "covered" } | { type: "conflict" }

export function fragmentRef(messageID: string, kind: "text" | "reasoning", ordinal: number): FragmentRef {
  return { messageID, partID: `${kind}:${ordinal}` }
}

export function createFragments() {
  const fragments = new Map<string, FragmentState>()
  // What had streamed in before the last `clear`, so that what comes next is not taken for a repeat of it.
  const streamed = new Map<string, string>()
  const consumed = (state: FragmentState) => state.text.slice(0, state.text.length - (state.projected?.length ?? 0))
  const key = (fragment: FragmentRef) => `${fragment.messageID}\u0000${fragment.partID}`

  return {
    clear() {
      streamed.clear()
      for (const [id, state] of fragments) streamed.set(id, consumed(state))
      fragments.clear()
    },
    key,
    /** Whether a stored message had text that the stream may still repeat, in the pieces it was first sent in. */
    repeats(fragment: FragmentRef) {
      return !!fragments.get(key(fragment))?.projected
    },
    value(fragment: FragmentRef) {
      return fragments.get(key(fragment))?.text
    },
    /** Text from a stored message. `held` text is known but not on screen yet. */
    project(fragment: FragmentRef, text: string, visible: boolean, held = false): FragmentUpdate {
      const id = key(fragment)
      const current = fragments.get(id)
      const before = current ? consumed(current) : (streamed.get(id) ?? "")
      fragments.set(id, {
        text,
        // Only what the server has beyond the stream can still come in again.
        projected: visible ? (text.startsWith(before) ? text.slice(before.length) : text) : current?.projected,
        printed: held ? current?.printed : text,
      })
      return { ...fragment, key: id, previous: current?.text ?? "", printed: current?.printed ?? "", text }
    },
    delta(fragment: FragmentRef, delta: string): FragmentUpdate | undefined {
      const id = key(fragment)
      const current = fragments.get(id)
      // Replay may start after an unseen prefix, so consume a covered chunk
      // from anywhere in the remaining projection rather than only its start.
      const covered = current?.projected?.indexOf(delta) ?? -1
      if (current?.projected && covered >= 0) {
        current.projected = current.projected.slice(covered + delta.length)
        return
      }
      const previous = current?.text ?? ""
      const text = previous + delta
      fragments.set(id, { text, projected: current?.projected, printed: current?.printed })
      return { ...fragment, key: id, previous, printed: current?.printed ?? "", text }
    },
    end(fragment: FragmentRef, text: string): FragmentUpdate {
      const id = key(fragment)
      const current = fragments.get(id)
      fragments.set(id, { text, printed: current?.printed })
      return { ...fragment, key: id, previous: current?.text ?? "", printed: current?.printed ?? "", text }
    },
    /** Text that was held back is on screen now. */
    print(fragment: FragmentRef) {
      const current = fragments.get(key(fragment))
      if (current) current.printed = current.text
    },
    /** Joins text that was on screen before a replay with what the server sent back. */
    restore(fragment: FragmentRef, text: string): FragmentRestore {
      const id = key(fragment)
      const current = fragments.get(id)
      if (!current) {
        fragments.set(id, { text, printed: text })
        return { type: "append", suffix: text }
      }
      if (text.startsWith(current.text)) {
        const suffix = text.slice(current.text.length)
        fragments.set(id, { text, printed: text })
        return { type: "append", suffix }
      }
      if (current.text.startsWith(text)) return { type: "covered" }
      return { type: "conflict" }
    },
  }
}

export type Fragments = ReturnType<typeof createFragments>
