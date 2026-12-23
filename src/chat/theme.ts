// Mini's colours, from the chosen theme or the terminal's own palette.
import { RGBA, SyntaxStyle, type CliRenderer, type ColorInput, type TerminalColors } from "@opentui/core"
import { generateSyntax, resolveThemeDocument, themeModes, type ResolvedTheme } from "@opencode/theme/tui"
import { allThemes, defaultTheme, isThemeSource, parseTheme, type ThemeDocumentSource } from "../theme/themes"
import { discoverThemes } from "../theme/discovery"
import { generateSystem, terminalMode } from "../theme/system"
import { configDirectories } from "../base/directories"
import { dedupeWith } from "effect/Array"
import type { Agent, EntryKind, MiniConfig } from "./types"

type Tone = {
  body: ColorInput
  start?: ColorInput
}

export type EntryTheme = Record<EntryKind, Tone>

export type SplashTheme = {
  left: ColorInput
  right: ColorInput
  leftShadow: ColorInput
}

export type FooterTheme = {
  actionSecondaryText: ColorInput
  actionFocusedBg: ColorInput
  actionFocusedText: ColorInput
  formfieldText: ColorInput
  formfieldFocusedBg: ColorInput
  formfieldFocusedText: ColorInput
  selection: ColorInput
  running: ColorInput
  question: ColorInput
  permission: ColorInput
  success: ColorInput
  link: ColorInput
  categorical: ColorInput[]
  warning: ColorInput
  error: ColorInput
  muted: ColorInput
  text: ColorInput
  /** The cursor in every field: the terminal's own, or white, or the colour of text where white would not show. */
  cursor: ColorInput
  shade: ColorInput
  surface: ColorInput
  pane: ColorInput
  border: ColorInput
  line: ColorInput
}

export type BlockTheme = {
  text: ColorInput
  muted: ColorInput
  faint: ColorInput
  warning: ColorInput
  success: ColorInput
  syntax?: SyntaxStyle
  diffHunk: ColorInput
  diffAddedBg: ColorInput
  diffRemovedBg: ColorInput
  diffContextBg: ColorInput
  diffHighlightAdded: ColorInput
  diffHighlightRemoved: ColorInput
  diffLineNumber: ColorInput
  diffAddedLineNumberBg: ColorInput
  diffRemovedLineNumberBg: ColorInput
}

export type MiniTheme = {
  background: ColorInput
  /** Behind and in text that is selected with the mouse. Without `fg` the text keeps its colours. */
  highlight: { bg: ColorInput; fg?: ColorInput }
  footer: FooterTheme
  entry: EntryTheme
  splash: SplashTheme
  block: BlockTheme
}

export const transparent = RGBA.fromValues(0, 0, 0, 0)

const palettes = new WeakMap<CliRenderer, TerminalColors>()
// The terminal's cursor as Mini found it. OpenTUI sets the colour, so asking again later only returns that.
const cursors = new WeakMap<CliRenderer, { color: string; mode: "dark" | "light" }>()

