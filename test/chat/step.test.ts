import { expect, test } from "bun:test"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { liveRows } from "../../src/footer/live"
import { editedTotal, exploredTitle, liveStep, scriptCalls, stepMatters, toolBody } from "../../src/chat/step"
import { clipPatch, joinPatches } from "../../src/base/diff"
import { toolPart } from "../fixture/tool"

type Completed = Extract<SessionMessageAssistantTool["state"], { status: "completed" }>

function done(name: string, input: Completed["input"], metadata: Completed["metadata"] = {}, text = "") {
  return toolPart(name, { status: "completed", input, metadata, content: [{ type: "text", text }] })
}

function failed(name: string, input: Completed["input"], message: string, metadata = {}) {
  return toolPart(name, { status: "error", input, metadata, error: { type: "unknown", message } })
}

function steps(part: SessionMessageAssistantTool, full = false) {
  const body = toolBody(part, "/work", full)
  if (body.type !== "structured" || body.snapshot.kind !== "steps") throw new Error("expected steps")
  return body.snapshot.items
}

test("a command says how it ended, and keeps the end of its output only when it failed", () => {
  const output = Array.from({ length: 20 }, (_, index) => `row ${index + 1}`).join("\n")
  expect(steps(done("shell", { command: "bun test" }, { exit: 0 }, output))).toMatchObject([
    { mark: "passed", title: "Ran bun test", output: undefined },
  ])
  // Without an exit code there is nothing to say how it went.
  expect(steps(done("shell", { command: "bun test" }, {}, output))).toMatchObject([{ mark: "done" }])
  const [step] = steps(done("shell", { command: "bun test", workdir: "/work/app" }, { exit: 2 }, output))
  expect(step).toMatchObject({ mark: "failed", detail: "in app · exit 2" })
  expect(step!.output!.split("\n")).toEqual([
    "… 12 more lines above",
    ...Array.from({ length: 8 }, (_, index) => `row ${index + 13}`),
  ])
  expect(steps(done("shell", { command: "bun test" }, { exit: 0 }, output), true)[0]!.output).toBe(output)
})

test("a progress bar leaves only its last state", () => {
  const part = done("shell", { command: "x" }, { exit: 1 }, "\r10%\r\u001b[32m90%\u001b[0m\r\nend\r\n")
  expect(steps(part)[0]!.output).toBe("90%\nend")
})

test("a command that timed out or moved to the background says so", () => {
  expect(steps(done("shell", { command: "x" }, { status: "timeout" }))[0]).toMatchObject({
    mark: "failed",
    detail: "timed out",
  })
  expect(steps(done("shell", { command: "x" }, { status: "running", shellID: "sh" }))[0]).toMatchObject({
    mark: "note",
    detail: "running in the background",
  })
})

test("a patch prints each file, with a diff for all but the deleted ones", () => {
  const patch = "--- a.ts\n+++ a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+++ two\n"
  const items = steps(
    done(
      "patch",
      {},
      {
        files: [
          { file: "a.ts", status: "modified", patch },
          { file: "b.ts", status: "added", patch: "@@ -0,0 +1 @@\n+x\n" },
          { file: "c.ts", status: "deleted", patch: "@@ -1 +0,0 @@\n-x\n" },
        ],
      },
    ),
  )
  expect(items).toMatchObject([
    { mark: "changed", title: "a.ts", added: 2, removed: 1, diff: { patch } },
    { mark: "created", title: "b.ts", added: 1 },
    { mark: "deleted", title: "c.ts", removed: 1 },
  ])
  expect(items.map((item) => item.diff !== undefined)).toEqual([true, true, false])
})

test("a written file shows its first rows as added, and all of them when opened", () => {
  const content = Array.from({ length: 12 }, (_, index) => `row ${index + 1}\n`).join("")
  const write = done("write", { path: "a.ts", content }, {}, "Created file successfully: a.ts")
  const step = steps(write)[0]!
  expect(step).toMatchObject({ mark: "created", title: "a.ts", added: 12, hidden: 2 })
  expect(step.diff!.patch).toContain("@@ -0,0 +1,10 @@\n+row 1\n")
  expect(step.diff!.patch).not.toContain("row 11")
  expect(steps(write, true)[0]!.diff!.patch).toEndWith("+row 12\n")
})

