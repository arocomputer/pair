import { expect, test } from "bun:test"
import { resolveSettings } from "../../src/mini/runtime.boot"
import {
  cycleVerbosity,
  matchVerbosity,
  verbosityChange,
  verbosityLabel,
  verbosityPreset,
} from "../../src/mini/verbosity"
import { changed } from "./fixture/settings"

test("default Pair settings match the default verbosity preset", () => {
  expect(matchVerbosity(resolveSettings())).toBe("default")
})

test("verbosity presets leave splash, spinner, and mono alone", () => {
  const current = resolveSettings({ mini: { splash: "hide", work_spinner: "seed", mono: true } })
  const quiet = changed(current, { key: "verbosity", value: "quiet" })
  expect(quiet).toEqual({
    ...current,
    ...verbosityPreset("quiet"),
  })
  expect(quiet.splash).toBe("hide")
  expect(quiet.footer).toBe("hide")
  expect(changed(current, { key: "verbosity", value: "everything" }).mono).toBe(true)
  expect(changed(current, { key: "thinking", value: "show" }).thinking).toBe("show")
})

test("individual knobs mark verbosity custom until a preset matches again", () => {
  const quieter = changed(resolveSettings(), { key: "tools", value: "hide" })
  expect(matchVerbosity(quieter)).toBe("custom")
  expect(verbosityLabel("custom")).toBe("Custom")
  expect(matchVerbosity(changed(quieter, { key: "verbosity", value: "quiet" }))).toBe("quiet")
})

test("verbosity cycles like a clamped slider", () => {
  const settings = resolveSettings()
  expect(cycleVerbosity(settings, 1)).toBe("everything")
  expect(cycleVerbosity(settings, -1)).toBe("quiet")
  expect(cycleVerbosity({ ...settings, ...verbosityPreset("quiet") }, -1)).toBe("quiet")
  expect(cycleVerbosity({ ...settings, ...verbosityPreset("everything") }, 1)).toBe("everything")
  expect(verbosityChange({ ...settings, ...verbosityPreset("quiet") }, -1)).toBeUndefined()
  expect(verbosityChange(settings, 1)).toEqual({ key: "verbosity", value: "everything" })
  expect(verbosityLabel("quiet")).toBe("Quiet")
  expect(verbosityLabel("everything")).toBe("Everything")
})

test("custom verbosity moves toward the nearest preset", () => {
  const custom = changed(resolveSettings(), { key: "tools", value: "hide" })
  expect(matchVerbosity(custom)).toBe("custom")
  expect(cycleVerbosity(custom, 1)).toBe("everything")
  expect(cycleVerbosity(custom, -1)).toBe("quiet")
})
