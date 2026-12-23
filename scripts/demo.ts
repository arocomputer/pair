// `./x demo`: the real Mini, in your terminal and with your look, on a session nobody pays for.
//
// Everything on screen is Mini, OpenCode's server and OpenCode's own tools. Only the model is a stand-in: it sends the
// steps below, with the pauses a model has. Its commands and edits run for real, on a copy of Mini in a temporary
// folder with its own home, so nothing reaches your accounts, sessions or checkout. Each prompt you send plays the next
// turn, whatever it says. Arguments go to Mini. `-m demo/writer` edits with other tools, and `-m demo/coder` works through
// scripts and sends each reply whole, as Claude does. `-m demo/refused` answers with errors. MINI_BIN runs a built Mini
// instead of this checkout.
import { $ } from "bun"
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import path from "node:path"

type Step = {
  think?: string
  say?: string
  calls?: Array<{ name: string; args: Record<string, unknown> }>
  refuse?: Refusal
}

/** What a provider answers instead of a reply. */
type Refusal = { status: number; body: unknown }

// The patches below fit this commit, so later changes to Mini do not break the demo.
const COMMIT = "f3ee10d"

const shell = (command: string) => ({ name: "shell", args: { command } })
const read = (file: string) => ({ name: "read", args: { path: file } })
const patch = (...lines: string[]) => ({
  name: "patch",
  args: { patchText: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") },
})

const TEST = [
  'import { expect, test } from "bun:test"',
  'import { Locale } from "../../src/util/locale"',
  "",
  'test("a text that fits is left alone", () => {',
  '  expect(Locale.truncate("fix the build", 20)).toBe("fix the build")',
  "})",
  "",
  'test("a long text ends in an ellipsis", () => {',
  '  expect(Locale.truncate("fix the build", 8)).toBe("fix the…")',
  "})",
  "",
  'test("an emoji is never cut in half", () => {',
  '  expect(Locale.truncate("🚀🚀🚀🚀🚀", 4)).toBe("🚀🚀🚀…")',
  "})",
]

const EXPLORE = "Find every place that shortens text and say which helper each one uses."

const EXPLORER: Step[] = [
  {
    think: "Start with the helper's own callers.",
    calls: [shell('grep -rnE "Locale\\.(truncate|truncateWidth|takeWidth)\\(" src')],
  },
  { calls: [read("src/util/locale.ts"), read("src/mini/splash.ts")] },
  { say: "Only `src/mini/splash.ts` and `src/mini/step.ts` use `truncate`. The rest measure columns." },
]

const FIRST = "Session titles with an emoji look broken in the exit banner. Can you fix it?"

const TURNS: Step[][] = [
  [
    {
      think:
        "**Finding where titles are cut**\n\nThe exit banner shortens the title. If that counts characters instead of columns, an emoji could be split down the middle.",
      say: "I'll look at how the banner shortens a title.",
      calls: [read("src/mini/splash.ts"), read("src/util/locale.ts"), shell('grep -rn "Locale.truncate(" src')],
    },
    {
      think:
        "`truncate` slices by UTF-16 unit. An emoji is two of those, so a cut between them leaves half of one. I'll prove it before changing anything.",
      say: "`Locale.truncate` slices by UTF-16 unit, and an emoji is two of them, so it can be cut in half. A test first, to see it fail.",
      calls: [patch("*** Add File: test/util/locale.test.ts", ...TEST.map((line) => `+${line}`))],
    },
    { calls: [shell("bun test test/util/locale.test.ts")] },
    {
      think: "It fails the way I expected. `graphemes` is already in this file, so the fix is small.",
      say: "That's the bug. `graphemes` in the same file already splits text safely, so I'll count with it.",
      calls: [
        patch(
          "*** Update File: src/util/locale.ts",
          "@@ export function truncate(str: string, len: number): string {",
          "-  if (str.length <= len) return str",
          '-  return str.slice(0, len - 1) + "…"',
          "+  const parts = graphemes(str)",
          "+  if (parts.length <= len) return str",
          '+  return parts.slice(0, len - 1).join("") + "…"',
        ),
      ],
    },
    { calls: [shell("bun test test/util/locale.test.ts test/mini/splash.test.ts test/mini/step.test.ts")] },
    {
      say: "Fixed. Titles are now cut between whole characters, so an emoji is either shown or left out.\n\n- `src/util/locale.ts` counts what a reader sees as one character\n- `test/util/locale.test.ts` is new and covers the emoji case\n\nThe new test failed before the change. It, the banner tests and the tool row tests pass now.",
    },
  ],
  [
    {
      think:
        "**Comparing the three helpers**\n\nThey differ in what they count and whether they add an ellipsis. A table fits.",
      say: [
        "Mini has three helpers for this, all in `src/util/locale.ts`. They differ in what they count:",
        "",
        "| Helper | Counts | Adds `…` | Use it for |",
        "| --- | --- | --- | --- |",
        "| `truncate` | characters | yes | a limit on length, such as a title |",
        "| `truncateWidth` | columns | yes | a row that must fit the screen |",
        "| `takeWidth` | columns | no | cutting before adding your own ending |",
        "",
        "## Why columns matter",
        "",
        "Most Chinese, Japanese and Korean characters, and most emoji, take **two columns**. Five of them fill ten:",
        "",
        "```ts",
        'stringWidth("hello") // 5',
        'stringWidth("こんにちは") // 10',
        "",
        "// Keeps the row inside the window, whatever the language.",
        "const row = Locale.truncateWidth(title, width - 2)",
        "```",
        "",
        "So the rule is:",
        "",
        "1. If the text shares a row with something else, use `truncateWidth`.",
        "2. If you add your own ending, use `takeWidth` and leave room for it.",
        "3. Only use `truncate` when the limit is about reading, not space.",
      ].join("\n"),
    },
  ],
  [
    {
      think: "Two separate things: who else calls it, and the state of the types. The search can go to a subagent.",
      say: "I'll have a subagent look for other callers while I check the types.",
      calls: [
        { name: "subagent", args: { agent: "explore", description: "Find text shortening", prompt: EXPLORE } },
        shell("bun check"),
      ],
    },
    {
      calls: [
        {
          name: "question",
          args: {
            questions: [
              {
                header: "Banner title",
                question: "Should the exit banner limit titles by columns too?",
                options: [
                  { label: "Yes, by columns (Recommended)", description: "Wide characters never push the row too far" },
                  { label: "No, by characters", description: "Every title keeps the same number of characters" },
                ],
              },
            ],
          },
        },
      ],
    },
    {
      think: "I have the answer. Commit what is done so far, which asks first.",
      say: "Thanks. I'll commit the emoji fix on its own first.",
      calls: [shell('git add -A && git commit -q -m "fix: keep emoji whole in cut titles" && git show --stat')],
    },
    {
      say: "Only two files use `truncate`, the banner and the tool rows. The types pass and the emoji fix is committed on its own.",
    },
  ],
]

// The first turn again for `-m demo/writer`: OpenCode gives a model that isn't a GPT `write` and `edit` instead.
const WRITER: Step[][] = [
  [
    {
      say: "`Locale.truncate` can cut an emoji in half. A test first, to see it fail.",
      calls: [{ name: "write", args: { path: "test/util/locale.test.ts", content: `${TEST.join("\n")}\n` } }],
    },
    { calls: [shell("bun test test/util/locale.test.ts")] },
    {
      say: "It fails as expected. Counting whole characters fixes it.",
      calls: [
        {
          name: "edit",
          args: {
            path: "src/util/locale.ts",
            oldString: '  if (str.length <= len) return str\n  return str.slice(0, len - 1) + "…"',
            newString:
              '  const parts = graphemes(str)\n  if (parts.length <= len) return str\n  return parts.slice(0, len - 1).join("") + "…"',
          },
        },
      ],
    },
    {
      say: "The first test says little, so I'll write the file again without it.",
      calls: [
        {
          name: "write",
          args: {
            path: "test/util/locale.test.ts",
            content: `${[...TEST.slice(0, 3), ...TEST.slice(7)].join("\n")}\n`,
          },
        },
      ],
    },
    { calls: [shell("bun test test/util/locale.test.ts")] },
    { say: "Fixed, and both tests pass." },
  ],
]

const script = (code: string) => ({ name: "execute", args: { code } })
const background = (code: string) => ({ name: "execute", args: { code, background: true } })

// The same fix for `-m demo/coder`: scripts that read, change several files, run long and fail. Then two that it waits
// for.
const CODER: Step[][] = [
  [
    {
      think:
        "**Finding where titles are cut**\n\nThe exit banner shortens the title. If that counts characters instead of columns, an emoji could be split down the middle.",
      say: "I'll look at how the banner shortens a title, and at everything else that does.",
      calls: [
        script(`const files = ["src/mini/splash.ts", "src/util/locale.ts", "src/util/width.ts"]
await Promise.all(files.map((path) => tools.read({ path })))
const found = await tools.shell({ command: 'grep -rn "Locale.truncate(" src; git log --oneline -5' })
return found.output`),
      ],
    },
    {
      think:
        "`truncate` slices by UTF-16 unit. An emoji is two of those, so a cut between them leaves half of one. `graphemes` is in the same file, so the fix is small. A test and a note go with it.",
      say: "`Locale.truncate` can cut an emoji in half. I'll count whole characters instead, test it, and raise the banner's limit now that it is safe.",
      calls: [
        script(`await tools.read({ path: "README.md" })
await tools.edit({ path: "src/util/locale.ts", oldString: '  if (str.length <= len) return str\\n  return str.slice(0, len - 1) + "…"', newString: '  const parts = graphemes(str)\\n  if (parts.length <= len) return str\\n  return parts.slice(0, len - 1).join("") + "…"' })
await tools.edit({ path: "src/mini/splash.ts", oldString: "const SPLASH_TITLE_LIMIT = 50", newString: "const SPLASH_TITLE_LIMIT = 60" })
await tools.write({ path: "test/util/locale.test.ts", content: ${JSON.stringify(`${TEST.join("\n")}\n`)} })
await tools.edit({ path: "README.md", oldString: "./x setup\\n./x build\\n./dist/pair", newString: "./x setup\\n./x build\\n./x test\\n./dist/pair" })
await tools.shell({ command: "git diff --stat" })
await tools.shell({ command: "set -e; echo testing; bun test test/util 2>&1 | tail -20" })
const all = await tools.shell({ command: 'for file in $(ls test/mini/*.test.ts | head -24); do echo "bun test $file"; sleep 0.35; done; echo; echo "24 files, all passed"' })
return all.output`),
      ],
    },
    {
      calls: [
        script(`const lint = await tools.shell({ command: "bun run lint --quiet" })
await tools.shell({ command: "git add -A && git commit -q -m 'fix: keep emoji whole in cut titles'" })
return lint.output`),
      ],
    },
    {
      say: "Fixed. Titles are now cut between whole characters, so an emoji is either shown or left out.\n\n- `src/util/locale.ts` counts what a reader sees as one character\n- `src/mini/splash.ts` lets a title run to 60 characters\n- `test/util/locale.test.ts` is new and covers the emoji case\n\nThe tests pass. `bun run lint` fails because this repository has no `lint` script, which was so before the change. You may want to add one, or drop it from your notes: the types and the tests already cover what it would check here.",
    },
  ],
  [
    {
      say: "I'll check the types and run every test file on its own, both in the background.",
      calls: [
        background(`const types = await tools.shell({ command: "sleep 8; bun check" })
return types.output`),
        background(`const tests = await tools.shell({ command: 'for file in $(ls test/util/*.test.ts test/mini/*.test.ts | head -12); do bun test "$file" 2>&1 | tail -4; sleep 1; done' })
return tests.output`),
      ],
    },
    { say: "Both are running. I'll carry on as each one finishes." },
    { say: "One is done. I'm waiting for the other." },
    { say: "Both are done, each on the code as it is after the fix." },
  ],
]

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
const refusal = (status: number, type: string, message: string, metadata?: object) => ({
  refuse: { status, body: { type: "error", error: { type, message }, metadata } },
})
const page = "https://opencode.ai/console/wrk_demo/go"

// For `-m demo/refused`: every way OpenCode Console turns a request away, then errors any provider can have. The first
// comes in the middle of a turn.
const REFUSED: Step[][] = [
  [
    { think: "Look at what changed first.", calls: [shell("git log --oneline -3")] },
    refusal(429, "FreeLimitGoActiveError", "Free usage limit reached.", { workspace: "wrk_demo", reason: "go_active" }),
  ],
  [refusal(429, "FreeUsageLimitError", "Rate limit exceeded. Please try again later.")],
  [
    refusal(429, "GoUsageLimitError", "Go usage limit exceeded", {
      workspace: "wrk_demo",
      limitName: "5 hour",
      resetsAt: inHours(3),
      action: { kind: "extra_usage", url: page },
      secondary: { kind: "upgrade", url: page },
    }),
  ],
  [
    refusal(403, "permission_error", "OpenCode Go is paused", {
      workspace: "wrk_demo",
      reason: "paused",
      resumesAt: inHours(200),
      action: { kind: "resume", url: page },
    }),
  ],
  [
    refusal(429, "BudgetLimitError", "A budget policy has been reached.", {
      coverage: "models",
      resetsAt: inHours(90),
    }),
  ],
  [refusal(402, "CreditLimitExceeded", "Insufficient balance.")],
  [refusal(401, "authentication_error", "Incorrect API key provided.")],
  [
    refusal(
      400,
      "invalid_request_error",
      "Unsupported parameter: 'reasoning_effort' is not supported with this model.",
    ),
  ],
]

/** The step a request is waiting for: the turn is the count of prompts so far, the step the replies since the last. */
function next(model: string, messages: Array<{ role: string; content: unknown }>): Step {
  const text = (content: unknown): string =>
    Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : String(content ?? "")
  // The server adds notes of its own as user messages, all in tags.
  const prompts = messages.flatMap((message, index) =>
    message.role === "user" && !text(message.content).trimStart().startsWith("<") ? [index] : [],
  )
  const done = messages.slice(prompts.at(-1) ?? 0).filter((message) => message.role === "assistant").length
  const child = text(messages[prompts.at(-1) ?? 0]?.content).includes(EXPLORE)
  const steps = child
    ? EXPLORER
    : ({ writer: WRITER, coder: CODER, refused: REFUSED }[model] ?? TURNS)[prompts.length - 1]
  if (!steps) return { say: "That's the end of the demo. Run it again to start over." }
  return steps[done] ?? { say: "Done." }
}

/** Streams a step as a model would: a pause, then a few words at a time, or `whole` a paragraph at a time. */
function reply(step: Step, whole = false) {
  let stopped = false
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      async start(stream) {
        const send = (delta: object, finish: string | null = null) => {
          if (stopped) return
          const choices = [{ index: 0, delta, finish_reason: finish }]
          const chunk = { id: "demo", object: "chat.completion.chunk", created: 1, model: "gpt-demo", choices }
          stream.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
        }
        const words = async (field: string, text = "") => {
          if (whole) {
            for (const part of field === "content" ? [text] : text.split(/(?<=\. )/)) {
              if (part) send({ [field]: part })
              if (field !== "content") await Bun.sleep(700)
            }
            return
          }
          for (const part of text.match(/(?:\S+\s*){1,3}/g) ?? []) {
            if (stopped) return
            send({ [field]: part })
            await Bun.sleep(40)
          }
        }
        send({ role: "assistant", content: "" })
        await Bun.sleep(900)
        await words("reasoning_content", step.think)
        await words("content", step.say)
        const calls = step.calls?.map((call, index) => ({
          index,
          id: `call_${crypto.randomUUID()}`,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        }))
        if (calls) send({ tool_calls: calls })
        send({}, calls ? "tool_calls" : "stop")
        if (stopped) return
        stream.enqueue(encoder.encode("data: [DONE]\n\n"))
        stream.close()
      },
      cancel() {
        stopped = true
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  )
}

const root = path.join(import.meta.dir, "..")
const home = await mkdtemp(path.join(tmpdir(), "mini-demo-"))
const project = path.join(home, "mini")
const config = path.join(home, ".config/opencode")

const model = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const body = await request.json()
    // A request without tools asks for the session's title.
    if (!body.tools?.length) return reply({ say: "Emoji in session titles" })
    const step = next(body.model, body.messages)
    if (step.refuse) return Response.json(step.refuse.body, { status: step.refuse.status })
    return reply(step, body.model === "coder")
  },
})