test("a file written over another is never shown as added, nor one OpenCode says nothing about", () => {
  for (const output of ["Wrote file successfully: a.ts", ""]) {
    const write = done("write", { path: "a.ts", content: "one\ntwo\n" }, {}, output)
    expect(steps(write)).toEqual([{ mark: "changed", title: "a.ts", note: "2 lines" }])
    expect(steps(write, true)[0]!.diff!.patch).toEndWith("@@ -1,2 +1,2 @@\n one\n two\n")
  }
})

test("a failure keeps its reason short and off the name it repeats", () => {
  expect(steps(failed("read", { path: "a.ts" }, "File not found: a.ts"))[0]).toMatchObject({
    mark: "failed",
    title: "Read a.ts",
    detail: "File not found",
  })
  expect(steps(failed("shell", { command: "x" }, "Tool execution interrupted"))[0]!.detail).toBe("stopped")
  expect(steps(failed("mcp_thing", {}, "long ".repeat(40)))[0]!.output).toBe("long ".repeat(40).trim())
})

test("calls that gather context share one row: a few by name, more as a count, folders only counted", () => {
  const read = (path: string) => done("read", { path: `/work/${path}` })
  const grep = done("grep", { pattern: "x" })
  expect(exploredTitle([read("a.ts"), read("a.ts"), grep], "/work")).toBe('Read a.ts, searched for "x"')
  const more = [done("glob", { pattern: "y" }), done("webfetch", { url: "https://bun.sh/docs" }), done("list", {})]
  expect(exploredTitle([read("a"), read("b"), read("c"), grep, ...more], "/work")).toBe(
    "Read 3 files, fetched bun.sh/docs, searched for 2 patterns, looked in 1 folder",
  )
})

test("a call whose input is still being written has no path yet", () => {
  expect(liveStep(toolPart("write", { status: "streaming", input: "" }))).toMatchObject({ text: "" })
  expect(liveStep(toolPart("write", { status: "running", input: { path: "a.ts" }, metadata: {} }))).toMatchObject({
    verb: "Writing",
    text: "a.ts",
  })
})

test("Quiet keeps changes and failures", () => {
  expect(
    [
      done("edit", { path: "a" }),
      done("shell", { command: "x" }, { exit: 1 }),
      failed("read", {}, "no"),
      done("shell", { command: "x" }, { exit: 0 }),
      done("read", { path: "a" }),
    ].map(stepMatters),
  ).toEqual([true, true, true, false, false])
})

test("the rows above the prompt stay few, and give way in a short terminal", () => {
  const rows = (count: number, height: number) =>
    liveRows({
      steps: Array.from({ length: count }, (_, index) => ({ text: `${index}` })),
      height,
      width: 80,
      now: 0,
      gap: 1,
    })
  expect(rows(9, 40)).toMatchObject({ hidden: 6, height: 5 })
  expect(rows(9, 8).height).toBe(0)
})

test("a long patch is cut to rows that still make a valid patch", () => {
  const rows = Array.from({ length: 30 }, (_, index) => `+${index}`)
  const patch = `--- a\n+++ a\n@@ -1,1 +1,2 @@ first\n one\n+two\n@@ -9,1 +10,31 @@\n nine\n${rows.join("\n")}\n`
  expect(clipPatch(patch, 5)).toEqual({
    patch: "--- a\n+++ a\n@@ -1,1 +1,2 @@ first\n one\n+two\n@@ -9,1 +10,3 @@\n nine\n+0\n+1\n",
    hidden: 28,
  })
})

test("code run by execute reads as the calls it made: live, as results, and in Quiet", () => {
  const calls = (...toolCalls: object[]) => ({ toolCalls }) as Completed["metadata"]
  const running = toolPart("execute", {
    status: "running",
    input: { code: "" },
    metadata: calls(
      { tool: "read", status: "completed", input: { path: "/work/README.md" } },
      { tool: "shell", status: "running", input: { command: "git ls-files" } },
    ) as Record<string, never>,
  })
  expect(scriptCalls(running).map((call) => [call.name, call.state.status])).toEqual([
    ["read", "completed"],
    ["shell", "running"],
  ])

  const finished = done(
    "execute",
    { code: "" },
    calls(
      { tool: "read", status: "completed", input: { path: "/work/README.md" } },
      { tool: "grep", status: "completed", input: { pattern: "TODO" } },
      { tool: "shell", status: "completed", input: { command: "ls" } },
      { tool: "shell", status: "completed", input: { command: "bun test" }, metadata: { exit: 1 } },
    ),
  )
  expect(steps(finished)).toMatchObject([
    { mark: "note", title: 'Read README.md, searched for "TODO"' },
    { mark: "done", title: "Ran ls" },
    { mark: "failed", title: "Ran bun test", detail: "exit 1" },
  ])
  expect(stepMatters(finished)).toBe(true)
  expect(stepMatters(done("execute", { code: "" }, calls({ tool: "read", status: "completed", input: {} })))).toBe(
    false,
  )
  // Code that fails on its own, before any call fails, still says so.
  expect(steps(done("execute", { code: "" }, { toolCalls: [], error: true }, "SyntaxError"))).toMatchObject([
    { mark: "failed", title: "Ran code" },
  ])
})

