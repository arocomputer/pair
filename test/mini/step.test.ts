import { expect, test } from "bun:test"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { liveRows } from "../../src/mini/footer.live"
import { exploredBody, liveSteps, liveStep, stepMatters, toolBody } from "../../src/mini/step"
import { clipPatch } from "../../src/util/diff"
import { toolPart } from "./fixture/tool"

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
  expect(step).toMatchObject({ mark: "created", title: "a.ts", added: 12, output: "… 2 more lines" })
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
  const title = (parts: SessionMessageAssistantTool[], full = false) => {
    const body = exploredBody(parts, "/work", full)
    return body.type === "structured" && body.snapshot.kind === "steps" ? body.snapshot.items : undefined
  }
  const read = (path: string) => done("read", { path: `/work/${path}` })
  expect(title([read("a.ts"), read("a.ts"), done("grep", { pattern: "x" })])).toEqual([
    { mark: "note", title: 'Read a.ts, searched for "x"' },
  ])
  expect(
    title([
      read("a"),
      read("b"),
      read("c"),
      done("grep", { pattern: "x" }),
      done("glob", { pattern: "y" }),
      done("webfetch", { url: "https://bun.sh/docs" }),
      done("list", { path: "/work/src" }),
    ]),
  ).toMatchObject([{ title: "Read 3 files, fetched bun.sh/docs, searched for 2 patterns, looked in 1 folder" }])
  // Opened, each call has its own row.
  expect(title([read("a"), done("grep", { pattern: "x" })], true)).toHaveLength(2)
  // A failure stands apart.
  expect(title([read("a"), failed("read", { path: "/work/b" }, "gone")])).toMatchObject([
    { title: "Read a" },
    { mark: "failed", title: "Read b", detail: "gone" },
  ])
})

test("a call whose input is still being written has no path yet", () => {
  expect(liveStep(toolPart("write", { status: "streaming", input: "" })).text).toBe("Writing a file")
  expect(liveStep(toolPart("write", { status: "running", input: { path: "a.ts" }, metadata: {} })).text).toBe(
    "Writing a.ts",
  )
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
  const many = Array.from({ length: 9 }, (_, index) => ({ text: `${index}` }))
  expect(liveRows(many, 40)).toMatchObject({ hidden: 6, height: 5 })
  expect(liveRows([{ text: "a", output: ["1", "2", "3"] }], 40)).toMatchObject({ output: ["1", "2", "3"], height: 5 })
  expect(liveRows([{ text: "a", output: ["1", "2", "3"] }], 10)).toMatchObject({ output: [], height: 2 })
  expect(liveRows(many, 8).height).toBe(0)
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
  // Live rows are worded as they will print; the read is done and drawn still.
  expect(liveSteps(running, "/work")).toMatchObject([
    { text: "Read README.md", state: "done", quiet: true },
    { text: "Ran git ls-files", state: undefined },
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
