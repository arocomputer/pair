// The folders settings and themes are read from.
import path from "node:path"

/** Where settings and themes can be: the global folder, then every `.opencode` folder from the root down to `cwd`. */
export function configDirectories(config: string, cwd: string) {
  return [...new Set([config, ...ancestors(cwd).map((directory) => path.join(directory, ".opencode"))])]
}

function ancestors(cwd: string) {
  const directories: string[] = []
  for (let current = path.resolve(cwd); ; current = path.dirname(current)) {
    directories.push(current)
    if (path.dirname(current) === current) break
  }
  return directories.reverse()
}