/** The theme's own colours, as OpenCode's full screen draws them. */
function map(theme: ResolvedTheme, mode: "dark" | "light", syntax?: SyntaxStyle, system = false): MiniTheme {
  // V1 system migration serializes colors; restore terminal defaults.
  const exact = (color: RGBA) => {
    if (system && color.equals(theme.text.base)) return RGBA.defaultForeground(color)
    if (system && color.equals(theme.background.base)) return RGBA.defaultBackground(color)
    return color
  }
  syntax?.getAllStyles().forEach((style, name) => {
    syntax.registerStyle(name, {
      ...style,
      fg: style.fg && exact(style.fg),
      // Mini keeps the terminal's background, so the theme's own would show as a box, behind inline code say.
      bg: style.bg && (style.bg.equals(theme.background.base) ? RGBA.defaultBackground(style.bg) : style.bg),
    })
  })

  return {
    background: RGBA.defaultBackground(theme.background.base),
    // Never the terminal's defaults: those draw no fill.
    highlight: { bg: theme.background.selection, fg: theme.text.selection },
    footer: {
      actionSecondaryText: exact(theme.text.action.secondary.base),
      actionFocusedBg: exact(theme.background.action.primary.focused),
      actionFocusedText: exact(theme.text.action.primary.focused),
      formfieldText: exact(theme.text.formfield.base),
      formfieldFocusedBg: exact(theme.background.formfield.focused),
      formfieldFocusedText: exact(theme.text.formfield.focused),
      selection: exact(theme.text.formfield.selected),
      running: exact(theme.hue.interactive[400]),
      question: exact(theme.hue.accent[400]),
      permission: exact(theme.hue.accent[400]),
      success: exact(theme.text.feedback.success.base),
      link: exact(theme.markdown.link),
      categorical: dedupeWith(
        theme.categorical.map((scale) => exact(scale[400])),
        (a, b) => a.equals(b),
      ),
      warning: exact(theme.text.feedback.warning.base),
      error: exact(theme.text.feedback.error.base),
      muted: exact(theme.text.muted),
      text: exact(theme.text.base),
      cursor: mode === "dark" ? RGBA.fromInts(255, 255, 255) : exact(theme.text.base),
      shade: exact(theme.background.raised.base),
      surface: exact(theme.background.raised.base),
      pane: exact(theme.background.raised.high),
      border: exact(theme.border.base),
      line: exact(theme.background.raised.high),
    },
    entry: {
      system: { body: exact(theme.text.muted) },
      user: { body: exact(theme.text.base) },
      assistant: { body: exact(theme.markdown.text) },
      reasoning: { body: exact(theme.text.muted) },
      tool: { body: exact(theme.text.muted), start: exact(theme.text.muted) },
      error: { body: exact(theme.text.feedback.error.base) },
    },
    splash: {
      left: exact(theme.text.muted),
      right: exact(theme.text.base),
      leftShadow: exact(theme.background.raised.base),
    },
    block: {
      text: exact(theme.text.base),
      muted: exact(theme.text.muted),
      faint: exact(theme.text.faint),
      warning: exact(theme.text.feedback.warning.base),
      success: exact(theme.text.feedback.success.base),
      syntax,
      diffHunk: exact(theme.diff.text.hunkHeader),
      diffAddedBg: exact(theme.diff.background.added),
      diffRemovedBg: exact(theme.diff.background.removed),
      diffContextBg: exact(theme.diff.background.context),
      diffHighlightAdded: exact(theme.diff.highlight.added),
      diffHighlightRemoved: exact(theme.diff.highlight.removed),
      diffLineNumber: exact(theme.diff.lineNumber.text),
      diffAddedLineNumberBg: exact(theme.diff.lineNumber.background.added),
      diffRemovedLineNumberBg: exact(theme.diff.lineNumber.background.removed),
    },
  }
}

export const THEME_DARK = map(resolveThemeDocument(parseTheme(defaultTheme()), "dark"), "dark")
export const THEME_LIGHT = map(resolveThemeDocument(parseTheme(defaultTheme()), "light"), "light")

function monoTheme(mode: "dark" | "light"): MiniTheme {
  const foreground = RGBA.defaultForeground(mode === "light" ? "#000000" : "#ffffff")
  const background = RGBA.defaultBackground(mode === "light" ? "#ffffff" : "#000000")
  return {
    background,
    highlight: { bg: RGBA.fromInts(...foreground.toInts()), fg: RGBA.fromInts(...background.toInts()) },
    footer: {
      actionSecondaryText: foreground,
      actionFocusedBg: background,
      actionFocusedText: foreground,
      formfieldText: foreground,
      formfieldFocusedBg: background,
      formfieldFocusedText: foreground,
      selection: foreground,
      running: foreground,
      question: foreground,
      permission: foreground,
      success: foreground,
      link: foreground,
      categorical: [foreground],
      warning: foreground,
      error: foreground,
      muted: foreground,
      text: foreground,
      cursor: foreground,
      shade: background,
      surface: background,
      pane: background,
      border: foreground,
      line: background,
    },
    entry: {
      system: { body: foreground },
      user: { body: foreground },
      assistant: { body: foreground },
      reasoning: { body: foreground },
      tool: { body: foreground },
      error: { body: foreground },
    },
    splash: { left: foreground, right: foreground, leftShadow: background },
    block: {
      text: foreground,
      muted: foreground,
      faint: foreground,
      warning: foreground,
      success: foreground,
      diffHunk: foreground,
      diffAddedBg: background,
      diffRemovedBg: background,
      diffContextBg: background,
      diffHighlightAdded: foreground,
      diffHighlightRemoved: foreground,
      diffLineNumber: foreground,
      diffAddedLineNumberBg: background,
      diffRemovedLineNumberBg: background,
    },
  }
}

