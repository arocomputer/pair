import { afterAll, beforeAll, expect, test } from "bun:test"
import path from "node:path"
import { RGBA, type CliRenderer, type TerminalColors } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { resolveThemeDocument, selectTheme, type ResolvedTheme } from "@opencode/theme/tui"
import { THEME_MONO, resolveTheme, type MiniTheme } from "../../src/chat/theme"
import { DEFAULT_THEMES, defaultTheme, parseTheme } from "../../src/theme/themes"
import { generateSystem } from "../../src/theme/system"
import { tmpdir } from "../fixture/folder"

const tmp = await tmpdir()
const resources = await createTestRenderer({})
afterAll(async () => {
  resources.renderer.destroy()
  await resources.renderer.closed
})
const previousConfig = process.env.OPENCODE_CONFIG_DIR
beforeAll(() => {
  process.env.OPENCODE_CONFIG_DIR = tmp.path
})
afterAll(async () => {
  if (previousConfig === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = previousConfig
  await tmp[Symbol.asyncDispose]()
})

const palette = ["#15161e", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5"] as const

function terminalColors(input: Partial<TerminalColors> = {}, mode: "light" | "dark" = "dark"): TerminalColors {
  return {
    palette: Array.from({ length: 256 }, (_, index) => palette[index % palette.length]!),
    defaultBackground: mode === "light" ? "#fbf1c7" : "#1a1b26",
    defaultForeground: mode === "light" ? "#3c3836" : "#c0caf5",
    cursorColor: "#ff9e64",
    mouseForeground: null,
    mouseBackground: null,
    tekForeground: null,
    tekBackground: null,
    highlightBackground: "#33467c",
    highlightForeground: "#c0caf5",
    ...input,
  }
}

const emptyColors = terminalColors({
  palette: Array.from({ length: 256 }, () => null),
  defaultBackground: null,
  defaultForeground: null,
  cursorColor: null,
  highlightBackground: null,
  highlightForeground: null,
})

test("theme lookup does not allocate resources after renderer shutdown", async () => {
  const setup = await createTestRenderer({})
  const palette = Promise.withResolvers<TerminalColors>()
  setup.renderer.getPalette = () => palette.promise
  const pending = resolveTheme(setup.renderer)
  setup.renderer.destroy()
  await setup.renderer.closed
  palette.resolve(terminalColors())
  expect((await pending).block.syntax).toBeUndefined()
})

function renderer(
  input: {
    themeMode?: "dark" | "light"
    resolvedThemeMode?: "dark" | "light"
    colors?: TerminalColors
    fail?: boolean
  } = {},
) {
  return {
    nativeScene: resources.renderer.nativeScene,
    get themeMode() {
      return input.themeMode
    },
    waitForThemeMode: async () => input.resolvedThemeMode ?? input.themeMode ?? null,
    getPalette: async () => {
      if (input.fail) throw new Error("boom")
      return input.colors ?? terminalColors()
    },
  } as CliRenderer
}

function rgba(color: unknown) {
  expect(color).toBeInstanceOf(RGBA)
  if (!(color instanceof RGBA)) throw new Error("expected RGBA")
  return color
}

function expectFooter(actual: MiniTheme, theme: ResolvedTheme) {
  const expected = {
    text: theme.text.base,
    muted: theme.text.muted,
    warning: theme.text.feedback.warning.base,
    error: theme.text.feedback.error.base,
    actionSecondaryText: theme.text.action.secondary.base,
    actionFocusedBg: theme.background.action.primary.focused,
    actionFocusedText: theme.text.action.primary.focused,
    formfieldText: theme.text.formfield.base,
    formfieldFocusedBg: theme.background.formfield.focused,
    formfieldFocusedText: theme.text.formfield.focused,
    selection: theme.text.formfield.selected,
    running: theme.hue.interactive[400],
    question: theme.hue.accent[400],
    permission: theme.hue.accent[400],
    success: theme.text.feedback.success.base,
    link: theme.markdown.link,
    shade: theme.background.raised.base,
    surface: theme.background.raised.base,
    pane: theme.background.raised.high,
    border: theme.border.base,
    line: theme.background.raised.high,
  }
  Object.entries(expected).forEach(([key, color]) => {
    expect(rgba(actual.footer[key as keyof typeof expected]).toInts()).toEqual(color.toInts())
  })
  expect(rgba(actual.background).intent).toBe("default")
}

test.each(["light", "dark"] as const)("preserves %s monochrome terminal defaults", async (mode) => {
  const theme = await resolveTheme(renderer({ fail: true }), { name: "unknown", mode }, true)
  expect(theme.block.syntax).toBeUndefined()
  expect(rgba(theme.footer.text).toInts().slice(0, 3)).toEqual(mode === "light" ? [0, 0, 0] : [255, 255, 255])
  for (const color of [
    theme.background,
    ...Object.values(theme.footer).flat(),
    ...Object.values(theme.splash),
    ...Object.values(theme.entry).flatMap((tone) => [tone.body, tone.start].filter(Boolean)),
    ...Object.values(theme.block),
  ]) {
    expect(rgba(color).intent).toBe("default")
  }
  if (mode === "dark") expect(await resolveTheme(renderer(), undefined, true)).toBe(THEME_MONO)
  expect(await resolveTheme(renderer({ fail: true, resolvedThemeMode: mode }), undefined, true)).toBe(theme)
  const term = renderer({ themeMode: mode })
  let queries = 0
  term.getPalette = async () => {
    queries++
    return terminalColors()
  }
  expect(await resolveTheme(term, { mode: mode === "light" ? "dark" : "light" }, true)).toBe(theme)
  expect(queries).toBe(0)
})

test.each(["light", "dark"] as const)("uses shared %s defaults and named built-in themes", async (mode) => {
  const colors = terminalColors({}, mode)
  for (const name of [undefined, "opencode", "tokyonight"] as const) {
    const theme = await resolveTheme(renderer({ colors }), { name, mode })
    const expected = resolveThemeDocument(
      name === undefined || name === "opencode" ? defaultTheme() : parseTheme(DEFAULT_THEMES[name]),
      mode,
    )
    try {
      expectFooter(theme, expected)
      expect(rgba(theme.background).toInts()).toEqual(RGBA.fromHex(colors.defaultBackground!).toInts())
      expect(theme.footer.categorical.map((color) => rgba(color).toInts())).toEqual(
        expected.categorical.map((scale) => scale[400].toInts()),
      )
      expect(theme.block.syntax?.getAllStyles().size).toBeGreaterThan(0)
      // Code and diffs are in the theme's exact colours, as in OpenCode, and not the nearest of the terminal's 256.
      const ints = (color: unknown) => rgba(color).toInts()
      expect(ints(theme.block.syntax!.getStyle("string")!.fg)).toEqual(expected.syntax.string.toInts())
      expect(ints(theme.block.syntax!.getStyle("keyword")!.fg)).toEqual(expected.syntax.keyword.toInts())
      expect(ints(theme.block.diffAddedBg)).toEqual(expected.diff.background.added.toInts())
      expect(ints(theme.block.diffRemovedBg)).toEqual(expected.diff.background.removed.toInts())
      expect(ints(theme.block.diffContextBg)).toEqual(expected.diff.background.context.toInts())
      expect(ints(theme.block.diffAddedLineNumberBg)).toEqual(expected.diff.lineNumber.background.added.toInts())
    } finally {
      theme.block.syntax?.destroy()
    }
  }
})

test.each(["light", "dark"] as const)("shares the %s system scheme while retaining terminal intent", async (mode) => {
  const colors = terminalColors({
    defaultBackground: mode === "light" ? "#fbf1c7" : "#0f172a",
    defaultForeground: mode === "light" ? "#3c3836" : "#e2e8f0",
  })
  const theme = await resolveTheme(renderer({ colors }), { name: "system", mode })
  try {
    expectFooter(theme, resolveThemeDocument(parseTheme(generateSystem(colors, mode)), mode))
    expect(rgba(theme.footer.text).intent).toBe("default")
    expect(rgba(theme.entry.user.body).intent).toBe("default")
    expect(rgba(theme.entry.assistant.body).intent).toBe("default")
    expect(theme.block.syntax?.getStyle("default")?.fg?.intent).toBe("default")
    expect(rgba(theme.footer.surface).intent).toBe("rgb")
  } finally {
    theme.block.syntax?.destroy()
  }
})

test.each(["light", "dark"] as const)("loads complete %s custom theme files", async (mode) => {
  const base = selectTheme(defaultTheme(), mode)
  const definition = {
    ...base,
    text: {
      ...base.text,
      base: "#123456",
      action: {
        ...base.text.action,
        primary: { ...base.text.action.primary, $focused: "#56789a" },
      },
      formfield: {
        ...base.text.formfield,
        base: "#234567",
        $selected: "#345678",
        $focused: "#6789ab",
      },
      feedback: {
        ...base.text.feedback,
        warning: { ...base.text.feedback.warning, base: "#456789" },
      },
    },
    background: {
      ...base.background,
      action: {
        ...base.background.action,
        primary: { ...base.background.action.primary, $focused: "#789abc" },
      },
      formfield: { ...base.background.formfield, $focused: "#89abcd" },
    },
  }
  const { hue, ...tokens } = definition
  const source = {
    base: tokens,
    [mode]: { hue },
  }
  await Bun.write(path.join(tmp.path, "themes", "mini-custom.json"), JSON.stringify(source))
  const theme = await resolveTheme(renderer({ colors: terminalColors({}, mode) }), { name: "mini-custom", mode })
  try {
    expectFooter(theme, resolveThemeDocument(parseTheme(source), mode))
  } finally {
    theme.block.syntax?.destroy()
  }
})

test.each(["light", "dark"] as const)(
  "falls back to shared %s defaults for unknown or invalid themes",
  async (mode) => {
    const expected = resolveThemeDocument(defaultTheme(), mode)
    for (const source of [{ [mode]: { categorical: [] } }, { [mode]: { text: { base: "$missing" } } }, undefined]) {
      if (source) await Bun.write(path.join(tmp.path, "themes", "mini-invalid.json"), JSON.stringify(source))
      const theme = await resolveTheme(renderer({ colors: terminalColors({}, mode) }), {
        name: source ? "mini-invalid" : "mini-unknown",
        mode,
      })
      try {
        expectFooter(theme, expected)
      } finally {
        theme.block.syntax?.destroy()
      }
    }
  },
)

test.each(["light", "dark"] as const)("resolves dark-only Aura on an automatic %s terminal", async (mode) => {
  const colors = terminalColors({
    defaultBackground: mode === "light" ? "#ffffff" : "#0f0f0f",
    defaultForeground: mode === "light" ? "#000000" : "#edecee",
  })
  const theme = await resolveTheme(renderer({ colors }), { name: "aura" })
  try {
    expectFooter(theme, resolveThemeDocument(mode === "light" ? defaultTheme() : parseTheme(DEFAULT_THEMES.aura), mode))
    expect(rgba(theme.background).toInts()).toEqual(RGBA.fromHex(colors.defaultBackground!).toInts())
  } finally {
    theme.block.syntax?.destroy()
  }
})

test.each(["light", "dark"] as const)(
  "falls back only for unsupported modes of a %s-only custom theme",
  async (mode) => {
    const base = selectTheme(defaultTheme(), mode)
    const definition = { ...base, text: { ...base.text, base: "#123456" } }
    const { hue, ...tokens } = definition
    const source = { base: tokens, [mode]: { hue } }
    await Bun.write(path.join(tmp.path, "themes", "mini-one-mode.json"), JSON.stringify(source))
    for (const requested of ["light", "dark"] as const) {
      const theme = await resolveTheme(renderer({ colors: terminalColors({}, requested) }), {
        name: "mini-one-mode",
        mode: requested,
      })
      try {
        expectFooter(theme, resolveThemeDocument(requested === mode ? parseTheme(source) : defaultTheme(), requested))
      } finally {
        theme.block.syntax?.destroy()
      }
    }
  },
)

test.each(["light", "dark"] as const)("handles unavailable palettes in %s mode", async (mode) => {
  const expected = resolveThemeDocument(defaultTheme(), mode)
  for (const input of [
    { fail: true },
    { colors: emptyColors },
    { colors: { ...emptyColors, defaultBackground: terminalColors({}, mode).defaultBackground } },
    { colors: { ...emptyColors, defaultForeground: terminalColors({}, mode).defaultForeground } },
  ]) {
    const fallback = await resolveTheme(renderer(input), { name: "system", mode })
    try {
      expectFooter(fallback, expected)
      // Code still has its colours, in tmux say.
      expect(rgba(fallback.block.syntax!.getStyle("string")!.fg).toInts()).toEqual(expected.syntax.string.toInts())
    } finally {
      fallback.block.syntax?.destroy()
    }
  }
  const theme = await resolveTheme(renderer({ fail: true }), { name: "opencode", mode })
  try {
    expectFooter(theme, expected)
  } finally {
    theme.block.syntax?.destroy()
  }
})

test("uses refreshed background brightness rather than stale mode or ANSI slot zero", async () => {
  for (const colors of [
    terminalColors({}, "light"),
    terminalColors({ defaultBackground: null, palette: ["#000000", ...terminalColors().palette.slice(1)] }),
  ]) {
    const theme = await resolveTheme(renderer({ themeMode: colors.defaultBackground ? "dark" : "light", colors }), {
      name: "system",
    })
    try {
      expectFooter(theme, resolveThemeDocument(parseTheme(generateSystem(colors, "light")), "light"))
    } finally {
      theme.block.syntax?.destroy()
    }
  }
})

test.each(["light", "dark"] as const)("follows physical %s mode over opposite configuration", async (mode) => {
  const expected = resolveThemeDocument(defaultTheme(), mode)
  for (const fail of [false, true]) {
    const theme = await resolveTheme(renderer({ colors: terminalColors({}, mode), themeMode: mode, fail }), {
      mode: mode === "light" ? "dark" : "light",
    })
    try {
      expectFooter(theme, expected)
    } finally {
      theme.block.syntax?.destroy()
    }
  }
})

test.each(["system", "opencode"])(
  "prefers a new renderer mode over cached %s colors after failed probes",
  async (name) => {
    const colors = terminalColors()
    const expected = resolveThemeDocument(
      name === "system" ? parseTheme(generateSystem(colors, "light")) : defaultTheme(),
      "light",
    )
    const input = { colors, fail: false, themeMode: "dark" as "dark" | "light" }
    const term = renderer(input)
    const initial = await resolveTheme(term, { name })
    initial.block.syntax?.destroy()
    input.themeMode = "light"
    input.colors = emptyColors
    for (const fail of [true, false]) {
      input.fail = fail
      const theme = await resolveTheme(term, { name })
      try {
        expectFooter(theme, expected)
      } finally {
        theme.block.syntax?.destroy()
      }
    }
  },
)

test("retains a usable system palette after background-only and empty probes", async () => {
  const input = { colors: terminalColors() }
  const expected = resolveThemeDocument(parseTheme(generateSystem(input.colors, "dark")), "dark")
  const term = renderer(input)
  const initial = await resolveTheme(term, { name: "system" })
  initial.block.syntax?.destroy()
  for (const colors of [{ ...emptyColors, defaultBackground: "#202020" }, emptyColors]) {
    input.colors = colors
    const theme = await resolveTheme(term, { name: "system" })
    try {
      expectFooter(theme, expected)
      expect(rgba(theme.footer.text).intent).toBe("default")
      expect(rgba(theme.entry.reasoning.body).toInts()).toEqual(rgba(initial.entry.reasoning.body).toInts())
    } finally {
      theme.block.syntax?.destroy()
    }
  }
})

test("selected text takes the terminal's own highlight, or the theme's, and always has a fill", async () => {
  const highlight = async (colors: TerminalColors, name: string, mono = false) => {
    const theme = await resolveTheme(renderer({ colors, themeMode: "dark" }), { name }, mono)
    theme.block.syntax?.destroy()
    return theme.highlight
  }
  const own = await highlight(terminalColors(), "opencode")
  expect(own).toEqual({ bg: "#33467c", fg: "#c0caf5" })
  for (const [name, mono] of [["opencode"], ["system"], ["system", true]] as const) {
    const { bg, fg } = await highlight(
      terminalColors({ highlightBackground: null, highlightForeground: null }),
      name,
      mono,
    )
    // The terminal's default as a background would draw nothing.
    expect(rgba(bg).intent).toBe("rgb")
    expect(rgba(bg).a).toBe(1)
    expect(rgba(fg).toInts()).not.toEqual(rgba(bg).toInts())
  }
})

test("keeps the system theme's colours when a probe fails, and takes new ones when the terminal has them", async () => {
  const input = { fail: false, colors: terminalColors() }
  const term = renderer(input)
  const strings = async () => {
    const theme = await resolveTheme(term, { name: "system" })
    const color = theme.block.syntax!.getStyle("string")!.fg!.toInts()
    theme.block.syntax!.destroy()
    return color
  }
  const initial = await strings()
  input.fail = true
  expect(await strings()).toEqual(initial)
  input.fail = false
  input.colors = terminalColors({ palette: Array.from({ length: 256 }, () => "#ff00ff") })
  expect(await strings()).toEqual([255, 0, 255, 255])
})
