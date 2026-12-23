// Find the theme files in the settings folders.
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

export async function discoverThemes(directories: string[]) {
  const result: Record<string, unknown> = {}
  for (const directory of directories) {
    const themeDirectory = path.join(directory, "themes")
    const entries = await readdir(themeDirectory, { withFileTypes: true }).catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return []
      return Promise.reject(error)
    })
    const files = entries
      .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && path.extname(entry.name) === ".json")
      .map((entry) => path.join(themeDirectory, entry.name))
      .sort()
    for (const file of files) {
      const text = await readFile(file, "utf8")
      try {
        result[path.basename(file, ".json")] = JSON.parse(text) as unknown
      } catch (cause) {
        throw new Error(`a theme file isn't valid JSON\n${file}`, { cause })
      }
    }
  }
  return result
}
