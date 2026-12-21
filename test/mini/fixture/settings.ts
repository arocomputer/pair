import { verbosityPreset } from "../../../src/mini/verbosity"
import type { SettingChange, Settings } from "../../../src/mini/types"

/** The settings after a change, as they are once saved and read back. */
export function changed(settings: Settings, change: SettingChange): Settings {
  if (change.key === "verbosity") return { ...settings, ...verbosityPreset(change.value) }
  return { ...settings, [change.key]: change.value }
}
