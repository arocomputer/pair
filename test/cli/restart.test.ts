import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { restartArgs, takeHandoff } from "../../src/cli/restart"
import { tmpdir } from "../fixture/folder"

test("a restart opens the same chat, model and agent, with the flags of this run", () => {
  const model = { providerID: "openai", modelID: "gpt-6" }
  expect(restartArgs({ sessionID: "ses_1", model, variant: "high", agent: "plan" }, ["--standalone"])).toEqual([
    ...["--session", "ses_1", "--model", "openai/gpt-6#high", "--agent", "plan", "--standalone"],
  ])
  expect(restartArgs({ sessionID: "ses_1", model: undefined, variant: undefined, agent: undefined }, [])).toEqual([
    "--session",
    "ses_1",
  ])
})

test("the draft is handed over once, and the session's commands don't see it", async () => {
  await using folder = await tmpdir()
  const file = path.join(folder.path, "restart.json")
  await writeFile(file, JSON.stringify({ from: "0.1.0", draft: { text: "half a thought", parts: [] } }))
  process.env.MINI_RESTART = file
  expect(takeHandoff()).toEqual({ from: "0.1.0", draft: { text: "half a thought", parts: [] } })
  expect(process.env.MINI_RESTART).toBeUndefined()
  expect(existsSync(file)).toBe(false)
  expect(takeHandoff()).toBeUndefined()
})
