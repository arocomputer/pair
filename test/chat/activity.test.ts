import { expect, test } from "bun:test"
import { activityRows, counted, type Row } from "../../src/chat/activity"
import type { Activity, CommandRun, Wait } from "../../src/chat/types"
import { toolPart } from "../fixture/tool"

const ARMS = { last: "└ ", next: "├ ", pass: "│ " }

function drawn(rows: Row[]) {
  return rows.map(
    (row) => " ".repeat(row.indent) + (row.arm ? ARMS[row.arm] : "") + row.spans.map((span) => span.text).join(""),
  )
}

function group(...commands: Array<Partial<CommandRun>>): Activity {
  return {
    id: "a",
    looks: [],
    commands: commands.map((command, index) => ({
      id: `${index}`,
      command: "bun test",
      status: "done",
      started: 0,
      ended: 100,
      ...command,
    })),
  }
}

const show = (activity: Activity, options: Partial<Parameters<typeof activityRows>[1]> = {}) =>
  drawn(activityRows(activity, { width: 60, now: 9_000, ...options }))

test("quick commands share one row, with four names at most and as many as fit", () => {
  const many = group(...["make", "tar", "ls", "cp", "mv", "curl"].map((command) => ({ command })))
  expect(show(many)).toEqual(["Ran make, tar, cp, mv +2 more"])
  expect(show(many, { width: 24 })).toEqual(["Ran make, tar +4 more"])
  // What was read is left out before a name is.
  const read = toolPart("read", { status: "completed", input: { path: "a.ts" }, metadata: {}, content: [] } as never)
  const both = { ...group({ command: "make" }, { command: "tar" }), looks: [read] }
  expect(show(both)).toEqual(["Ran make, tar, read a.ts"])
  expect(show(both, { width: 20 })).toEqual(["Ran make, tar"])
  expect(show(both, { open: true })[1]).toBe("  Read a.ts")
})

test("a command that takes long or failed hangs below its group with the end of its output", () => {
  const output = Array.from({ length: 9 }, (_, index) => `row ${index + 1}`).join("\n")
  const activity = group(
    { command: "ls" },
    { command: "bun build | tail", ended: 8_000, output },
    { command: "bun lint", status: "failed", output: "no lint" },
  )
  expect(show(activity, { expand: "ctrl+o" })).toEqual([
    "Ran bun build, bun lint, ls",
    "├ bun build  8s",
    "│ row 6",
    "│ row 7",
    "│ row 8",
    "│ row 9",
    "│ … 5 lines above (ctrl+o to expand)",
    "└ bun lint  failed",
    "  no lint",
  ])
  // It gets its rows once it runs for five seconds, and no count while that would keep changing.
  const running = group({ status: "running", ended: undefined, output })
  expect(show(running, { now: 4_999 })).toEqual(["Running bun test"])
  expect(show(running, { now: 5_000 })).toHaveLength(6)
})

test("what it only looked at is one row, and a list of it once opened", () => {
  const read = (path: string) =>
    toolPart("read", { status: "completed", input: { path }, metadata: {}, content: [] } as never, path)
  const looks: Activity = { id: "a", looks: [read("a.ts"), read("b.ts"), read("c.ts")], commands: [] }
  expect(show(looks)).toEqual(["Read 3 files"])
  expect(show(looks, { open: true })).toEqual(["Read 3 files", "  Read a.ts\nRead b.ts\nRead c.ts"])
})

test("only counts are bold, not a number in a name", () => {
  const bold = (value: string) => counted(value).flatMap((span) => (span.bold ? [span.text] : []))
  expect(bold("Read 3 files, searched for 2 patterns")).toEqual(["3", "2"])
  expect(bold("Read v2 files.md")).toEqual([])
})

test("what the agent waits for is one row, and a list once there are more", () => {
  const checks = { id: "a", text: "gh pr checks 17 --watch", started: 0 }
  const waits = (...waits: Wait[]): Activity => ({ id: "waiting", looks: [], commands: [], waits })
  expect(show(waits(checks))).toEqual(["Waiting for gh pr checks 17 --watch · 9s"])
  expect(show(waits(checks), { width: 30 })).toEqual(["Waiting for gh pr checks… · 9s"])
  expect(show(waits(checks, { id: "b", text: "bun test", started: 5_000 }))).toEqual([
    "Waiting · 9s",
    "├ gh pr checks 17 --watch  9s",
    "└ bun test  4s",
  ])
  expect(show(waits({ ...checks, ended: 372_000 }))).toEqual(["Waited 6m 12s for gh pr checks 17 --watch"])
  expect(show(waits({ ...checks, ended: 3_000, failed: "stopped" }))).toEqual([
    "Waited 3s for gh pr checks 17 --watch  stopped",
  ])
})
