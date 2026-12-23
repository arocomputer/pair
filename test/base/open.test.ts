// Which browser a link goes to.
import { expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { openLink } from "../../src/base/open"

test("a link goes to $BROWSER, and one it can't open is an error", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "mini-open-"))
  try {
    const browser = path.join(folder, "browser")
    await Bun.write(browser, `#!/bin/sh\nprintf %s "$1" > "${folder}/url"\n`)
    await chmod(browser, 0o755)
    await openLink("https://example.com/a?b=c&d", browser)
    expect(await readFile(path.join(folder, "url"), "utf8")).toBe("https://example.com/a?b=c&d")

    await Bun.write(browser, "#!/bin/sh\nexit 3\n")
    await expect(openLink("https://example.com", browser)).rejects.toThrow("could not open")
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