try {
  await $`git clone -q --no-checkout ${root} ${project} && git -C ${project} checkout -q -B dev ${COMMIT}`
  await $`git -C ${project} config user.name Demo && git -C ${project} config user.email demo@example.com`
  await symlink(path.join(root, "node_modules"), path.join(project, "node_modules"))
  await mkdir(config, { recursive: true })
  // Your theme, keys and Mini settings. Nothing else of yours is read.
  const mine = path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), "opencode")
  for (const name of ["cli.json", "themes"])
    await cp(path.join(mine, name), path.join(config, name), { recursive: true }).catch(() => {})
  await Bun.write(
    path.join(config, "opencode.json"),
    JSON.stringify({
      // Scripts take the place of the other tools, so only the model that writes them has them.
      experimental: { full_codemode: process.argv.includes("demo/coder") },
      permissions: [{ action: "shell", resource: "git commit *", effect: "ask" }],
      providers: {
        demo: {
          name: "Demo",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: "demo" },
          // OpenCode gives models named gpt- its patch tool, which is what most edits go through.
          models: {
            "gpt-demo": { name: "GPT Demo" },
            writer: { name: "Demo Writer" },
            coder: { name: "Demo Coder" },
            refused: { name: "Demo Refused" },
          },
        },
      },
    }),
  )
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("OPENCODE") && !/^XDG_.*_HOME$/.test(name)),
  )
  const mini = process.env.MINI_BIN ? [path.resolve(process.env.MINI_BIN)] : ["bun", path.join(root, "src/cli.ts")]
  const args = [...mini, "--standalone", "-m", "demo/gpt-demo", "--prompt", FIRST, ...process.argv.slice(2)]
  await Bun.spawn(args, { cwd: project, env: { ...env, HOME: home }, stdio: ["inherit", "inherit", "inherit"] }).exited
} finally {
  await model.stop(true)
  await rm(home, { recursive: true, force: true })
}
