import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { entrySplashLayout, exitText, nearestColors } from "../../src/transcript/splash"
import { stringWidth } from "../../src/base/width"

const preview = "1.18.4-preview.abcd1234567890"
const marker = "▪"
const sessionID = "ses_fac1eb1b0ffeOk15TDttH2E1Oy"
const theme = {
  left: RGBA.fromIndex(8, "#666666"),
  right: RGBA.defaultForeground("#cccccc"),
  leftShadow: RGBA.defaultBackground("#111111"),
}

test.each([
  { width: 20, mono: false, version: "local", expected: `${marker} oc mini` },
  { width: 22, mono: false, version: "local", expected: `${marker} oc mini · oc-mini-v2` },
  { width: 29, mono: false, version: "local", expected: `${marker} oc mini vlocal · oc-mini-v2` },
  { width: 31, mono: false, version: "local", expected: `${marker} oc mini vlocal · …/oc-mini-v2` },
  { width: 20, mono: false, version: preview, expected: `${marker} oc mini` },
  { width: 24, mono: false, version: preview, expected: `${marker} oc mini · oc-mini-v2` },
  { width: 24, mono: true, version: preview, expected: "[O] oc mini - oc-mini-v2" },
  { width: 32, mono: false, version: preview, expected: `${marker} oc mini · oc-mini-v2` },
])("entry progressively admits the basename, whole version, and parent directories (%o)", (input) => {
  const layout = entrySplashLayout({ ...input, detail: "~/src/wt/oc-mini-v2" })
  expect(layout.label + layout.metadata).toBe(input.expected)
})

test.each([undefined, "", "/", "~/", "C:\\projects\\mini\\"])(
  "entry handles absent and root locations (%s)",
  (detail) => {
    const layout = entrySplashLayout({ width: 80, version: "local", detail })
    expect(layout.metadata).toBe(" vlocal" + (detail ? ` · ${detail}` : ""))
  },
)

test.each([false, true])("entry layout preserves admitted information at every width (mono=%s)", (mono) => {
  const suffix = (value: string) =>
    value
      .replace(/^(?:…|\.\.\.)[/\\]/, "")
      .replace(/[\\/]+/g, "/")
      .replace(/\/$/, "")
  for (const detail of [
    undefined,
    "",
    "/",
    "~/",
    "x/y",
    "a/b/c",
    "~/src/wt/oc-mini-v2",
    "C:\\projects\\mini\\",
    "/home/研究/画面/界e\u0301🙂",
    "~/project-directory-that-cannot-meaningfully-fit",
  ]) {
    for (const version of ["", "local", preview]) {
      let previous = entrySplashLayout({ width: 0, detail, version, mono })
      for (let width = 1; width <= 160; width++) {
        const layout = entrySplashLayout({ width, detail, version, mono })
        expect(stringWidth(layout.label + layout.metadata)).toBeLessThanOrEqual(width)
        expect(layout.version === "" || layout.version === version).toBe(true)
        if (previous.version) expect(layout.version).toBe(previous.version)
        if (previous.path) {
          expect(layout.path).not.toBe("")
          expect(suffix(layout.path)).toEndWith(suffix(previous.path))
        }
        if (layout.version && detail) expect(layout.path).not.toBe("")
        if (layout.path) expect(suffix(detail!)).toEndWith(suffix(layout.path))
        const marked = `${mono ? "[O]" : marker} oc mini`
        expect(layout.label).toBe(stringWidth(marked) <= width ? marked : "oc mini".slice(0, width))
        previous = layout
      }
      expect(previous.path).toBe(detail ?? "")
      expect(previous.version).toBe(version)
    }
  }
})

test.each([false, true])("entry skips abbreviated paths that are longer than the full path (mono=%s)", (mono) => {
  const label = `${mono ? "[O]" : marker} oc mini`
  const metadata = mono ? " vlocal - a/b/c" : " vlocal · a/b/c"
  expect(
    entrySplashLayout({ width: stringWidth(label + metadata), version: "local", detail: "a/b/c", mono }),
  ).toMatchObject({ label, metadata, path: "a/b/c" })
})

test.each([false, true])("the exit text keeps the whole resume command on one line (mono=%s)", (mono) => {
  const text = exitText({ title: "Review mini layout", session_id: sessionID, theme, mono })
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "")
  expect(plain.split("\n").some((row) => row.endsWith(`Continue mini -s ${sessionID}`))).toBe(true)
  expect(plain).toContain("Session  Review mini layout")
  if (mono) expect(text).not.toMatch(/[^\n\x20-\x7e]/)
})

test("the exit text leaves the session out when asked", () => {
  const text = exitText({ title: "Review mini layout", session_id: sessionID, theme, mono: true, showSession: false })
  expect(text).not.toContain("Review mini layout")
  expect(text).toContain(`mini -s ${sessionID}`)
})

test("the exit text paints in the colours the theme means: default, palette or exact", () => {
  const text = exitText({ title: "Review mini layout", session_id: sessionID, theme })
  // The command in the terminal's own foreground, the labels in palette colour 8, the logo's shadow in its background.
  expect(text).toContain(`\x1b[1;39mmini -s ${sessionID}`)
  expect(text).toContain("\x1b[38;5;8mContinue ")
  expect(text).toContain(";49m")
})

test("a terminal without exact colours gets the nearest of its 256", () => {
  expect(nearestColors("\x1b[1;38;2;255;0;0;48;2;0;0;0mred\x1b[0m \x1b[39mplain")).toBe(
    "\x1b[1;38;5;196;48;5;16mred\x1b[0m \x1b[39mplain",
  )
})
