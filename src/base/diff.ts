// Split patches into parts that draw quickly.
export interface PatchHunk {
  readonly patch: string
  readonly header?: string
  readonly rows?: number
}

export interface AddedPatchChunk {
  readonly patch: string
  readonly lines: readonly string[]
  readonly rows: number
}

/**
 * Splits a new-file patch into chunks of `size` lines, each a valid patch with its own `@@ -0,0 +start,count @@`
 * header. Returns undefined for anything else: patches with context or removed lines would need old and new line
 * numbers recomputed at every cut, so they are not split.
 */
export function splitAddedPatch(patch: string, size: number): AddedPatchChunk[] | undefined {
  const header = /^@@ -0,0 \+1,(\d+) @@[^\n]*\n/m.exec(patch)
  if (!header) return
  const count = Number(header[1])
  const lines = patch
    .slice(header.index + header[0].length)
    .replace(/\n$/, "")
    .split("\n")
  const marker = lines.at(-1)?.startsWith("\\ No newline at end of file") ? lines.pop() : undefined
  if (lines.length !== count || lines.some((line) => !line.startsWith("+"))) return
  const prefix = patch.slice(0, header.index)
  return Array.from({ length: Math.ceil(count / size) }, (_, index) => {
    const start = index * size
    const slice = lines.slice(start, start + size)
    return {
      patch: `${prefix}@@ -0,0 +${start + 1},${slice.length} @@\n${slice.join("\n")}${marker && start + size >= count ? `\n${marker}` : ""}`,
      lines: slice,
      rows: slice.length,
    }
  })
}

export function splitPatchHunks(patch: string): PatchHunk[] {
  const starts = [...patch.matchAll(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/gm)].map((match) => match.index)
  if (starts.length <= 1) return [{ patch }]

  const prefix = patch.slice(0, starts[0])
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? patch.length
    const lineEnd = patch.indexOf("\n", start)
    return {
      header: patch.slice(start, lineEnd === -1 ? end : lineEnd),
      patch: prefix + patch.slice(start, end),
      rows: splitRows(patch.slice(start, end)),
    }
  })
}

function splitRows(hunk: string) {
  const lines = hunk.replace(/\n$/, "").split("\n").slice(1)
  let rows = 0
  let index = 0

  while (index < lines.length) {
    const prefix = lines[index][0]
    if (prefix === " " || !prefix) {
      rows++
      index++
      continue
    }
    if (prefix === "\\") {
      index++
      continue
    }

    let additions = 0
    let deletions = 0
    while (index < lines.length && (lines[index][0] === "+" || lines[index][0] === "-")) {
      if (lines[index][0] === "+") additions++
      if (lines[index][0] === "-") deletions++
      index++
    }
    rows += Math.max(additions, deletions)
  }

  return rows
}

/** The first `limit` rows of a patch, still a valid patch, and how many rows were left out. */
export function clipPatch(patch: string, limit: number) {
  const starts = [...patch.matchAll(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/gm)]
  const hunks = starts.map((match, index) => {
    const rows = patch
      .slice(match.index + match[0].length + 1, starts[index + 1]?.index)
      .replace(/\n$/, "")
      .split("\n")
    return { match, rows }
  })
  const total = hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0)
  if (total <= limit) return { patch, hidden: 0 }
  let left = limit
  const kept = hunks.flatMap(({ match, rows }) => {
    const slice = rows.slice(0, left)
    left -= slice.length
    if (slice.length === 0) return []
    const size = (other: string) => slice.filter((row) => !row.startsWith(other) && !row.startsWith("\\")).length
    return [`@@ -${match[1]},${size("+")} +${match[2]},${size("-")} @@${match[3]}\n${slice.join("\n")}\n`]
  })
  return { patch: patch.slice(0, starts[0]!.index) + kept.join(""), hidden: total - limit }
}

/** The patch with at most `keep` unchanged rows around each change. A hunk whose changes are then far apart is split. */
export function trimContext(patch: string, keep: number) {
  const starts = [...patch.matchAll(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/gm)]
  if (starts.length === 0) return patch
  const hunks = starts.flatMap((match, index) => {
    const rows = patch
      .slice(match.index + match[0].length + 1, starts[index + 1]?.index)
      .replace(/\n$/, "")
      .split("\n")
    const changed = rows.map((row) => /^[+\-\\]/.test(row))
    const kept = rows.map((_, at) => changed.slice(Math.max(0, at - keep), at + keep + 1).some(Boolean))
    let [before, after] = [Number(match[1]), Number(match[2])]
    const out: string[] = []
    for (let at = 0; at < rows.length;) {
      const end = kept.indexOf(!kept[at], at)
      const slice = rows.slice(at, end === -1 ? undefined : end)
      const size = (other: string) => slice.filter((row) => !row.startsWith(other) && !row.startsWith("\\")).length
      const [old, now] = [size("+"), size("-")]
      if (kept[at]) out.push(`@@ -${before},${old} +${after},${now} @@${match[3]}\n${slice.join("\n")}\n`)
      before += old
      after += now
      at += slice.length
    }
    return out
  })
  return patch.slice(0, starts[0]!.index) + hunks.join("")
}
