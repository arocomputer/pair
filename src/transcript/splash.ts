// The banners: the one the chat starts with, and the one Mini prints on the terminal's own screen when it closes.
import { parseColor, type ColorInput } from "@opentui/core"
import { Locale } from "../base/locale"
import { stringWidth } from "../base/width"
import { mark } from "../base/logo"
import { monoTruncate } from "../chat/mono"
import type { SplashTheme } from "../chat/theme"

const SPLASH_TITLE_LIMIT = 50
const SPLASH_TITLE_FALLBACK = "Untitled session"

type SplashInput = {
  title: string | undefined
  session_id: string
  mono?: boolean
}

type SplashWriterInput = SplashInput & {
  theme: SplashTheme
  showSession?: boolean
}

export type SplashMeta = {
  title: string
  session_id: string
}

type Cell = {
  char: string
  mark: "text" | "full" | "mix" | "top"
}

function cells(line: string): Cell[] {
  const list: Cell[] = []
  for (const char of line) {
    if (char === "_") {
      list.push({ char: " ", mark: "full" })
      continue
    }

    if (char === "^") {
      list.push({ char: "▀", mark: "mix" })
      continue
    }

    if (char === "~") {
      list.push({ char: "▀", mark: "top" })
      continue
    }

    list.push({ char, mark: "text" })
  }

  return list
}

function title(text: string | undefined, mono = false): string {
  if (!text) {
    return SPLASH_TITLE_FALLBACK
  }

  let value = ""
  let gap = false
  for (const char of text.trim()) {
    if (char === " " || char === "\n" || char === "\r" || char === "\t") {
      gap = true
      continue
    }

    if (gap && value.length > 0) {
      value += " "
    }

    value += char
    gap = false
  }

  if (!value) {
    return SPLASH_TITLE_FALLBACK
  }

  return mono ? monoTruncate(value, SPLASH_TITLE_LIMIT, true) : Locale.truncate(value, SPLASH_TITLE_LIMIT)
}

/** Text in a colour, with an optional background, as the terminal's own escape codes. Mono draws no colour. */
export function paint(
  text: string,
  color: ColorInput | undefined,
  input: { bg?: ColorInput; bold?: boolean; mono?: boolean },
) {
  if (input.mono) return text
  // A colour keeps what it means: the terminal's own default, one of its palette, or an exact one.
  const code = (value: ColorInput, layer: 3 | 4) => {
    const rgba = parseColor(value)
    if (rgba.intent === "default") return `${layer}9`
    if (rgba.intent === "indexed") return `${layer}8;5;${rgba.slot}`
    return `${layer}8;2;${rgba.toInts().slice(0, 3).join(";")}`
  }
  const codes = [
    ...(input.bold ? ["1"] : []),
    ...(color ? [code(color, 3)] : []),
    ...(input.bg ? [code(input.bg, 4)] : []),
  ]
  return codes.length ? `\x1b[${codes.join(";")}m${text}\x1b[0m` : text
}

/** Painted text for a terminal without exact colours: each becomes the nearest of its 256. OpenTUI does so on screen. */
export function nearestColors(text: string) {
  return text.replace(/([34])8;2;(\d+);(\d+);(\d+)/g, (_, layer, r, g, b) => {
    const slot = /5;(\d+)/.exec(Bun.color([Number(r), Number(g), Number(b)], "ansi-256")!)![1]
    return `${layer}8;5;${slot}`
  })
}

// One row of the logo: filled cells take the shadow behind them, top halves are drawn in the shadow.
function logo(row: string, color: ColorInput, shadow: ColorInput, mono?: boolean) {
  return cells(row)
    .map((cell) =>
      cell.mark === "full" || cell.mark === "mix"
        ? paint(cell.char, color, { bg: shadow, mono })
        : paint(cell.char, cell.mark === "top" ? shadow : color, { mono }),
    )
    .join("")
}

/**
 * What Mini prints on the terminal's own screen when it closes: the session and the command that continues it. It is
 * plain text, so the terminal wraps and keeps it like any other output.
 */
export function exitText(input: SplashWriterInput): string {
  const meta = splashMeta(input)
  const theme = input.theme
  const logoRows = input.mono ? ["[O]", "   "] : mark
  const session =
    input.showSession === false
      ? ""
      : paint("Session  ", theme.left, input) + paint(meta.title, theme.right, { ...input, bold: true })
  const command =
    paint("Continue ", theme.left, input) + paint(`mini -s ${meta.session_id}`, theme.right, { ...input, bold: true })
  const text = [session, command]
  const rows = logoRows.map((row, index) =>
    [logo(row, theme.left, theme.leftShadow, input.mono), text[index]].filter(Boolean).join("  "),
  )
  return `\n${rows.join("\n")}\n`
}

export function splashMeta(input: SplashInput): SplashMeta {
  return {
    title: title(input.title, input.mono),
    session_id: input.session_id,
  }
}

export function entrySplashLayout(input: { width: number; version: string; detail?: string; mono?: boolean }) {
  const detail = input.detail ?? ""
  const segments = detail.split(/[/\\]/).filter(Boolean)
  const leaf = segments.at(-1) ?? detail
  const separator = input.mono ? " - " : " · "
  const ellipsis = input.mono ? "..." : "…"
  const slash = detail.includes("\\") ? "\\" : "/"
  const paths = segments
    .slice(1)
    .map((_, index) => ellipsis + slash + segments.slice(index + 1).join(slash))
    .reverse()
    .filter((path) => stringWidth(path) < stringWidth(detail))
  let layout = { label: Locale.takeWidth("oc mini", input.width), version: "", path: "", metadata: "" }
  const stages = [
    { label: `${input.mono ? "[O]" : "▪"} oc mini` },
    ...(leaf ? [{ path: leaf }] : []),
    ...(input.version ? [{ version: input.version }] : []),
    ...paths.concat(detail ? [detail] : []).map((path) => ({ path })),
  ]
  // Stop at the first non-fitting stage instead of backfilling lower-priority metadata.
  for (const stage of stages) {
    const next = { ...layout, ...stage }
    const metadata = (next.version ? ` v${next.version}` : "") + (next.path ? separator + next.path : "")
    if (stringWidth(next.label + metadata) > input.width) break
    layout = { ...next, metadata }
  }
  return layout
}
