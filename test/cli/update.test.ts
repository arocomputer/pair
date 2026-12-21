import { expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { requireVersion } from "../../src/cli/startup"
import { checksDisabled, upgradeError } from "../../src/cli/update"
import { tmpdir } from "../fixture/folder"

test("OpenCode 1 is refused, and a build without a version is not", () => {
  expect(() => requireVersion("1.19.6")).toThrow("Pair needs OpenCode 2 or newer, and you have 1.19.6")
  requireVersion("2.0.0")
  requireVersion(undefined)
})

test("a failed update shows OpenCode's error without its frame", () => {
  const output = "┌  Upgrade\n│\n■  Could not detect the installation method.\n│  Pass --method.\n│\n└  Failed\n"
  expect(upgradeError(output)).toBe("Could not detect the installation method.\nPass --method.")
  expect(upgradeError("")).toBe("opencode upgrade failed")
})

test("OpenCode's setting turns update checks off, and the last file that sets it wins", async () => {
  await using folder = await tmpdir()
  expect(await checksDisabled(folder.path)).toBe(false)
  await writeFile(path.join(folder.path, "opencode.json"), '{ "autoupdate": false }')
  expect(await checksDisabled(folder.path)).toBe(true)
  await writeFile(path.join(folder.path, "opencode.jsonc"), '{ "update": "notify", /* ask me */ }')
  expect(await checksDisabled(folder.path)).toBe(false)
})