export const THEME_MONO = monoTheme("dark")
const THEME_MONO_LIGHT = monoTheme("light")

export async function resolveTheme(
  renderer: CliRenderer,
  config?: MiniConfig["theme"],
  mono = false,
): Promise<MiniTheme> {
  if (mono) {
    const mode = renderer.themeMode ?? (await renderer.waitForThemeMode(300)) ?? config?.mode
    return mode === "light" ? THEME_MONO_LIGHT : THEME_MONO
  }

  const detected = await renderer.getPalette({ size: 256 }).catch(() => undefined)
  // A transient OSC timeout must not swap the terminal's own colours for others.
  const colors =
    (detected?.defaultBackground ?? detected?.palette[0]) && (detected?.defaultForeground ?? detected?.palette[7])
      ? detected
      : palettes.get(renderer)
  if (colors) palettes.set(renderer, colors)
  // Mini stays transparent: fresh OSC 11 wins, but cached colors must not override a new renderer mode.
  const mode =
    (detected && terminalMode(detected)) ??
    renderer.themeMode ??
    (colors && terminalMode(colors)) ??
    (config?.mode === "light" ? "light" : "dark")
  const name = config?.name ?? "opencode"
  const resolved = await themeSource(name, colors, mode)
    .then((source) => {
      const document = parseTheme(source, name)
      // Mini keeps the terminal background, so the opposite theme mode is not a safe fallback.
      if (themeModes(document).includes(mode)) return resolveThemeDocument(document, mode)
    })
    .catch(() => undefined)
  const theme = resolved ?? resolveThemeDocument(parseTheme(defaultTheme()), mode)
  const mapped = map(
    theme,
    mode,
    renderer.isDestroyed ? undefined : generateSyntax(theme, renderer.nativeScene),
    name === "system" && colors !== undefined && resolved !== undefined,
  )
  if (colors?.cursorColor && !cursors.has(renderer)) cursors.set(renderer, { color: colors.cursorColor, mode })
  const cursor = cursors.get(renderer)
  return {
    ...mapped,
    // One from before the terminal went from dark to light may not show.
    footer: cursor?.mode === mode ? { ...mapped.footer, cursor: cursor.color } : mapped.footer,
    // Selected text looks as it does in the rest of the terminal, when the terminal says how.
    highlight: colors?.highlightBackground
      ? { bg: colors.highlightBackground, fg: colors.highlightForeground ?? undefined }
      : mapped.highlight,
    background: RGBA.defaultBackground(colors?.defaultBackground ?? theme.background.base),
  }
}

async function themeSource(
  name: string,
  colors: TerminalColors | undefined,
  mode: "dark" | "light",
): Promise<ThemeDocumentSource> {
  if (name === "system" && colors) return generateSystem(colors, mode)
  const { Global } = await import("@opencode/util/global")
  const custom = await discoverThemes(
    configDirectories(process.env.OPENCODE_CONFIG_DIR ?? Global.Path.config, process.cwd()),
  )
  const source = custom[name] ?? allThemes()[name] ?? defaultTheme()
  return isThemeSource(source) ? source : defaultTheme()
}

/** An agent's own colour, or the theme's colour for its place in the list. */
export function agentColor(theme: FooterTheme, agents: Agent[], id: string | undefined, mono: boolean): ColorInput {
  const visible = agents.filter((agent) => !agent.hidden)
  const index = visible.findIndex((agent) => agent.id === id)
  const color = visible[index]?.color
  if (!mono && color) return RGBA.fromHex(color)
  return theme.categorical[Math.max(0, index) % theme.categorical.length]!
}
