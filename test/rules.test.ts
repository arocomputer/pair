// The rules the layout keeps: layers, names, opening comments, links and agent files. `src/README.md` explains them.
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

const root = path.join(import.meta.dir, "..")
const tracked = Bun.spawnSync(["git", "ls-files", "-co", "--exclude-standard"], { cwd: root })
  .stdout.toString()
  .split("\n")
  .filter((file) => file && existsSync(path.join(root, file)))
const code = tracked.filter((file) => /^(src|test)\/.*\.tsx?$/.test(file))
const read = (file: string) => readFileSync(path.join(root, file), "utf8")

/** Lowest first. A file may import from its own layer and the ones before it. */
const layers = [
  "base",
  "config",
  "theme",
  "prompt",
  "context",
  "ui",
  "component",
  "chat",
  "transcript",
  "stream",
  "footer",
  "runtime",
  "cli",
]

test("each layer imports only from itself and the layers below it", () => {
  const rank = (file: string) => {
    const parts = path.relative("src", file).split(path.sep)
    return parts.length === 1 ? layers.length : layers.indexOf(parts[0]!)
  }
  const upward = code
    .filter((file) => file.startsWith("src/"))
    .flatMap((file) =>
      [...read(file).matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g)]
        .map((match) => path.normalize(path.join(path.dirname(file), match[1]!)))
        .filter((to) => to.startsWith("src" + path.sep) && rank(to) > rank(file))
        .map((to) => `${file} imports ${to}`),
    )
  expect(upward).toEqual([])
})

test("every folder in src is a layer, and tests sit in the folder of the layer they cover", () => {
  const folders = (top: string) => [
    ...new Set(
      code
        .filter((file) => file.startsWith(top + "/") && file.split("/").length > 2)
        .map((file) => file.split("/")[1]!),
    ),
  ]
  expect(folders("src").toSorted()).toEqual(layers.toSorted())
  expect(folders("test").filter((folder) => folder !== "fixture" && !layers.includes(folder))).toEqual([])
})

test("files and folders are one lowercase word, and `.test` is the only suffix", () => {
  const odd = code
    // Theme files are named for the themes people set.
    .filter((file) => !file.startsWith("src/theme/assets/"))
    .filter((file) => {
      const parts = file.split("/")
      const name = parts.pop()!
      return !/^[a-z0-9]+(\.test)?\.tsx?$/.test(name) || parts.some((folder) => !/^[a-z0-9]+$/.test(folder))
    })
  expect(odd).toEqual([])
})

test("every source file opens with a comment on what it is for", () => {
  const silent = code
    .filter((file) => file.startsWith("src/"))
    .filter((file) => {
      const first = read(file)
        .split("\n")
        .find((line) => line.trim() && !line.startsWith("#!") && !line.includes("@jsxImportSource"))
      return !first?.startsWith("//") && !first?.startsWith("/*")
    })
  expect(silent).toEqual([])
})

test("every link between the Markdown files points at a file", () => {
  const broken = tracked
    .filter((file) => file.endsWith(".md"))
    .flatMap((page) =>
      [...read(page).matchAll(/\]\((?![a-z]+:|#)([^)#\s]+)[^)]*\)/g)]
        .filter((match) => !existsSync(path.join(root, path.dirname(page), match[1]!)))
        .map((match) => `${page}: ${match[1]}`),
    )
  expect(broken).toEqual([])
})

test("skills and commands name their front matter", () => {
  const skills = tracked.filter((file) => /^\.opencode\/skills\/[^/]+\/SKILL\.md$/.test(file))
  expect(skills).not.toEqual([])
  for (const file of skills) {
    const text = read(file)
    const folder = file.split("/")[2]
    expect(/^name: (.+)$/m.exec(text)?.[1]).toBe(folder)
    expect(text).toMatch(/^description: .+$/m)
  }
  const commands = tracked.filter((file) => /^\.opencode\/commands\/[^/]+\.md$/.test(file))
  expect(commands).not.toEqual([])
  for (const file of commands) expect(read(file)).toMatch(/^description: .+$/m)
})
