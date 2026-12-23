// An error says what happened and what to do next, whichever of the server's types it has.
import { expect, test } from "bun:test"
import { failureCommit, failureText, type SessionError } from "../../src/chat/failure"

const at = new Date(2026, 9, 20, 9, 0).getTime()
const page = "https://opencode.ai/console/wrk_1/go"
const go = (type: string, status: number, metadata: object): SessionError => ({
  type,
  message: "refused",
  status,
  response: { body: JSON.stringify({ error: { message: "refused" }, metadata: { workspace: "wrk_1", ...metadata } }) },
})
const zen = (id: string) => ({ id, name: id, integrationID: "opencode", models: { sol: { name: "GPT Sol" } } })

test.each<[string, SessionError, string[]]>([
  [
    "a free model while OpenCode Go is active",
    { type: "provider.go-active", message: "OpenCode Go is active. Switch to an OpenCode Go model.", status: 429 },
    [
      "This free model's limit is reached",
      "You have OpenCode Go. Switch to one of its models with /models to continue.",
    ],
  ],
  [
    "a Go limit, with when it resets and the steps Console offers",
    go("provider.go-limit", 429, {
      limitName: "5 hour",
      resetsAt: new Date(2026, 9, 21, 14, 30).toISOString(),
      action: { kind: "extra_usage", url: page },
    }),
    [
      "OpenCode Go 5-hour limit reached",
      "Resets Oct 21, 2:30 PM. Switch to a free model with /models to continue.",
      `Turn on Use balance: ${page}`,
    ],
  ],
  [
    "a paused Go",
    go("provider.go-access", 403, {
      reason: "paused",
      resumesAt: new Date(2026, 9, 30).toISOString(),
      action: { kind: "resume", url: page },
    }),
    [
      "OpenCode Go is paused until Oct 30",
      "It resumes on its own then. Switch to a free model with /models to continue.",
      `Resume Go: ${page}`,
    ],
  ],
  [
    "a limit on one model, by the wait its provider asks for",
    { type: "provider.model-budget-limit", message: "limit", status: 429, retryAfterMs: 86_400_000 },
    ["GPT Sol usage limit reached", "Resets Oct 21, 9:00 AM. Switch model with /models to continue."],
  ],
  [
    "an empty Console balance",
    { type: "provider.quota", message: "Insufficient balance.", status: 402 },
    ["Your workspace is out of credits", "Paid models are paused until an admin adds credits in OpenCode Console."],
  ],
  [
    "any provider's error, with its code and reason",
    { type: "provider.auth", message: "Incorrect API key provided.", status: 401 },
    [
      "The provider refused the sign-in",
      "401 · Incorrect API key provided.",
      "Sign in again with /connect in OpenCode, or switch model with /models.",
    ],
  ],
  [
    "a reason that opens with the headline, without saying it twice",
    { type: "provider.chatgpt-limit", message: "ChatGPT usage limit reached. Check ChatGPT Settings." },
    ["ChatGPT usage limit reached", "Check ChatGPT Settings.", "Switch model with /models."],
  ],
  ["a type Mini doesn't know, in its own words", { type: "new.kind", message: "It broke." }, ["It broke."]],
])("%s", (_, error, lines) => {
  expect(failureText(error, { at, provider: zen("opencode"), modelID: "sol" }).split("\n")).toEqual(lines)
})

test("another provider's 402 is not taken for OpenCode Console's", () => {
  const error = { type: "provider.quota", message: "Pay up.", status: 402 }
  expect(failureText(error, { at, provider: { id: "x", name: "X", models: {} } })).toContain("402 · Pay up.")
})

test("stopping the model is not shown as an error", () => {
  const commit = failureCommit("msg_1", { type: "aborted", message: "Step interrupted" }, { at })
  expect(commit).toMatchObject({ kind: "system", text: "Interrupted" })
})
