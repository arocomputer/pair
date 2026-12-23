import { expect, test } from "bun:test"
import { lstat, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { openConfig } from "../../src/cli/config"

async function withConfig(
  text: string | undefined,
  run: (file: string, config: ReturnType<typeof openConfig>) => Promise<void>,
) {
  const dir = await mkdtemp(path.join(tmpdir(), "mini-config-"))
  const file = path.join(dir, "cli.json")
  try {
    if (text !== undefined) await writeFile(file, text)
    await run(file, openConfig({ config: dir, state: dir }))
  } finally {
    await rm(dir, { recursive: true })
  }
}

test("an update keeps comments and every setting it did not change", () =>
  withConfig('{\n  // my theme\n  "theme": { "name": "nord" },\n  "future": 1\n}\n', async (file, config) => {
    await config.update((draft) => {
      draft.mini = { ...draft.mini, replay: false }
    })
    const text = await readFile(file, "utf8")
    expect(text).toContain("// my theme")
    expect(text).toContain('"future": 1')
    expect((await config.get()).info.mini?.replay).toBe(false)
    expect((await config.get()).info.theme?.name).toBe("nord")
  }))

test("a broken file says what is wrong and where, and is left as it is", () =>
  withConfig('{\n  "mouse": true\n  "theme": {}\n}', async (file, config) => {
    const said = `cli.json isn't valid JSON: comma expected\n${file}:3:3`
    await expect(config.get()).rejects.toThrow(said)
    await expect(config.update(() => {})).rejects.toThrow(said)
    expect(await readFile(file, "utf8")).toContain("true\n")
  }))

test("an empty file has no settings, and can be given some", () =>
  withConfig("", async (_, config) => {
    expect(await config.get()).toEqual({ info: {}, ignored: [] })
    expect((await config.update((draft) => void (draft.mouse = false))).mouse).toBe(false)
    expect((await config.get()).info).toEqual({ mouse: false })
  }))
test("an update creates the file when there is none", () =>
  withConfig(undefined, async (file, config) => {
    await config.update((draft) => {
      draft.mini = { replay: false }
    })
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ mini: { replay: false } })
  }))

test("an update writes through a link and keeps it", () =>
  withConfig("{}", async (file, config) => {
    await rename(file, `${file}.dotfiles`)
    await symlink(`${file}.dotfiles`, file)
    await config.update((draft) => {
      draft.mini = { replay: false }
    })
    expect((await lstat(file)).isSymbolicLink()).toBe(true)
    expect(JSON.parse(await readFile(`${file}.dotfiles`, "utf8"))).toEqual({ mini: { replay: false } })
  }))

test("a value Mini does not know is left out by name, and stays in the file", () =>
  withConfig(
    '{ "terminal": { "title": false, "copy": "telepathy" }, "mouse": 3, "keybinds": { "app.exit": [1, 2] } }',
    async (file, config) => {
      const { info, ignored } = await config.get()
      expect(info.terminal).toEqual({ title: false })
      expect(ignored.toSorted()).toEqual(["keybinds.app.exit", "mouse", "terminal.copy"])
      await config.update((draft) => {
        draft.mini = { replay: false }
      })
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
        terminal: { copy: "telepathy" },
        mini: { replay: false },
      })
    },
  ))

test("the copy modes OpenCode has are known", () =>
  withConfig('{ "terminal": { "copy": "both" } }', async (_, config) => {
    expect(await config.get()).toEqual({ info: { terminal: { copy: "both" } }, ignored: [] })
  }))
