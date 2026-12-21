// How much the transcript shows: three presets, and custom when the settings match none.
import type { SettingChange, Settings, Verbosity } from "./types"

const levels: readonly Verbosity[] = ["quiet", "default", "everything"]

const knobs = ["thinking", "tools", "shell_output", "turn_summary", "footer"] as const

type VerbosityKnobs = Pick<Settings, (typeof knobs)[number]>

const presets = {
  quiet: {
    thinking: "hide",
    tools: "hide",
    shell_output: "hide",
    turn_summary: "hide",
    footer: "hide",
  },
  default: {
    thinking: "show",
    tools: "show",
    shell_output: "hide",
    turn_summary: "show",
    footer: "show",
  },
  everything: {
    thinking: "show",
    tools: "show",
    shell_output: "show",
    turn_summary: "show",
    footer: "show",
  },
} as const satisfies Record<Verbosity, VerbosityKnobs>

const labels = {
  quiet: "Quiet",
  default: "Default",
  everything: "Everything",
  custom: "Custom",
} as const

export function verbosityPreset(level: Verbosity): VerbosityKnobs {
  return { ...presets[level] }
}

export function verbosityLabel(level: Verbosity | "custom") {
  return labels[level]
}

export function matchVerbosity(settings: Settings): Verbosity | "custom" {
  for (const level of levels) {
    if (knobs.every((key) => settings[key] === presets[level][key])) return level
  }
  return "custom"
}

export function cycleVerbosity(settings: Settings, direction: 1 | -1): Verbosity {
  const current = matchVerbosity(settings)
  const index = current === "custom" ? nearestVerbosity(settings) : levels.indexOf(current)
  const next = index + direction
  if (next < 0) return levels[0]!
  if (next >= levels.length) return levels[levels.length - 1]!
  return levels[next]!
}

export function verbosityChange(settings: Settings, direction: 1 | -1): SettingChange | undefined {
  const value = cycleVerbosity(settings, direction)
  if (matchVerbosity(settings) === value) return
  return { key: "verbosity", value }
}

function nearestVerbosity(settings: Settings) {
  return levels.reduce((best, level, index) => {
    if (verbosityDistance(settings, level) < verbosityDistance(settings, levels[best]!)) return index
    return best
  }, 0)
}

function verbosityDistance(settings: Settings, level: Verbosity) {
  return knobs.filter((key) => settings[key] !== presets[level][key]).length
}
