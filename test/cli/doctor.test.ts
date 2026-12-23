import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Writable } from "node:stream"
import { checkServer, checkSettings, report, type Check } from "../../src/cli/doctor"
import { VERSION } from "../../src/cli/version"

function drawn(checks: Check[], columns?: number) {
  let text = ""
  const output = new Writable({
    write(chunk, _, done) {
      text += chunk
      done()
    },
  })
  report(checks, Object.assign(output, { columns }))
  return text.trimEnd().split("\n")
}

async function withFolder(files: Record<string, string>, run: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(path.join(tmpdir(), "mini-doctor-"))
  try {
    await mkdir(path.join(folder, "themes"))
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(folder, name), text)
    await run(folder)
    // It only looks.
    expect((await readdir(folder)).toSorted()).toEqual(
      [...Object.keys(files).filter((name) => !name.includes("/")), "themes"].toSorted(),
    )
  } finally {
    await rm(folder, { recursive: true })
  }
}

test("only trouble is marked, with what to do below it, and the last line counts it", () => {
  expect(
    drawn([
      { name: "OpenCode", found: "2.6.7" },
      { name: "Server", found: "old", trouble: "warning", more: "restart it" },
      { name: "Settings", found: "broken", trouble: "problem", more: "cli.json:3:3" },
    ]),
  ).toEqual([
    `┌  mini ${VERSION}`,
    "│",
    "│  OpenCode   2.6.7",
    "▲  Server     old",
    "│             restart it",
    "■  Settings   broken",
    "│             cli.json:3:3",
    "│",
    "└  1 problem, 1 warning",
  ])
  expect(drawn([{ name: "OpenCode", found: "2.6.7" }]).at(-1)).toBe("└  No problems found")
})

test("a long row wraps inside the frame", () => {
  const rows = drawn([{ name: "Server", found: "one two three four five six seven" }], 35)
  expect(rows.slice(2, 4)).toEqual(["│  Server   one two three four five", "│           six seven"])
})

test("a broken cli.json is a problem, and values and themes Mini doesn't know are warnings", async () => {
  const check = (folder: string) => checkSettings({ config: folder, state: folder }, folder)
  await withFolder({ "cli.json": '{ "mouse": true "theme": {} }' }, async (folder) => {
    expect(await check(folder)).toMatchObject([
      { found: "cli.json isn't valid JSON: comma expected", trouble: "problem" },
    ])
  })
  await withFolder({ "cli.json": '{ "mouse": 3, "theme": { "name": "nope" } }' }, async (folder) => {
    expect(await check(folder)).toMatchObject([
      { found: "Mini doesn't know the value of mouse", trouble: "warning" },
      { found: "there is no theme called nope", trouble: "warning" },
    ])
  })
})

test("a broken theme file is named, as it keeps every theme from loading", () =>
  withFolder({ "cli.json": '{ "theme": { "name": "nord" } }', "themes/mine.json": "{" }, async (folder) => {
    const theme = (await checkSettings({ config: folder, state: folder }, folder))[1]
    expect(theme?.trouble).toBe("warning")
    expect(theme?.more).toContain(path.join(folder, "themes/mine.json"))
  }))

test("a server is fine when it isn't running, and not when it is another version or doesn't answer", async () => {
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ version: "2.6.6", pid: process.pid }) })
  const service = (pid: number, url = server.url.href) => JSON.stringify({ version: "2.6.6", pid, url })
  try {
    await withFolder(
      {
        up: service(process.pid),
        torn: "{",
        gone: service(2 ** 30),
        silent: service(process.pid, "http://127.0.0.1:1"),
      },
      async (folder) => {
        const check = (name: string) => checkServer("2.6.7", path.join(folder, name))
        expect(await check("none")).toEqual({ name: "Server", found: "not running · Mini starts it" })
        expect(await check("gone")).toEqual({ name: "Server", found: "not running · Mini starts it" })
        expect(await check("torn")).toEqual({ name: "Server", found: "not running · Mini starts it" })
        expect(await check("silent")).toMatchObject({ found: "doesn't answer", trouble: "warning" })
        expect(await check("up")).toMatchObject({
          found: "2.6.6 is running, and 2.6.7 is installed",
          trouble: "warning",
        })
        expect(await checkServer("2.6.6", path.join(folder, "up"))).toEqual({
          name: "Server",
          found: "running · 2.6.6",
        })
      },
    )
  } finally {
    await server.stop(true)
  }
})
