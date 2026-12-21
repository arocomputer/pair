import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { copyText } from "../../src/chat/copy"

const time = { created: 1, completed: 1 }
const user = (text: string): SessionMessageInfo => ({ id: "msg_user", type: "user", text, time })
const reply = (...texts: string[]): SessionMessageInfo => ({
  id: "msg_reply",
  type: "assistant",
  agent: "build",
  model: { providerID: "test", id: "model" },
  content: texts.map((text) => ({ type: "text", text })),
  time,
})

test("copies a reply's original text, skipping steps that said nothing", () => {
  const text = "A long line that the terminal would wrap.\n\n> quoted\n\n```ts\nconst a = 1\n```"
  expect(copyText([reply(), user("question"), reply(text)], "reply")).toBe(text)
})

test("copies the last code block without its fence, keeping indentation", () => {
  const messages = [
    reply("No code here."),
    reply("```sh\nls\n```\n\n- nested\n\n  ```ts\n  if (a < b) {\n    run()\n  }\n  ```"),
    reply("```\nolder\n```"),
  ]
  expect(copyText(messages, "code")).toBe("if (a < b) {\n  run()\n}")
})

test("copies your last message, not the reply after it", () => {
  expect(copyText([reply("answer"), user("question"), user("older")], "message")).toBe("question")
})

test("has nothing to copy in a session without one", () => {
  expect(copyText([user("question")], "reply")).toBeUndefined()
})
