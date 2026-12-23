// `./x demo`: the real Mini, in your terminal and with your look, on a session nobody pays for.
//
// Everything on screen is Mini, OpenCode's server and OpenCode's own tools. Only the model is a stand-in: it sends the
// steps below, with the pauses a model has. Its commands and edits run for real, on a copy of this checkout in a
// temporary folder with its own home, so nothing reaches your accounts, sessions or checkout. The copy is the current
// working tree, uncommitted changes included, and the steps are built from the files in it, so the session keeps fitting
// when Mini changes. If the story no longer fits, the demo stops before starting and names what it could not find. Each
// prompt you send plays the next turn, whatever it says. Arguments go to Mini. `-m demo/writer` edits with other tools,
// and `-m demo/coder` works through scripts and sends each reply whole, as Claude does. `-m demo/refused` answers with
// errors. MINI_BIN runs a built Mini instead of this checkout.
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
type Call = { name: string; args: Record<string, unknown> }

/** What a provider answers instead of a reply. */
type Refusal = { status: number; body: unknown }

const shell = (command: string): Call => ({ name: "shell", args: { command } })
const read = (file: string): Call => ({ name: "read", args: { path: file } })
const write = (file: string, content: string): Call => ({ name: "write", args: { path: file, content } })
const edit = (file: string, oldString: string, newString: string): Call => ({
  name: "edit",
  args: { path: file, oldString, newString },
})
const patch = (...lines: string[]): Call => ({
  name: "patch",
  args: { patchText: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") },
})
const script = (code: string): Call => ({ name: "execute", args: { code } })
const background = (code: string): Call => ({ name: "execute", args: { code, background: true } })

const FIRST = "Session titles with an emoji look broken in the exit banner. Can you fix it?"
const EXPLORE = "Find every place that shortens text and say which helper each one uses."

/** A shell word for a path from the checkout. The paths are relative, but spaces or shell characters still stay words. */
const shellWords = (files: string[]) => files.map((file) => `'${file.replaceAll("'", "'\\''")}'`).join(" ")
const list = (items: string[]) => {
  const names = items.map((item) => `\`${item}\``)
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

const OLD_BODY = '  if (str.length <= len) return str\n  return str.slice(0, len - 1) + "…"'
const NEW_BODY =
  '  const parts = graphemes(str)\n  if (parts.length <= len) return str\n  return parts.slice(0, len - 1).join("") + "…"'

type Fixture = {
  locale: string
  localeContext: string
  splash: string
  test: string
  related: string[]
  adjacent: string[]
  oldLimit: number
  newLimit: number
  callers: string[]
}

/** The test file that sits beside a source file, by the repository's naming rule. */
function testPath(source: string) {
  const ext = path.posix.extname(source)
  return `test/${source.slice("src/".length, -ext.length)}.test${ext}`
}

async function sourceFiles(project: string) {
  const files: string[] = []
  for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan({ cwd: project, onlyFiles: true })) {
    files.push(file.replaceAll("\\", "/"))
  }
  return files.sort()
}

async function testFiles(project: string, directory: string) {
  const files: string[] = []
  for await (const file of new Bun.Glob("*.test.*").scan({ cwd: path.join(project, directory), onlyFiles: true })) {
    files.push(path.posix.join(directory, file))
  }
  return files.sort()
}

/**
 * Reads the current checkout to find the bug the demo fixes and the files around it. Failing here, before Mini starts,
 * is better than a scripted session that names files which no longer exist.
 */
async function fixtures(project: string): Promise<Fixture> {
  const sources = await sourceFiles(project)
  const contents = new Map<string, string>()
  for (const file of sources) contents.set(file, await Bun.file(path.join(project, file)).text())

  const locale = sources.find(
    (file) =>
      contents.get(file)!.includes("export function truncate(str: string, len: number): string {") &&
      contents.get(file)!.includes(OLD_BODY),
  )
  if (!locale) throw new Error("demo: can't find the old Locale.truncate body; update the demo story")
  const localeContent = contents.get(locale)!
  if (!localeContent.includes("export function graphemes"))
    throw new Error(`demo: ${locale} no longer has graphemes; update the demo story`)
  const before = localeContent.slice(0, localeContent.indexOf(OLD_BODY)).trimEnd()
  const localeContext = before.split("\n").at(-1)?.trim()
  if (!localeContext) throw new Error(`demo: can't find the line above Locale.truncate in ${locale}`)

  const splash = sources.find((file) => {
    const content = contents.get(file)!
    return content.includes("SPLASH_TITLE_LIMIT") && content.includes("Locale.truncate(")
  })
  if (!splash) throw new Error("demo: can't find the splash title limit; update the demo story")
  const limit = contents.get(splash)!.match(/const SPLASH_TITLE_LIMIT = (\d+)/)
  if (!limit) throw new Error(`demo: can't read SPLASH_TITLE_LIMIT in ${splash}; update the demo story`)

  const callers = sources.filter((file) => file !== locale && contents.get(file)!.includes("Locale.truncate("))
  if (callers.length === 0) throw new Error("demo: can't find a caller of Locale.truncate; update the demo story")
  const test = testPath(locale)
  const related = [test]
  for (const file of callers.map(testPath)) if (await Bun.file(path.join(project, file)).exists()) related.push(file)
  const directories = [...new Set([path.posix.dirname(test), path.posix.dirname(testPath(splash))])]
  const adjacent = [
    ...new Set([test, ...(await Promise.all(directories.map((dir) => testFiles(project, dir)))).flat()]),
  ]
  return {
    locale,
    localeContext,
    splash,
    test,
    related,
    adjacent: adjacent.sort(),
    oldLimit: Number(limit[1]),
    newLimit: Number(limit[1]) + 10,
    callers,
  }
}

const TESTS = [
  ["a text that fits is left alone", 'expect(Locale.truncate("fix the build", 20)).toBe("fix the build")'],
  ["a long text ends in an ellipsis", 'expect(Locale.truncate("fix the build", 8)).toBe("fix the…")'],
  ["an emoji is never cut in half", 'expect(Locale.truncate("🚀🚀🚀🚀🚀", 4)).toBe("🚀🚀🚀…")'],
].map(([name, body]) => `test(${JSON.stringify(name)}, () => {\n  ${body}\n})`)

/** The test file's text with the given cases, importing the locale helper by its current path. */
function testContent(fixture: Fixture, tests: string[]) {
  const ext = path.posix.extname(fixture.locale)
  const relative = path.posix.relative(path.posix.dirname(fixture.test), fixture.locale.slice(0, -ext.length))
  const lines = ['import { expect, test } from "bun:test"', `import { Locale } from "${relative}"`, ""]
  for (const [index, test] of tests.entries()) {
    if (index) lines.push("")
    lines.push(...test.split("\n"))
  }
  return `${lines.join("\n")}\n`
}

function buildDemo(fixture: Fixture) {
  const updateLocale = patch(
    `*** Update File: ${fixture.locale}`,
    `@@ ${fixture.localeContext}`,
    ...OLD_BODY.split("\n").map((line) => `-${line}`),
    ...NEW_BODY.split("\n").map((line) => `+${line}`),
  )
  const addTest = (tests: string[], file = fixture.test) =>
    patch(
      `*** Add File: ${file}`,
      ...testContent(fixture, tests)
        .trimEnd()
        .split("\n")
        .map((line) => `+${line}`),
    )
  const testCommand = `./x test ${fixture.related.join(" ")}`
  const adjacentLoop = `for file in ${shellWords(fixture.adjacent)}; do ./x test "$file" 2>&1 | tail -4; sleep 0.35; done`

  const explorer: Step[] = [
    {
      think: "Start with the helper's own callers.",
      calls: [shell('grep -rnE "Locale\\.(truncate|truncateWidth|takeWidth)\\(" src')],
    },
    { calls: [read(fixture.locale), read(fixture.splash)] },
    { say: `Only ${list(fixture.callers)} use \`truncate\`. The rest measure columns.` },
  ]

  const turns: Step[][] = [
    [
      {
        think:
          "**Finding where titles are cut**\n\nThe exit banner shortens the title. If that counts characters instead of columns, an emoji could be split down the middle.",
        say: "I'll look at how the banner shortens a title.",
        calls: [read(fixture.splash), read(fixture.locale), shell('grep -rn "Locale.truncate(" src')],
      },
      {
        think:
          "`truncate` slices by UTF-16 unit. An emoji is two of those, so a cut between them leaves half of one. I'll prove it before changing anything.",
        say: "`Locale.truncate` slices by UTF-16 unit, and an emoji is two of them, so it can be cut in half. A test first, to see it fail.",
        calls: [addTest(TESTS)],
      },
      { calls: [shell(`./x test ${fixture.test}`)] },
      {
        think: "It fails the way I expected. `graphemes` is already in this file, so the fix is small.",
        say: "That's the bug. `graphemes` in the same file already splits text safely, so I'll count with it.",
        calls: [updateLocale],
      },
      { calls: [shell(testCommand)] },
      {
        say: `Fixed. Titles are now cut between whole characters, so an emoji is either shown or left out.\n\n- \`${fixture.locale}\` counts what a reader sees as one character\n- \`${fixture.test}\` is new and covers the emoji case\n\nThe new test failed before the change. It and the related tests pass now.`,
      },
    ],
    [
      {
        think:
          "**Comparing the three helpers**\n\nThey differ in what they count and whether they add an ellipsis. A table fits.",
        say: [
          `Mini has three helpers for this, all in \`${fixture.locale}\`. They differ in what they count:`,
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
          shell("./x types"),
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
                    {
                      label: "Yes, by columns (Recommended)",
                      description: "Wide characters never push the row too far",
                    },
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
        say: `Only ${list(fixture.callers)} use \`truncate\`. The types pass and the emoji fix is committed on its own.`,
      },
    ],
  ]

  const writer: Step[][] = [
    [
      {
        say: "`Locale.truncate` can cut an emoji in half. A test first, to see it fail.",
        calls: [write(fixture.test, testContent(fixture, TESTS))],
      },
      { calls: [shell(`./x test ${fixture.test}`)] },
      {
        say: "It fails as expected. Counting whole characters fixes it.",
        calls: [edit(fixture.locale, OLD_BODY, NEW_BODY)],
      },
      {
        say: "The first test says little, so I'll write the file again without it.",
        calls: [write(fixture.test, testContent(fixture, TESTS.slice(1)))],
      },
      { calls: [shell(`./x test ${fixture.test}`)] },
      { say: "Fixed, and both tests pass." },
    ],
  ]

  const coder: Step[][] = [
    [
      {
        think:
          "**Finding where titles are cut**\n\nThe exit banner shortens the title. If that counts characters instead of columns, an emoji could be split down the middle.",
        say: "I'll look at how the banner shortens a title, and at everything else that does.",
        calls: [
          script(`const files = ${JSON.stringify([fixture.splash, fixture.locale])}
await Promise.all(files.map((path) => tools.read({ path })))
const found = await tools.shell({ command: 'grep -rn "Locale.truncate(" src; git log --oneline -5' })
return found.output`),
        ],
      },
      {
        think:
          "`truncate` slices by UTF-16 unit. An emoji is two of those, so a cut between them leaves half of one. `graphemes` is in the same file, so the fix is small. A test first, to see it fail.",
        say: "`Locale.truncate` can cut an emoji in half. I'll write the test first and watch it fail.",
        calls: [
          script(`await tools.write({ path: ${JSON.stringify(fixture.test)}, content: ${JSON.stringify(testContent(fixture, TESTS))} })
const failed = await tools.shell({ command: ${JSON.stringify(`./x test ${fixture.test}`)} })
return failed.output`),
        ],
      },
      {
        think:
          "It fails the way I expected. Counting whole characters fixes it, and the banner can take a longer title.",
        say: "It fails as expected. I'll count whole characters, and let the banner title run longer now that it is safe.",
        calls: [
          script(`await tools.edit({ path: ${JSON.stringify(fixture.locale)}, oldString: ${JSON.stringify(OLD_BODY)}, newString: ${JSON.stringify(NEW_BODY)} })
await tools.edit({ path: ${JSON.stringify(fixture.splash)}, oldString: ${JSON.stringify(`const SPLASH_TITLE_LIMIT = ${fixture.oldLimit}`)}, newString: ${JSON.stringify(`const SPLASH_TITLE_LIMIT = ${fixture.newLimit}`)} })
await tools.shell({ command: "git diff --stat" })
const all = await tools.shell({ command: ${JSON.stringify(adjacentLoop)} })
return all.output`),
        ],
      },
      {
        calls: [
          script(`const lint = await tools.shell({ command: "./x lint" })
await tools.shell({ command: "git add -A && git commit -q -m 'fix: keep emoji whole in cut titles'" })
return lint.output`),
        ],
      },
      {
        say: `Fixed. Titles are now cut between whole characters, so an emoji is either shown or left out.\n\n- \`${fixture.locale}\` counts what a reader sees as one character\n- \`${fixture.splash}\` lets a title run to ${fixture.newLimit} characters\n- \`${fixture.test}\` is new and covers the emoji case\n\nThe test failed before the fix, the tests pass after it, and \`./x lint\` is clean.`,
      },
    ],
    [
      {
        say: "I'll check the types and run the tests beside these files on their own, both in the background.",
        calls: [
          background(`const types = await tools.shell({ command: "sleep 8; ./x types" })
return types.output`),
          background(`const tests = await tools.shell({ command: ${JSON.stringify(adjacentLoop)} })
return tests.output`),
        ],
      },
      { say: "Both are running. I'll carry on as each one finishes." },
      { say: "One is done. I'm waiting for the other." },
      { say: "Both are done, each on the code as it is after the fix." },
    ],
  ]

  return { explorer, turns, writer, coder }
}

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
const refusal = (status: number, type: string, message: string, metadata?: object): Step => ({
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
function next(
  model: string,
  messages: Array<{ role: string; content: unknown }>,
  demo: ReturnType<typeof buildDemo>,
): Step {
  const text = (content: unknown): string =>
    Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : String(content ?? "")
  // The server adds notes of its own as user messages, all in tags.
  const prompts = messages.flatMap((message, index) =>
    message.role === "user" && !text(message.content).trimStart().startsWith("<") ? [index] : [],
  )
  const done = messages.slice(prompts.at(-1) ?? 0).filter((message) => message.role === "assistant").length
  const child = text(messages[prompts.at(-1) ?? 0]?.content).includes(EXPLORE)
  const turns = child
    ? [demo.explorer]
    : model === "writer"
      ? demo.writer
      : model === "coder"
        ? demo.coder
        : model === "refused"
          ? REFUSED
          : demo.turns
  const steps = turns[prompts.length - 1]
  if (!steps) return { say: "That's the end of the demo. Run it again to start over." }
  return steps[done] ?? { say: "Done." }
}

/** Streams a step as a model would: a pause, then a few words at a time, or `whole` a paragraph at a time. */
function reply(step: Step, whole = false, model = "gpt-demo") {
  let stopped = false
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      async start(stream) {
        const send = (delta: object, finish: string | null = null) => {
          if (stopped) return
          const choices = [{ index: 0, delta, finish_reason: finish }]
          const chunk = { id: "demo", object: "chat.completion.chunk", created: 1, model, choices }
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

/** Copies this checkout, working tree changes included, into `target` with its Git history, without copying other worktrees. */
async function snapshot(root: string, target: string) {
  const head = (await $`git -C ${root} rev-parse HEAD`.text()).trim()
  await $`git clone -q --no-checkout ${root} ${target}`
  await $`git -C ${target} checkout -q --detach ${head}`
  await $`git -C ${target} config user.name Demo && git -C ${target} config user.email demo@example.com`
  const changes = await $`git -C ${root} diff --binary HEAD`.text()
  if (changes.trim()) {
    const file = path.join(path.dirname(target), "changes.patch")
    await Bun.write(file, changes)
    await $`git -C ${target} apply ${file}`
  }
  const untracked = (await $`git -C ${root} ls-files --others --exclude-standard -z`.text()).split("\0").filter(Boolean)
  const skipped = new Set([".claude", ".codex", ".mini", ".opencode", ".pair", "dist", "node_modules"])
  for (const file of untracked) {
    if (skipped.has(file.split("/")[0]!)) continue
    const destination = path.join(target, file)
    await mkdir(path.dirname(destination), { recursive: true })
    await cp(path.join(root, file), destination)
  }
}

const root = path.join(import.meta.dir, "..")
const home = await mkdtemp(path.join(tmpdir(), "mini-demo-"))
const project = path.join(home, "mini")
const config = path.join(home, ".config/opencode")
let server: ReturnType<typeof Bun.serve> | undefined

try {
  await snapshot(root, project)
  await symlink(path.join(root, "node_modules"), path.join(project, "node_modules"))
  const fixture = await fixtures(project)
  const demo = buildDemo(fixture)

  const model = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const body = await request.json()
      const name = String(body.model ?? "gpt-demo")
      // A request without tools asks for the session's title.
      if (!body.tools?.length) return reply({ say: "Emoji in session titles" }, false, name)
      const step = next(name, body.messages, demo)
      if (step.refuse) return Response.json(step.refuse.body, { status: step.refuse.status })
      return reply(step, name === "coder", name)
    },
  })
  server = model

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
  await server?.stop(true)
  await rm(home, { recursive: true, force: true })
}
