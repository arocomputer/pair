// Whether a part of the screen takes keys right now.
import { createContext, getOwner, useContext, type Accessor } from "solid-js"

const Context = createContext<Accessor<boolean>>(() => true)

/** Shared by keymap consumers and native input/focus handlers. Defaults to enabled. */
export function useInteractivity() {
  return useContext(Context)
}

/** Forwarded APIs use the calling component's context, or their captured context outside a Solid owner. */
export function resolveInteractivity(fallback: Accessor<boolean>) {
  return getOwner() ? useInteractivity() : fallback
}
