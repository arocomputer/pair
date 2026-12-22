/** @jsxImportSource @opentui/solid */
// How a diff is coloured.
import { expect, test } from "bun:test"
import { getTreeSitterClient, RGBA, SyntaxStyle } from "@opentui/core"
import { testRender, useRenderer } from "@opentui/solid"
import { PatchDiff } from "../../src/component/patch"

test("a code block that a change adds does not colour the rows it removes", async () => {
  const [text, code] = [RGBA.fromInts(255, 255, 255), RGBA.fromInts(0, 255, 0)]
  const rows = [" Title", " ", "+```", "+added", " ", "-removed", "+more", "+```"]
  function View() {
    const style = SyntaxStyle.fromStyles(
      { default: { fg: text }, "markup.raw": { fg: code }, "markup.raw.block": { fg: code } },
      useRenderer().nativeScene,
    )
    return (
      <PatchDiff
        diff={`--- a.md\n+++ a.md\n@@ -1,4 +1,7 @@\n${rows.join("\n")}\n`}
        filetype="markdown"
        view="unified"
        syntaxStyle={style}
        fg={text}
        hunkFg={text}
        lineNumberBg="transparent"
      />
    )
  }
  await getTreeSitterClient().preloadParser("markdown")
  const app = await testRender(() => <View />, { width: 40, height: 10 })
  const colour = (word: string) =>
    app
      .captureSpans()
      .lines.flatMap((line) => line.spans)
      .find((span) => span.text.includes(word))
      ?.fg.toInts()
      .slice(0, 3)
  try {
    for (let wait = 0; wait < 100 && colour("more")?.[0] !== 0; wait++) {
      await app.renderOnce()
      await Bun.sleep(10)
    }
    expect([colour("added"), colour("more")]).toEqual([
      [0, 255, 0],
      [0, 255, 0],
    ])
    expect(colour("removed")).toEqual([255, 255, 255])
  } finally {
    app.renderer.destroy()
  }
})
