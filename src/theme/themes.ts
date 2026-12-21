// The themes Pair comes with, and reading the ones people write themselves.
import {
  migrateV1,
  migrateV1NewDesigns,
  parseThemeDocument,
  type ThemeDocument,
  type ModeDefinition,
} from "@opencode/theme/tui"
import { DEFAULT_THEMES, type ThemeV1Json } from "./v1"
import opencodeClassic from "./assets/v2/opencode-classic.json" with { type: "json" }
import opencode from "./assets/v2/opencode.json" with { type: "json" }

export { DEFAULT_THEMES, type Theme, type ThemeV1Json } from "./v1"

export type ThemeDocumentSource = Record<string, unknown>

const parsed = { current: new WeakMap<object, ThemeDocument>(), newDesigns: new WeakMap<object, ThemeDocument>() }
type BothModes = ThemeDocument & {
  readonly light: ModeDefinition
  readonly dark: ModeDefinition
}
let opencodeTheme: BothModes | undefined
let opencodeClassicTheme: BothModes | undefined

/** The default "opencode" theme. */
export function defaultTheme() {
  opencodeTheme ??= parseThemeDocument(opencode, "opencode") as BothModes
  return opencodeTheme
}

/** The previous "opencode" theme, offered as "opencode-classic". */
export function classicTheme() {
  opencodeClassicTheme ??= parseThemeDocument(opencodeClassic, "opencode-classic") as BothModes
  return opencodeClassicTheme
}

/** Every built-in theme by name. `system` stands for the terminal's own colours and starts as the default theme. */
export function allThemes(): Record<string, ThemeDocumentSource> {
  const themes: Record<string, ThemeDocumentSource> = {
    ...DEFAULT_THEMES,
    opencode: defaultTheme(),
    "opencode-classic": classicTheme(),
  }
  return { ...themes, system: themes.system ?? themes.opencode }
}

export function isThemeSource(source: unknown): source is ThemeDocumentSource {
  if (typeof source !== "object" || source === null || Array.isArray(source)) return false
  return "theme" in source || "base" in source
}

export function parseTheme(source: ThemeDocumentSource, name = "theme", options: { newDesigns?: boolean } = {}) {
  const cache = options.newDesigns ? parsed.newDesigns : parsed.current
  const cached = cache.get(source)
  if (cached) return cached

  const migrate = options.newDesigns ? migrateV1NewDesigns : migrateV1
  const document = "theme" in source ? migrate(source as ThemeV1Json) : parseThemeDocument(source, name)

  cache.set(source, document)
  return document
}
