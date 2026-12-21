import { resolve, type Info, type Resolved } from "../../src/config/settings"
import { Keybind } from "../../src/config/keybind"

type ResolvedInput = Omit<Info, "attention" | "keybinds" | "leader"> & {
  attention?: Partial<Resolved["attention"]>
  keybinds?: Partial<Keybind.Keybinds>
  leader?: { timeout?: number }
}

// Tests were written for the previous designs and theme, so they keep new designs off and use
// opencode-classic unless they choose otherwise.
export function testConfig(input: ResolvedInput = {}) {
  return resolve(
    {
      ...input,
      experimental: { "new-designs": false, ...input.experimental },
      theme: { name: "opencode-classic", ...input.theme },
    },
    { terminalSuspend: process.platform !== "win32", environment: {} },
  )
}