test("each file a script changed is a change of its own, and one without a diff only a name once the script is over", () => {
  const files = [{ file: "src/a.ts", status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b\n" }]
  const toolCalls = [
    { tool: "write", status: "completed", input: { path: "/work/b.ts", content: "same" } },
    { tool: "edit", status: "completed", input: { path: "/work/src/a.ts" } },
  ]
  const input = { code: "" }
  const titles = (part: SessionMessageAssistantTool) =>
    scriptCalls(part).flatMap((call) => steps(call).map((step) => [step.title, step.added]))
  const metadata = { files, toolCalls } as unknown as Record<string, never>
  expect(titles(toolPart("execute", { status: "running", input, metadata }))).toEqual([["src/a.ts", 1]])
  const over = done("execute", input, metadata)
  expect(titles(over)).toEqual([
    ["b.ts", undefined],
    ["src/a.ts", 1],
  ])
  // A total with a count missing would be wrong.
  expect(editedTotal(scriptCalls(over))).toEqual({ files: 2 })
})

test("a script's change finds its diff among files that end the same", () => {
  const files = ["index.ts", "src/index.ts"].map((file) => ({ file, patch: "@@ -1 +1 @@\n-a\n+b\n" }))
  const toolCalls = ["/work/src/index.ts", "/work/index.ts"].map((path) => ({
    tool: "edit",
    status: "completed",
    input: { path },
  }))
  const over = done("execute", { code: "" }, { files, toolCalls } as unknown as Record<string, never>)
  expect(scriptCalls(over).flatMap((call) => steps(call).map((step) => step.title))).toEqual([
    "src/index.ts",
    "index.ts",
  ])
})

test("a file a script keeps changing shows its first change at once, and the others as one when the script is over", () => {
  const write = (file: string, from: number, to: number) => ({
    file,
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: `--- ${file}\n+++ ${file}\n@@ -1,2 +1,2 @@\n-v${from}\n+v${to}\n same\n\\ No newline at end of file\n`,
  })
  const files = [write("a.json", 0, 1), write("b.json", 0, 1), write("a.json", 1, 2), write("a.json", 2, 3)]
  const metadata = { files, toolCalls: [] } as unknown as Record<string, never>
  const input = { code: "" }
  const shown = (part: SessionMessageAssistantTool) =>
    scriptCalls(part)
      .flatMap((call) => steps(call))
      .map((step) => [step.title, step.added, step.removed, step.detail])
  const first = [
    ["a.json", 1, 1, undefined],
    ["b.json", 1, 1, undefined],
  ]
  expect(shown(toolPart("execute", { status: "running", input, metadata }))).toEqual(first)
  const over = done("execute", input, metadata)
  expect(shown(over)).toEqual([...first, ["a.json", 1, 1, "2 more changes"]])
  expect(steps(scriptCalls(over).at(-1)!)[0]!.diff!.patch).toContain("-v1\n+v3\n same\n")
  expect(editedTotal(scriptCalls(over))).toMatchObject({ files: 2 })
})

test("changes to one file join into a patch, and those in different places stay apart", () => {
  const patch = (at: number, from: string, to: string) => `--- a\n+++ a\n@@ -${at},1 +${at},1 @@\n-${from}\n+${to}\n`
  expect(joinPatches([patch(1, "one", "two"), patch(9, "x", "y"), patch(1, "two", "three")])).toBe(
    "--- a\n+++ a\n@@ -1,1 +1,1 @@\n-one\n+three\n@@ -9,1 +9,1 @@\n-x\n+y\n",
  )
  // Back to what it was.
  expect(joinPatches([patch(1, "one", "two"), patch(1, "two", "one")])).toBe("")
})
