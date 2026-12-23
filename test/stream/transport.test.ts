import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { pathToFileURL } from "node:url"
import {
  ClientError,
  OpenCode,
  type EventSubscribeOutput,
  type FormInfo,
  type MessageListOutput,
  type OpenCodeClient,
  type PermissionRequest,
  type SessionInboxInfo,
} from "@opencode/client/promise"
import { createTransport } from "../../src/stream/transport"
import type { StreamCommit } from "../../src/chat/types"
import { footerFixture } from "../fixture/footer"
import { toolPart } from "../fixture/tool"
import { tmpdir } from "../fixture/folder"

type StreamEvent = EventSubscribeOutput

function feed() {
  const values: StreamEvent[] = []
  let closed = false
  let wake: (() => void) | undefined
  const stream = (async function* (): AsyncGenerator<StreamEvent, void, unknown> {
    while (!closed || values.length > 0) {
      if (values.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve
        })
        continue
      }
      const value = values.shift()
      if (value) yield value
    }
  })()
  return {
    stream,
    push(value: StreamEvent) {
      values.push(value)
      wake?.()
      wake = undefined
    },
    close() {
      closed = true
      wake?.()
      wake = undefined
    },
  }
}

function ok<T>(data: T) {
  return Promise.resolve(data)
}

function defer<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function connected(id = "evt_connected") {
  return { id, type: "server.connected", data: {} } satisfies StreamEvent
}

function durable(sessionID: string, seq?: number): { aggregateID: string; seq: number; version: 1 }
function durable<const Version extends 1 | 2>(
  sessionID: string,
  seq: number,
  version: Version,
): { aggregateID: string; seq: number; version: Version }
function durable(sessionID: string, seq = 0, version: 1 | 2 = 1) {
  return { aggregateID: sessionID, seq, version }
}

function promptAdmission(input: Parameters<OpenCodeClient["session"]["prompt"]>[0], sessionID = "ses_1") {
  return {
    id: input.id ?? "msg_prompt",
    sessionID,
    type: "user" as const,
    payload: {
      text: input.text,
      files: input.files,
      agents: input.agents,
      metadata: input.metadata,
    },
    delivery: input.delivery ?? ("steer" as const),
    time: { created: 2 },
  }
}

function footer() {
  return footerFixture()
}

type SessionMessages = MessageListOutput["data"]

const image = {
  data: "cG5n",
  mime: "image/png",
  source: { type: "inline" },
  name: "image.png",
  description: "Diagram",
  mention: { start: 5, end: 14, text: "[Image 1]" },
} as const

function compaction(status: "running" | "completed", summary: string): SessionMessages[number] {
  const message = {
    id: "msg_compaction",
    type: "compaction" as const,
    reason: "auto" as const,
    summary,
    time: { created: 1 },
  }
  if (status === "running") return { ...message, status }
  return { ...message, status }
}

function form(id: string, sessionID: string, title = id): FormInfo {
  return {
    id,
    sessionID,
    title,
    fields: [
      {
        key: "answer",
        type: "string",
        options: [{ value: "yes", label: "Yes" }],
        custom: true,
      },
    ],
  }
}

function eventForm(info: FormInfo): Extract<StreamEvent, { type: "form.created" }>["data"]["form"] {
  return info as Extract<StreamEvent, { type: "form.created" }>["data"]["form"]
}

function sdk(input: {
  streams: ReturnType<typeof feed>[]
  active?: () => Record<string, { type: "running" }>
  messages?: Record<string, SessionMessages>
  sessions?: Array<{ id: string; parentID?: string; title?: string; agent?: string; time: { updated: number } }>
  forms?: Record<string, FormInfo[]>
  globals?: FormInfo[]
  globalLocation?: { directory: string; workspaceID?: string }
  permissions?: Record<string, PermissionRequest[]>
  pending?: Record<string, Awaited<ReturnType<OpenCodeClient["session"]["inbox"]["list"]>>>
  wait?: () => Promise<void>
}) {
  const client = OpenCode.make({ baseUrl: "https://opencode.test" })
  let subscription = 0
  spyOn(client.event, "subscribe").mockImplementation(
    (() => input.streams[subscription++]?.stream ?? feed().stream) as OpenCodeClient["event"]["subscribe"],
  )
  spyOn(client.message, "list").mockImplementation((request) =>
    ok({
      data: input.messages?.[request.sessionID] ?? [
        {
          id: "msg_old",
          type: "user" as const,
          text: "previous prompt",
          files: [],
          agents: [],
          time: { created: 1 },
        },
      ],
      cursor: {},
    }),
  )
  spyOn(client.permission, "list").mockImplementation((request) => ok(input.permissions?.[request.sessionID] ?? []))
  spyOn(client.session.form, "list").mockImplementation((request) => ok(input.forms?.[request.sessionID] ?? []))
  spyOn(client.form, "list").mockImplementation(() =>
    ok({
      location: {
        directory: input.globalLocation?.directory ?? "/tmp",
        workspaceID: input.globalLocation?.workspaceID,
        project: {
          id: "proj_1",
          directory: input.globalLocation?.directory ?? "/tmp",
          canonical: input.globalLocation?.directory ?? "/tmp",
        },
      },
      data: input.globals ?? [],
    }),
  )
  spyOn(client.session, "active").mockImplementation(() => ok(input.active?.() ?? {}))
  spyOn(client.session.inbox, "list").mockImplementation((request) => ok(input.pending?.[request.sessionID] ?? []))
  spyOn(client.experimental.session, "wait").mockImplementation(() => input.wait?.() ?? ok(undefined))
  spyOn(client.session.message, "get").mockImplementation((request) => {
    const message = input.messages?.[request.sessionID]?.find((item) => item.id === request.messageID)
    return message ? (ok(message) as never) : Promise.reject(new Error(`message not found: ${request.messageID}`))
  })
  spyOn(client.experimental.job, "list").mockImplementation(() => ok([]))
  spyOn(client.session, "switchAgent").mockImplementation(() => ok(undefined))
  spyOn(client.session, "switchModel").mockImplementation(() => ok(undefined))
  // The generated methods have conditional return types for throwOnError; the
  // minimal shapes below are enough for family discovery and model fallback.
  spyOn(client.session, "list").mockImplementation((request) => {
    const parentID = request?.parentID
    return ok({
      location: { directory: "/tmp", project: { id: "proj_1", directory: "/tmp" } },
      data:
        input.sessions?.filter((session) =>
          parentID === undefined
            ? true
            : parentID === null
              ? session.parentID === undefined
              : session.parentID === parentID,
        ) ?? [],
    }) as never
  })
  spyOn(client.model, "default").mockImplementation(
    () =>
      ok({
        location: { directory: "/tmp", project: { id: "proj_1", directory: "/tmp" } },
        data: undefined,
      }) as never,
  )
  return client
}

afterEach(() => {
  mock.restore()
})

describe("V2 mini transport", () => {
  test.each(["admission", "delivery"])("renders user content once (%s first)", async (first) => {
    const events = feed()
    events.push(connected())
    const requested = defer()
    const ack = defer()
    const admitted = defer()
    const idle = defer()
    const messages: SessionMessages = []
    const client = sdk({ streams: [events], messages: { ses_1: messages }, wait: () => idle.promise })
    const ui = footer()
    const files = [
      { ...image, data: "c2VydmVy", name: "remote.png", source: { type: "uri" as const, uri: "file:///remote.png" } },
      image,
    ]
    const pending = {
      id: "msg_prompt",
      sessionID: "ses_1",
      type: "user",
      payload: { text: "look [Image 1]", files },
      delivery: "steer",
      time: { created: 1 },
    } satisfies SessionInboxInfo
    const prompt = spyOn(client.session, "prompt").mockImplementation(() => {
      requested.resolve()
      return ack.promise.then(() => pending) as never
    })
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })
    const turn = transport.runPromptTurn(
      {
        agent: undefined,
        model: undefined,
        variant: undefined,
        prompt: {
          messageID: pending.id,
          text: pending.payload.text,
          parts: [
            {
              type: "file",
              url: "data:image/png;base64,cG5n",
              filename: image.name,
              mime: image.mime,
              description: image.description,
              source: { type: "file", text: { start: 5, end: 14, value: "[Image 1]" } },
            },
          ],
        },
      },
      admitted.resolve,
    )
    await requested.promise
    if (first === "admission") {
      ack.resolve()
      await admitted.promise
    }
    expect(ui.commits).toEqual([])
    events.push({
      id: "evt_delivered",
      created: 1,
      type: "session.inbox.delivered",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1", inboxID: pending.id },
    })
    while (!ui.events.some((event) => event.type === "stream.patch" && event.patch.status === "waiting for assistant"))
      await Bun.sleep(0)
    messages.push({ id: pending.id, type: "user", ...pending.payload, time: { created: 1 } })
    ack.resolve()
    await admitted.promise

    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [
          {
            uri: "data:image/png;base64,cG5n",
            name: image.name,
            description: image.description,
            mention: image.mention,
          },
        ],
      }),
      expect.anything(),
    )
    const expected = [
      {
        kind: "user",
        source: "system",
        text: pending.payload.text,
        messageID: pending.id,
        phase: "start",
      },
      {
        kind: "user",
        source: "system",
        text: image.mention.text,
        mentioned: true,
        image: "data:image/png;base64,c2VydmVy",
        messageID: pending.id,
        partID: "image:0",
        phase: "final",
      },
      {
        kind: "user",
        source: "system",
        text: image.mention.text,
        mentioned: true,
        image: "data:image/png;base64,cG5n",
        messageID: pending.id,
        partID: "image:1",
        phase: "final",
      },
    ] satisfies StreamCommit[]
    expect(ui.commits).toEqual(expected)
    idle.resolve()
    await turn

    expect(ui.commits).toEqual(expected)
    await transport.close()
  })

  test.each([true, false])(
    "preserves visible image identity and suppresses unreplayed images with replay=%s",
    async (replay) => {
      const events = feed()
      events.push(connected())
      const ui = footer()
      const transport = await createTransport({
        sdk: sdk({
          streams: [events],
          messages: {
            ses_1: [
              {
                id: "msg_images",
                type: "user",
                text: "",
                files: [
                  image,
                  image,
                  { ...image, description: "Another diagram" },
                  { ...image, source: { type: "uri", uri: "file:///image.png" } },
                ],
                time: { created: 1 },
              },
            ],
          },
        }),
        sessionID: "ses_1",
        thinking: () => false,
        replay,
        footer: ui.api,
      })

      await transport.waitForIdle()
      expect(ui.commits).toHaveLength(replay ? 3 : 0)
      expect(ui.commits.every((commit) => commit.image === "data:image/png;base64,cG5n")).toBe(true)
      expect(new Set(ui.commits.map((commit) => commit.partID)).size).toBe(replay ? 3 : 0)
      await transport.close()
    },
  )

  test("renders projected compactions as labeled transcript boundaries", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({
        streams: [events],
        messages: {
          ses_1: [compaction("completed", "## Transport")],
        },
      }),
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })

    expect(ui.commits).toMatchObject([
      { text: "Compaction", compaction: true, messageID: "msg_compaction" },
      { text: "## Transport", phase: "progress", messageID: "msg_compaction" },
      { text: "", phase: "final", messageID: "msg_compaction" },
    ])
    await transport.close()
  })

  test("shows an active compaction boundary before live summary output without history replay", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({
        streams: [events],
        active: () => ({ ses_1: { type: "running" } }),
        messages: {
          ses_1: [compaction("running", "")],
        },
      }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })

    events.push({
      id: "evt_compaction_delta",
      created: 2,
      type: "session.compaction.delta",
      data: { sessionID: "ses_1", text: "Transport" },
    })
    events.push({
      id: "evt_compaction_ended",
      created: 3,
      type: "session.compaction.ended",
      durable: durable("ses_1", 3),
      data: { sessionID: "ses_1", reason: "auto", text: "Transport" },
    })

    while (!ui.commits.some((commit) => commit.phase === "final")) await Bun.sleep(0)
    expect(ui.commits).toMatchObject([
      { text: "Compaction", compaction: true, messageID: "msg_compaction" },
      { text: "Transport", phase: "progress", messageID: "msg_compaction" },
      { text: "", phase: "final", messageID: "msg_compaction" },
    ])
    await transport.close()
  })

  test("reports session title changes", async () => {
    const events = feed()
    events.push(connected())
    const titles: string[] = []
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: footer().api,
      onSessionTitle: (title) => titles.push(title),
    })

    events.push({
      id: "evt_renamed",
      created: 1,
      type: "session.renamed",
      durable: durable("ses_1", 1),
      data: { sessionID: "ses_1", title: "Greeting" },
    })

    while (titles.length === 0) await Bun.sleep(0)
    expect(titles).toEqual(["Greeting"])
    await transport.close()
  })

  test("preserves numeric footer tokens, context percentage, and cost-only usage", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
      provider: (id) =>
        id === "test" ? { id, name: "Test", models: { model: { limit: { context: 160_000 } } } } : undefined,
    })

    events.push({
      id: "evt_step_started",
      created: 1,
      type: "session.step.started",
      durable: durable("ses_1", 1),
      data: {
        started: 1,
        sessionID: "ses_1",
        assistantMessageID: "msg_assistant",
        agent: "build",
        model: { providerID: "test", id: "model" },
      },
    })
    events.push({
      id: "evt_step_ended",
      created: 2,
      type: "session.step.ended",
      durable: durable("ses_1", 2),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_assistant",
        finish: "stop",
        cost: 0,
        tokens: { input: 7_000, output: 500, reasoning: 8, cache: { read: 0, write: 0 } },
      },
    })

    while (!ui.events.some((event) => event.type === "stream.patch" && event.patch.usage)) await Bun.sleep(0)
    expect(ui.events).toContainEqual({ type: "stream.patch", patch: { usage: { tokens: 7_508, percent: 5 } } })

    events.push({
      id: "evt_cost_only",
      created: 3,
      type: "session.step.ended",
      durable: durable("ses_1", 3),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_cost_only",
        finish: "stop",
        cost: 0.1234,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    })
    while (!ui.events.some((event) => event.type === "stream.patch" && event.patch.usage?.cost)) await Bun.sleep(0)
    expect(ui.events).toContainEqual({
      type: "stream.patch",
      patch: { usage: { tokens: 0, percent: undefined, cost: 0.1234 } },
    })
    await transport.close()
  })

  test("a reply shows while hidden tools hold it back, and goes away if a tool call follows", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events], messages: { ses_1: [] } }),
      sessionID: "ses_1",
      thinking: () => false,
      tools: () => false,
      footer: ui.api,
    })
    const held = () => ui.events.flatMap((event) => (event.type === "stream.held" ? [event.commit?.text] : []))
    const text = (id: string, delta: string) =>
      events.push({
        id,
        created: 1,
        type: "session.text.delta",
        data: { sessionID: "ses_1", assistantMessageID: "msg_work", ordinal: 0, delta },
      })
    text("evt_1", "I'll ")
    text("evt_2", "check.")
    events.push({
      id: "evt_3",
      created: 2,
      type: "session.tool.input.started",
      durable: durable("ses_1", 1),
      data: { sessionID: "ses_1", assistantMessageID: "msg_work", id: "call_read", name: "read" },
    })
    while (held().length < 3) await Bun.sleep(0)

    expect(held()).toEqual(["I'll ", "I'll check.", undefined])
    expect(ui.commits).toEqual([])
    await transport.close()
  })

  test("turning tools on during a reply prints its text before the tool call that follows", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    let tools = false
    const transport = await createTransport({
      sdk: sdk({ streams: [events], messages: { ses_1: [] } }),
      sessionID: "ses_1",
      thinking: () => false,
      tools: () => tools,
      footer: ui.api,
    })
    const call = { sessionID: "ses_1", assistantMessageID: "msg_work", id: "call_1" }
    events.push({
      id: "evt_1",
      created: 1,
      type: "session.text.delta",
      data: { sessionID: "ses_1", assistantMessageID: "msg_work", ordinal: 0, delta: "I'll run it." },
    })
    while (!ui.events.some((event) => event.type === "stream.held")) await Bun.sleep(0)
    tools = true
    events.push({
      id: "evt_2",
      created: 2,
      type: "session.tool.input.started",
      durable: durable("ses_1", 1),
      data: { ...call, name: "bash" },
    })
    events.push({
      id: "evt_3",
      created: 3,
      type: "session.tool.called",
      durable: durable("ses_1", 2),
      data: { ...call, input: { command: "ls" }, executed: true },
    })
    events.push({
      id: "evt_4",
      created: 4,
      type: "session.tool.success",
      durable: durable("ses_1", 3, 2),
      data: { ...call, content: [{ type: "text", text: "file" }], metadata: {}, executed: true },
    })
    events.push({
      id: "evt_5",
      created: 5,
      type: "session.execution.succeeded",
      durable: durable("ses_1", 4),
      data: { sessionID: "ses_1" },
    })
    while (!ui.commits.some((commit) => commit.kind === "tool")) await Bun.sleep(0)

    expect(ui.commits.map((commit) => commit.kind)).toEqual(["assistant", "tool"])
    await transport.close()
  })

  test("hides tool-side assistant narration when tools are disabled", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events], messages: { ses_1: [] } }),
      sessionID: "ses_1",
      thinking: () => false,
      tools: () => false,
      footer: ui.api,
    })
    const tokens = { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }

    events.push({
      id: "evt_work_text",
      created: 1,
      type: "session.text.delta",
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_work",
        ordinal: 0,
        delta: "I'll check.",
      },
    })
    events.push({
      id: "evt_tool_start",
      created: 2,
      type: "session.tool.input.started",
      durable: durable("ses_1", 1),
      data: { sessionID: "ses_1", assistantMessageID: "msg_work", id: "call_read", name: "read" },
    })
    events.push({
      id: "evt_tool_called",
      created: 3,
      type: "session.tool.called",
      durable: durable("ses_1", 2),
      data: { sessionID: "ses_1", assistantMessageID: "msg_work", id: "call_read", input: {}, executed: true },
    })
    events.push({
      id: "evt_work_step",
      created: 4,
      type: "session.step.ended",
      durable: durable("ses_1", 3),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_work",
        finish: "tool-calls",
        cost: 0,
        tokens,
      },
    })
    events.push({
      id: "evt_final_text",
      created: 5,
      type: "session.text.delta",
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_final",
        ordinal: 0,
        delta: "Done.",
      },
    })
    events.push({
      id: "evt_final_step",
      created: 6,
      type: "session.step.ended",
      durable: durable("ses_1", 4),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_final",
        finish: "stop",
        cost: 0,
        tokens,
      },
    })

    while (!ui.commits.some((commit) => commit.text === "Done.")) await Bun.sleep(0)
    expect(
      ui.commits.filter((commit) => commit.kind === "assistant" || commit.kind === "tool").map((commit) => commit.text),
    ).toEqual(["Done."])
    await transport.close()
  })

  test.each([
    ["before its live events", ""],
    ["halfway through its live events", "One "],
  ])("prints a reply once when the stored message is read %s and tools are disabled", async (_, early) => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const messages: Record<string, SessionMessages> = { ses_1: [] }
    const titles: string[] = []
    const transport = await createTransport({
      sdk: sdk({ streams: [events], messages }),
      onSessionTitle: (title) => titles.push(title),
      sessionID: "ses_1",
      thinking: () => false,
      tools: () => false,
      footer: ui.api,
    })
    const text = "One two."
    const reply = { sessionID: "ses_1", assistantMessageID: "msg_reply", ordinal: 0 }
    const seen = async (id: string, title: string) => {
      events.push({
        id,
        created: 9,
        type: "session.renamed",
        durable: durable("ses_1", 9),
        data: { sessionID: "ses_1", title },
      })
      while (titles.at(-1) !== title) await Bun.sleep(0)
    }

    if (early) events.push({ id: "evt_1", created: 1, type: "session.text.delta", data: { ...reply, delta: early } })
    await seen("evt_2", "early")
    messages.ses_1 = [
      {
        id: "msg_reply",
        type: "assistant",
        agent: "build",
        model: { providerID: "test", id: "model" },
        content: [{ type: "text", text }],
        time: { created: 1, completed: 2 },
      },
    ]
    await transport.waitForIdle()
    const delta = text.slice(early.length)
    events.push({ id: "evt_3", created: 3, type: "session.text.delta", data: { ...reply, delta } })
    events.push({
      id: "evt_4",
      created: 4,
      type: "session.text.ended",
      durable: durable("ses_1", 4),
      data: { ...reply, text },
    })
    events.push({
      id: "evt_5",
      created: 5,
      type: "session.execution.succeeded",
      durable: durable("ses_1", 5),
      data: { sessionID: "ses_1" },
    })
    await seen("evt_6", "late")

    expect(
      ui.commits
        .filter((commit) => commit.kind === "assistant")
        .map((commit) => commit.text)
        .join(""),
    ).toBe(text)
    await transport.close()
  })

  test("hides tool-side assistant narration from hydrated history when tools are disabled", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({
        streams: [events],
        messages: {
          ses_1: [
            {
              id: "msg_final",
              type: "assistant",
              agent: "build",
              model: { providerID: "test", id: "model" },
              content: [{ type: "text", text: "Done." }],
              time: { created: 4, completed: 5 },
            },
            {
              id: "msg_work",
              type: "assistant",
              agent: "build",
              model: { providerID: "test", id: "model" },
              content: [
                { type: "text", text: "I'll check." },
                toolPart("read", {
                  status: "completed",
                  input: {},
                  content: [{ type: "text", text: "file" }],
                }),
              ],
              time: { created: 2, completed: 3 },
            },
            { id: "msg_user", type: "user", text: "what happened", files: [], agents: [], time: { created: 1 } },
          ],
        },
      }),
      sessionID: "ses_1",
      thinking: () => false,
      tools: () => false,
      replay: true,
      footer: ui.api,
    })

    while (!ui.commits.some((commit) => commit.text === "Done.")) await Bun.sleep(0)
    expect(
      ui.commits
        .filter((commit) => commit.kind === "user" || commit.kind === "assistant" || commit.kind === "tool")
        .map((commit) => commit.text),
    ).toEqual(["what happened", "", "Done."])
    // What it read is kept for when tools are shown, without the words around it.
    expect(ui.commits.flatMap((commit) => commit.activity?.looks ?? [])).toHaveLength(1)
    await transport.close()
  })

  test("gives each sent message the agent it went to, from history and live", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const user = (id: string) => ({ id, type: "user" as const, text: id, time: { created: 1 } })
    const transport = await createTransport({
      sdk: sdk({
        streams: [events],
        messages: {
          // Newest first, as the server lists them.
          ses_1: [
            {
              id: "msg_reply",
              type: "assistant",
              agent: "plan",
              model: { providerID: "test", id: "model" },
              content: [{ type: "text", text: "Planned." }],
              time: { created: 1, completed: 1 },
            },
            user("answered"),
            { id: "msg_switch", type: "agent-switched", agent: "plan", previous: "build", time: { created: 1 } },
            user("stopped"),
          ],
        },
      }),
      sessionID: "ses_1",
      thinking: () => false,
      tools: () => false,
      replay: true,
      footer: ui.api,
    })
    events.push({
      id: "evt_agent",
      created: 2,
      type: "session.agent.selected",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1", agent: "review" },
    })
    events.push({
      id: "evt_enqueued",
      created: 2,
      type: "session.inbox.enqueued",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        inboxID: "live",
        item: { type: "user", payload: { text: "live" }, delivery: "steer" },
      },
    })
    events.push({
      id: "evt_delivered",
      created: 2,
      type: "session.inbox.delivered",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1", inboxID: "live" },
    })
    while (!ui.commits.some((commit) => commit.text === "live")) await Bun.sleep(0)
    expect(ui.commits.filter((commit) => commit.kind === "user").map((commit) => [commit.text, commit.agent])).toEqual([
      ["stopped", "build"],
      ["answered", "plan"],
      ["live", "review"],
    ])
    await transport.close()
  })

  test("recursively hydrates blockers for direct and transitive descendants", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      sessions: [
        { id: "ses_child", parentID: "ses_1", title: "Child", time: { updated: 2 } },
        { id: "ses_grandchild", parentID: "ses_child", title: "Grandchild", time: { updated: 1 } },
      ],
      forms: {
        ses_child: [form("frm_child", "ses_child")],
        ses_grandchild: [form("frm_grandchild", "ses_grandchild")],
      },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const snapshots = ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))

    expect(snapshots.at(-1)?.tabs.map((item) => item.sessionID)).toEqual(["ses_child", "ses_grandchild"])
    expect(snapshots.at(-1)?.forms.map((item) => item.id)).toEqual(["frm_child", "frm_grandchild"])
    expect(
      ui.events.find(
        (event) => event.type === "stream.view" && event.view.type === "form" && event.view.request.id === "frm_child",
      ),
    ).toMatchObject({
      type: "stream.view",
      view: { type: "form", request: { id: "frm_child", sessionID: "ses_child" } },
    })
    transport.settleForm?.("ses_child", "frm_child")
    expect(ui.events.at(-1)).toMatchObject({
      type: "stream.view",
      view: { type: "form", request: { id: "frm_grandchild", sessionID: "ses_grandchild" } },
    })
    await transport.close()
  })

  test("resolves a pre-existing child permission from its exact source message at startup", async () => {
    const events = feed()
    events.push(connected())
    const sourceMessage = {
      id: "msg_child_source",
      type: "assistant" as const,
      agent: "build",
      model: { providerID: "test", id: "model" },
      content: [
        toolPart(
          "shell",
          {
            status: "running" as const,
            input: { command: "git status --short" },
            metadata: {},
          },
          "call_child_source",
        ),
      ],
      time: { created: 1 },
    }
    const permission: PermissionRequest = {
      id: "per_child_startup",
      sessionID: "ses_child",
      action: "shell",
      resources: ["git status --short"],
      source: { type: "tool", messageID: "msg_child_source", id: "call_child_source" },
    }
    const client = sdk({
      streams: [events],
      sessions: [{ id: "ses_child", parentID: "ses_1", title: "Child", time: { updated: 1 } }],
      permissions: { ses_child: [permission] },
      messages: {
        ses_child: [sourceMessage],
      },
    })
    const releaseSource = defer<void>()
    let sourceLookups = 0
    spyOn(client.session.message, "get").mockImplementation(async () => {
      sourceLookups++
      if (sourceLookups === 1) throw new Error("source temporarily unavailable")
      await releaseSource.promise
      return sourceMessage as never
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })

    while (sourceLookups < 2) await Bun.sleep(0)
    expect(
      ui.events.some(
        (event) =>
          event.type === "stream.view" && event.view.type === "permission" && event.view.request.id === permission.id,
      ),
    ).toBe(false)
    releaseSource.resolve()
    while (
      !ui.events.some(
        (event) =>
          event.type === "stream.view" && event.view.type === "permission" && event.view.request.id === permission.id,
      )
    )
      await Bun.sleep(0)

    expect(client.session.message.get).toHaveBeenCalledWith(
      { sessionID: "ses_child", messageID: "msg_child_source" },
      { signal: expect.any(AbortSignal) },
    )
    expect(
      ui.events.find(
        (event) =>
          event.type === "stream.view" && event.view.type === "permission" && event.view.request.id === permission.id,
      ),
    ).toMatchObject({
      view: {
        request: {
          tool: {
            id: "call_child_source",
            name: "shell",
            state: { status: "running", input: { command: "git status --short" } },
          },
        },
      },
    })
    expect(client.message.list).not.toHaveBeenCalledWith(
      expect.objectContaining({ sessionID: "ses_child" }),
      expect.anything(),
    )
    await transport.close()
  })

  test("reduces nested form owners idempotently and filters global events by directory", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      sessions: [{ id: "ses_child", parentID: "ses_1", title: "Child", time: { updated: 1 } }],
      globalLocation: { directory: "/work" },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      location: { directory: "/work" },
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const child = form("frm_child_live", "ses_child")
    events.push({ id: "evt_child_form", created: 1, type: "form.created", data: { form: eventForm(child) } })
    events.push({ id: "evt_child_form_retry", created: 2, type: "form.created", data: { form: eventForm(child) } })
    while (
      !ui.events.some(
        (event) => event.type === "stream.view" && event.view.type === "form" && event.view.request.id === child.id,
      )
    )
      await Bun.sleep(0)
    const childSnapshots = ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    expect(childSnapshots.at(-1)?.forms.filter((item) => item.id === child.id)).toHaveLength(1)

    events.push({
      id: "evt_child_form_done",
      created: 3,
      type: "form.replied",
      data: { id: child.id, sessionID: "ses_child", answer: { answer: "yes" } },
    })
    const global = form("frm_global_live", "global")
    events.push({
      id: "evt_global_wrong",
      created: 4,
      type: "form.created",
      location: { directory: "/other" },
      data: { form: eventForm(global) },
    })
    await Bun.sleep(0)
    expect(
      ui.events.some(
        (event) => event.type === "stream.view" && event.view.type === "form" && event.view.request.id === global.id,
      ),
    ).toBe(false)
    events.push({
      id: "evt_global_right",
      created: 5,
      type: "form.created",
      location: { directory: "/work" },
      data: { form: eventForm(global) },
    })
    while (
      !ui.events.some(
        (event) => event.type === "stream.view" && event.view.type === "form" && event.view.request.id === global.id,
      )
    )
      await Bun.sleep(0)
    expect(ui.events.at(-1)).toMatchObject({
      type: "stream.view",
      view: {
        type: "form",
        request: { id: "frm_global_live", location: { directory: "/work" } },
      },
    })
    const beforeCancel = ui.events.filter((event) => event.type === "stream.view").length
    events.push({
      id: "evt_global_done",
      created: 6,
      type: "form.cancelled",
      location: { directory: "/work" },
      data: { id: global.id, sessionID: "global" },
    })
    while (ui.events.filter((event) => event.type === "stream.view").length === beforeCancel) await Bun.sleep(0)
    expect(ui.events.filter((event) => event.type === "stream.view").at(-1)).toEqual({
      type: "stream.view",
      view: { type: "prompt" },
    })
    await transport.close()
  })

  test("waits authoritatively and reconciles the projected terminal suffix", async () => {
    const events = feed()
    events.push(connected())
    const settled = defer()
    const messages: SessionMessages = []
    const client = sdk({
      streams: [events],
      messages: { ses_1: messages },
      wait: () => settled.promise,
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })

    let admitted = false
    spyOn(client.session, "prompt").mockImplementation((request) => {
      admitted = true
      return ok(promptAdmission(request)) as never
    })

    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_prompt", text: "hello", parts: [] },
    })
    while (!admitted) await Bun.sleep(0)
    events.push({
      id: "evt_prompted",
      created: 0,
      type: "session.inbox.delivered",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        inboxID: "msg_prompt",
      },
    })
    events.push({
      id: "evt_text",
      created: 0,
      type: "session.text.delta",
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_assistant",
        ordinal: 0,
        delta: "ans",
      },
    })
    events.push({
      id: "evt_settled",
      created: 0,
      type: "session.execution.succeeded",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1" },
    })
    let done = false
    void turn.then(() => {
      done = true
    })
    await Bun.sleep(0)
    expect(done).toBe(false)
    messages.push(
      { id: "msg_prompt", type: "user", text: "hello", time: { created: 2 } },
      {
        id: "msg_assistant",
        type: "assistant",
        agent: "build",
        model: { providerID: "test", id: "model" },
        content: [{ type: "text", text: "answer" }],
        time: { created: 3, completed: 4 },
      },
    )
    settled.resolve()
    await turn

    expect(ui.commits.map((item) => item.text)).toEqual(["hello", "ans", "wer"])
    await transport.close()
  })

  test.each(["queue", "steer"] as const)("keeps pending %s out of scrollback until delivery", async (delivery) => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      pending: {
        ses_1: [
          {
            id: "msg_queued",
            sessionID: "ses_1",
            time: { created: 1 },
            type: "user",
            payload: {
              text: "follow up",
              files: [image],
              skills: [
                { id: "effect", name: "Effect", text: "Use Effect services" },
                { id: "effect", name: "Effect" },
              ],
            },
            delivery: "queue",
          },
          {
            id: "msg_cancelled",
            sessionID: "ses_1",
            time: { created: 2 },
            type: "user",
            payload: { text: "remove me", files: [image] },
            delivery,
          },
        ],
      },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const pending = () =>
      ui.events
        .findLast((item) => item.type === "queued.prompts")
        ?.prompts.map((item) => [item.messageID, item.delivery])

    expect(pending()).toEqual([
      ["msg_queued", "queue"],
      ["msg_cancelled", delivery],
    ])
    events.push({
      id: "evt_steered",
      created: 3,
      type: "session.inbox.delivery.changed",
      durable: durable("ses_1", 2),
      data: { sessionID: "ses_1", inboxID: "msg_queued", delivery: "steer" },
    })
    while (pending()?.[0]?.[1] !== "steer") await Bun.sleep(0)

    expect(pending()).toEqual([
      ["msg_queued", "steer"],
      ["msg_cancelled", delivery],
    ])
    expect(ui.commits).toEqual([])
    events.push({
      id: "evt_queued",
      created: 4,
      type: "session.inbox.delivery.changed",
      durable: durable("ses_1", 3),
      data: { sessionID: "ses_1", inboxID: "msg_queued", delivery: "queue" },
    })
    while (pending()?.[0]?.[1] !== "queue") await Bun.sleep(0)
    expect(pending()).toEqual([
      ["msg_queued", "queue"],
      ["msg_cancelled", delivery],
    ])
    events.push({
      id: "evt_cancelled",
      created: 5,
      type: "session.inbox.cancelled",
      durable: durable("ses_1", 4),
      data: { sessionID: "ses_1", inboxID: "msg_cancelled" },
    })
    while (pending()?.length !== 1) await Bun.sleep(0)
    expect(pending()).toEqual([["msg_queued", "queue"]])
    expect(ui.commits).toEqual([])
    events.push({
      id: "evt_promoted",
      created: 6,
      type: "session.inbox.delivered",
      durable: durable("ses_1", 5),
      data: { sessionID: "ses_1", inboxID: "msg_queued" },
    })
    while (pending()?.length !== 0) await Bun.sleep(0)
    expect(ui.commits.filter((item) => item.messageID === "msg_queued")).toHaveLength(3)
    expect(ui.commits.filter((commit) => !commit.image)).toEqual([
      expect.objectContaining({ kind: "system", partID: "skill:effect", text: 'Skill "Effect"' }),
      expect.objectContaining({ kind: "user", text: "follow up" }),
    ])
    expect(ui.commits.filter((commit) => commit.image)).toEqual([
      expect.objectContaining({ kind: "user", messageID: "msg_queued", image: "data:image/png;base64,cG5n" }),
    ])
    const prompt = spyOn(client.session, "prompt").mockImplementation(
      (request) => ok(promptAdmission(request)) as never,
    )
    await transport.admitPromptTurn(
      {
        agent: "review",
        model: { providerID: "test", modelID: "next" },
        variant: "high",
        prompt: { messageID: "msg_next", text: "another", parts: [] },
      },
      delivery,
    )
    expect(client.session.switchAgent).toHaveBeenCalledWith({ sessionID: "ses_1", agent: "review" }, expect.anything())
    expect(client.session.switchModel).toHaveBeenCalledWith(
      { sessionID: "ses_1", model: { providerID: "test", id: "next", variant: "high" } },
      expect.anything(),
    )
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ delivery }), expect.anything())
    expect(pending()).toEqual([["msg_next", delivery]])
    expect(ui.commits.some((commit) => commit.messageID === "msg_next")).toBe(false)
    events.push({
      id: "evt_earlier_admission",
      created: 3,
      type: "session.inbox.enqueued",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        inboxID: "msg_earlier",
        item: { type: "user", payload: { text: "earlier" }, delivery: "steer" },
      },
    })
    await Bun.sleep(10)
    expect(pending()).toEqual([
      ["msg_next", delivery],
      ["msg_earlier", "steer"],
    ])
    expect(ui.commits.some((commit) => commit.messageID === "msg_earlier")).toBe(false)
    await transport.close()
  })

  test("reports an observed execution failure before prompt promotion", async () => {
    const events = feed()
    events.push(connected())
    const idle = defer()
    const client = sdk({ streams: [events], messages: { ses_1: [] }, wait: () => idle.promise })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let admitted = false
    spyOn(client.session, "prompt").mockImplementation((request) => {
      admitted = true
      return ok(promptAdmission(request)) as never
    })

    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_prompt", text: "hello", parts: [] },
    })
    while (!admitted) await Bun.sleep(0)
    events.push({
      id: "evt_failed",
      created: 2,
      type: "session.execution.failed",
      durable: durable("ses_1", 2),
      data: { sessionID: "ses_1", error: { type: "unknown", message: "instructions unavailable" } },
    })
    await Bun.sleep(0)
    idle.resolve()

    await turn
    expect(ui.commits).toContainEqual(
      expect.objectContaining({ kind: "error", messageID: "msg_failed", text: "instructions unavailable" }),
    )
    await transport.close()
  })

  test("shows an execution-only failure once, below the latest promoted prompt", async () => {
    const events = feed()
    events.push(connected())
    const idle = defer()
    const messages: SessionMessages = []
    const client = sdk({ streams: [events], messages: { ses_1: messages }, wait: () => idle.promise })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let admitted = false
    spyOn(client.session, "prompt").mockImplementation((request) => {
      admitted = true
      return ok(promptAdmission(request)) as never
    })

    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_prompt", text: "hello", parts: [] },
    })
    while (!admitted) await Bun.sleep(0)
    events.push({
      id: "evt_prompt_promoted",
      created: 2,
      type: "session.inbox.delivered",
      durable: durable("ses_1", 2),
      data: { sessionID: "ses_1", inboxID: "msg_prompt" },
    })
    await transport.admitPromptTurn(
      {
        agent: undefined,
        model: undefined,
        variant: undefined,
        prompt: { messageID: "msg_queued", text: "follow up", parts: [] },
      },
      "queue",
    )
    events.push({
      id: "evt_queued_promoted",
      created: 3,
      type: "session.inbox.delivered",
      durable: durable("ses_1", 3),
      data: { sessionID: "ses_1", inboxID: "msg_queued" },
    })
    events.push({
      id: "evt_failed",
      created: 4,
      type: "session.execution.failed",
      durable: durable("ses_1", 4),
      data: { sessionID: "ses_1", error: { type: "unknown", message: "model unavailable" } },
    })
    await Bun.sleep(0)
    messages.push(
      { id: "msg_prompt", type: "user", text: "hello", time: { created: 2 } },
      { id: "msg_queued", type: "user", text: "follow up", time: { created: 3 } },
    )
    idle.resolve()

    await turn
    expect(ui.commits.map((commit) => commit.text)).toEqual(["hello", "follow up", "model unavailable"])
    await transport.close()
  })

  test("sends local file and directory mentions as structured prompt files", async () => {
    await using tmp = await tmpdir()
    const filePath = path.join(tmp.path, "note.ts")
    const directoryPath = path.join(tmp.path, "docs")
    await Bun.write(filePath, "export const answer = 42\n")
    await fs.mkdir(directoryPath)
    await Bun.write(path.join(directoryPath, "README.md"), "# hello\n")

    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let request: Parameters<OpenCodeClient["session"]["prompt"]>[0] | undefined
    spyOn(client.session, "prompt").mockImplementation((input) => {
      request = input
      queueMicrotask(() => {
        events.push({
          id: "evt_prompted",
          created: 0,
          type: "session.inbox.delivered",
          durable: durable("ses_1"),
          data: {
            sessionID: "ses_1",
            inboxID: "msg_prompt",
          },
        })
        events.push({
          id: "evt_settled",
          created: 0,
          type: "session.execution.succeeded",
          durable: durable("ses_1"),
          data: { sessionID: "ses_1" },
        })
      })
      return ok({ data: promptAdmission(input) }) as never
    })

    await transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: {
        messageID: "msg_prompt",
        text: "Review @note.ts and @docs",
        parts: [
          {
            type: "file",
            url: pathToFileURL(filePath).href,
            mime: "text/plain",
            filename: "note.ts",
            source: { type: "file", path: "note.ts", text: { start: 7, end: 15, value: "@note.ts" } },
          },
          {
            type: "file",
            url: pathToFileURL(`${directoryPath}${path.sep}`).href,
            mime: "application/x-directory",
            filename: "docs",
            source: { type: "file", path: "docs/", text: { start: 20, end: 25, value: "@docs" } },
          },
        ],
      },
    })

    expect(request?.text).toBe("Review @note.ts and @docs")
    expect(request?.files).toEqual([
      {
        uri: pathToFileURL(filePath).href,
        name: "note.ts",
        mention: { start: 7, end: 15, text: "@note.ts" },
      },
      {
        uri: pathToFileURL(`${directoryPath}${path.sep}`).href,
        name: "docs",
        mention: { start: 20, end: 25, text: "@docs" },
      },
    ])
    await transport.close()
  })

  test("sends attached file mentions as structured prompt files without reading them", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const remoteRead = spyOn(client.file, "read")
    const remoteList = spyOn(client.file, "list")
    const transport = await createTransport({
      sdk: client,
      location: { directory: "/remote/project" },
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let request: Parameters<OpenCodeClient["session"]["prompt"]>[0] | undefined
    // The generated method has conditional return types for throwOnError; this mock represents the successful branch.
    // @ts-expect-error successful SDK response is valid for both modes at runtime
    spyOn(client.session, "prompt").mockImplementation((input) => {
      request = input
      queueMicrotask(() => {
        events.push({
          id: "evt_prompted",
          created: 0,
          type: "session.inbox.delivered",
          durable: durable("ses_1"),
          data: {
            sessionID: "ses_1",
            inboxID: "msg_prompt",
          },
        })
        events.push({
          id: "evt_settled",
          created: 0,
          type: "session.execution.succeeded",
          durable: durable("ses_1"),
          data: { sessionID: "ses_1" },
        })
      })
      return ok({ data: promptAdmission(input) })
    })

    await transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: {
        messageID: "msg_prompt",
        text: "Review @note.ts and @docs",
        parts: [
          {
            type: "file",
            url: "file:///remote/project/note.ts",
            mime: "text/plain",
            filename: "note.ts",
            source: { type: "file", path: "note.ts", text: { start: 7, end: 15, value: "@note.ts" } },
          },
          {
            type: "file",
            url: "file:///remote/project/docs",
            mime: "application/x-directory",
            filename: "docs",
            source: { type: "file", path: "docs", text: { start: 20, end: 25, value: "@docs" } },
          },
        ],
      },
    })

    expect(remoteRead).not.toHaveBeenCalled()
    expect(remoteList).not.toHaveBeenCalled()
    expect(request?.text).toBe("Review @note.ts and @docs")
    expect(request?.files).toEqual([
      {
        uri: "file:///remote/project/note.ts",
        name: "note.ts",
        mention: { start: 7, end: 15, text: "@note.ts" },
      },
      {
        uri: "file:///remote/project/docs",
        name: "docs",
        mention: { start: 20, end: 25, text: "@docs" },
      },
    ])
    await transport.close()
  })

  test("sends local media mentions as structured prompt files", async () => {
    await using tmp = await tmpdir()
    const filePath = path.join(tmp.path, "diagram.png")
    await Bun.write(filePath, Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00))

    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let request: Parameters<OpenCodeClient["session"]["prompt"]>[0] | undefined
    // The generated method has conditional return types for throwOnError; this mock represents the successful branch.
    // @ts-expect-error successful SDK response is valid for both modes at runtime
    spyOn(client.session, "prompt").mockImplementation((input) => {
      request = input
      queueMicrotask(() => {
        events.push({
          id: "evt_prompted",
          created: 0,
          type: "session.inbox.delivered",
          durable: durable("ses_1"),
          data: {
            sessionID: "ses_1",
            inboxID: "msg_prompt",
          },
        })
        events.push({
          id: "evt_settled",
          created: 0,
          type: "session.execution.succeeded",
          durable: durable("ses_1"),
          data: { sessionID: "ses_1" },
        })
      })
      return ok({ data: promptAdmission(input) })
    })

    await transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: {
        messageID: "msg_prompt",
        text: "Review @diagram.png",
        parts: [
          {
            type: "file",
            url: pathToFileURL(filePath).href,
            mime: "text/plain",
            filename: "diagram.png",
            source: { type: "file", path: "diagram.png", text: { start: 7, end: 19, value: "@diagram.png" } },
          },
        ],
      },
    })

    expect(request?.text).toBe("Review @diagram.png")
    expect(request?.files).toEqual([
      {
        name: "diagram.png",
        uri: pathToFileURL(filePath).href,
        mention: { start: 7, end: 19, text: "@diagram.png" },
      },
    ])
    await transport.close()
  })

  test("shows blockers and replies through the runtime-owned session API", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    events.push({
      id: "evt_permission",
      created: 0,
      type: "permission.asked",
      data: { id: "per_1", sessionID: "ses_1", action: "read", resources: ["/tmp/file"] },
    })

    await Bun.sleep(0)
    expect(ui.events).toContainEqual({
      type: "stream.view",
      view: {
        type: "permission",
        request: {
          id: "per_1",
          sessionID: "ses_1",
          action: "read",
          resources: ["/tmp/file"],
        },
      },
    })
    await transport.close()
  })

  test("waits again when session.wait loses its transport before the session settles", async () => {
    const events = feed()
    events.push(connected())
    const messages: SessionMessages = []
    let waits = 0
    const client = sdk({
      streams: [events],
      messages: { ses_1: messages },
      wait: () => {
        waits++
        if (waits > 1) return ok(undefined)
        messages.push({ id: "msg_settled", type: "user", text: "settled", time: { created: 1 } })
        return Promise.reject(
          new ClientError("Transport", { cause: new DOMException("The operation timed out.", "TimeoutError") }),
        )
      },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: false,
      footer: ui.api,
    })

    await transport.waitForIdle()

    expect(waits).toBe(2)
    expect(ui.commits.map((item) => item.text)).toEqual(["settled"])
    await transport.close()
  })

  test("reconnects and hydrates without completing before session.wait", async () => {
    const first = feed()
    const second = feed()
    first.push(connected("evt_connected_1"))
    second.push(connected("evt_connected_2"))
    const idle = defer()
    let running = true
    const client = sdk({
      streams: [first, second],
      active: () => {
        const active: Record<string, { type: "running" }> = {}
        if (running) active.ses_1 = { type: "running" }
        return active
      },
      wait: () => idle.promise,
    })
    let projected = false
    spyOn(client.message, "list").mockImplementation(() =>
      ok({
        data: projected
          ? [
              {
                id: "msg_prompt",
                type: "user",
                text: "hello",
                files: [],
                agents: [],
                time: { created: 2 },
              },
            ]
          : [],
        cursor: {},
      }),
    )
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let admitted = false
    // The generated method has conditional return types for throwOnError; this mock represents the successful branch.
    // @ts-expect-error successful SDK response is valid for both modes at runtime
    spyOn(client.session, "prompt").mockImplementation((request) => {
      admitted = true
      return ok({ data: promptAdmission(request) })
    })

    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_prompt", text: "hello", parts: [] },
    })
    while (!admitted) await Bun.sleep(0)
    projected = true
    running = false
    second.push({
      id: "evt_prior_failed",
      created: 1,
      type: "session.execution.failed",
      durable: durable("ses_1", 1),
      data: { sessionID: "ses_1", error: { type: "unknown", message: "prior execution failed" } },
    })
    second.push({
      id: "evt_prompted",
      created: 2,
      type: "session.inbox.delivered",
      durable: durable("ses_1", 2),
      data: { sessionID: "ses_1", inboxID: "msg_prompt" },
    })
    first.close()
    while (!ui.events.some((event) => event.type === "stream.patch" && event.patch.status === "reconnecting"))
      await Bun.sleep(0)
    idle.resolve()
    await turn
    await transport.close()
  })

  test("renders the user row once when reconnect hydration recovers a missed delivery", async () => {
    const first = feed()
    const second = feed()
    first.push(connected("evt_connected_1"))
    second.push(connected("evt_connected_2"))
    const idle = defer()
    let running = true
    let projected = false
    const client = sdk({
      streams: [first, second],
      wait: () => idle.promise,
      active: () => {
        const active: Record<string, { type: "running" }> = {}
        if (running) active.ses_1 = { type: "running" }
        return active
      },
    })
    spyOn(client.message, "list").mockImplementation(() =>
      ok({
        data: projected
          ? [
              {
                id: "msg_prompt",
                type: "user",
                text: "hello",
                files: [image],
                agents: [],
                time: { created: 2 },
              },
            ]
          : [],
        cursor: {},
      }),
    )
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let admitted = false
    spyOn(client.session, "prompt").mockImplementation((request) => {
      admitted = true
      return ok(promptAdmission(request)) as never
    })

    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_prompt", text: "hello", parts: [] },
    })
    while (!admitted) await Bun.sleep(0)
    projected = true
    running = false
    first.close()
    while (!ui.commits.some((commit) => commit.image)) await Bun.sleep(0)
    idle.resolve()
    await turn

    expect(
      ui.commits.filter((item) => item.kind === "user" && !item.image && item.messageID === "msg_prompt"),
    ).toHaveLength(1)
    expect(ui.commits.filter((item) => item.image)).toEqual([
      expect.objectContaining({ kind: "user", messageID: "msg_prompt", image: "data:image/png;base64,cG5n" }),
    ])
    await transport.close()
  })

  test("replaces the client for buffered hydration, descendants, turns, and interrupts", async () => {
    const firstEvents = feed()
    const secondEvents = feed()
    firstEvents.push(connected("evt_connected_1"))
    secondEvents.push(connected("evt_connected_2"))
    const first = sdk({ streams: [firstEvents] })
    const second = sdk({
      streams: [secondEvents],
      sessions: [{ id: "ses_child", parentID: "ses_1", title: "Child", time: { updated: 2 } }],
      forms: { ses_child: [form("frm_child", "ses_child")] },
    })
    const firstPrompt = spyOn(first.session, "prompt")
    const firstInterrupt = spyOn(first.session, "interrupt")
    spyOn(first.message, "list").mockImplementation(() =>
      ok({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "test", id: "model" },
            content: [{ type: "text", text: "partial" }],
            time: { created: 1 },
          },
        ],
        cursor: {},
      }),
    )
    let releaseHydration!: () => void
    let replacementHydrating = false
    const hydration = new Promise<void>((resolve) => {
      releaseHydration = resolve
    })
    let releaseCatalog!: () => void
    let refreshes = 0
    const catalog = new Promise<void>((resolve) => {
      releaseCatalog = resolve
    })
    spyOn(second.message, "list").mockImplementation(async (request) => {
      if (request.sessionID !== "ses_1") return ok({ data: [], cursor: {} })
      replacementHydrating = true
      await hydration
      return ok({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "test", id: "model" },
            content: [{ type: "text", text: "partial replacement" }],
            time: { created: 1 },
          },
        ],
        cursor: {},
      })
    })
    const current: OpenCodeClient[] = []
    const ui = footer()
    const transport = await createTransport({
      sdk: first,
      reconnect: async () => second,
      onClient: (client) => current.push(client),
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
      onCatalogRefresh: () => {
        refreshes++
        if (refreshes === 2) return catalog
      },
    })

    firstEvents.close()
    while (!replacementHydrating) await Bun.sleep(0)
    const prompt = spyOn(second.session, "prompt").mockImplementation((request) => {
      queueMicrotask(() => {
        secondEvents.push({
          id: "evt_replacement_prompt",
          created: 3,
          type: "session.inbox.delivered",
          durable: durable("ses_1", 1),
          data: { sessionID: "ses_1", inboxID: "msg_replacement" },
        })
        secondEvents.push({
          id: "evt_replacement_settled",
          created: 4,
          type: "session.execution.succeeded",
          durable: durable("ses_1", 2),
          data: { sessionID: "ses_1" },
        })
      })
      return ok({ data: promptAdmission(request) }) as never
    })
    const queued = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_replacement", text: "replacement prompt", parts: [] },
    })
    await Bun.sleep(0)
    expect(prompt).not.toHaveBeenCalled()
    secondEvents.push({
      id: "evt_buffered_text",
      created: 2,
      type: "session.text.delta",
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_assistant",
        ordinal: 0,
        delta: " replacement",
      },
    })
    releaseHydration()
    while (
      !ui.events.some(
        (event) => event.type === "stream.view" && event.view.type === "form" && event.view.request.id === "frm_child",
      )
    )
      await Bun.sleep(0)
    await queued
    while (refreshes < 2) await Bun.sleep(0)
    releaseCatalog()

    expect(current).toEqual([second])
    expect(first.event.subscribe).toHaveBeenCalledTimes(1)
    expect(second.event.subscribe).toHaveBeenCalledTimes(1)
    expect(second.session.list).toHaveBeenCalled()
    expect(second.session.form.list).toHaveBeenCalledWith(
      { sessionID: "ses_child" },
      { signal: expect.any(AbortSignal) },
    )
    expect(ui.commits.filter((commit) => commit.messageID === "msg_assistant").map((commit) => commit.text)).toEqual([
      "partial",
      " replacement",
    ])
    const interrupt = spyOn(second.session, "interrupt").mockImplementation(() => ok({ interrupted: true }))
    await transport.interruptActiveTurn()

    expect(prompt).toHaveBeenCalled()
    expect(interrupt).toHaveBeenCalledWith({ sessionID: "ses_1", resume: true })
    expect(firstPrompt).not.toHaveBeenCalled()
    expect(firstInterrupt).not.toHaveBeenCalled()
    await transport.close()
  })

  test("sends a prompt after the event stream reconnects", async () => {
    const first = feed()
    const second = feed()
    first.push(connected("evt_connected_1"))
    second.push(connected("evt_connected_2"))
    const client = sdk({ streams: [first, second] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    first.close()
    while (!ui.events.some((event) => event.type === "stream.patch" && event.patch.status === "reconnecting"))
      await Bun.sleep(0)
    const prompt = spyOn(client.session, "prompt").mockImplementation(
      (request) => ok({ data: promptAdmission(request) }) as never,
    )
    await transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_after_reconnect", text: "hello", parts: [] },
    })
    expect(prompt).toHaveBeenCalled()
    expect(client.event.subscribe).toHaveBeenCalledTimes(2)
    await transport.close()
  })

  test("reconnects even when catalog refresh hangs", async () => {
    const first = feed()
    const second = feed()
    first.push(connected("evt_connected_1"))
    second.push(connected("evt_connected_2"))
    const client = sdk({ streams: [first, second] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
      onCatalogRefresh: (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
        }),
    })
    first.close()
    while (!ui.events.some((event) => event.type === "stream.patch" && event.patch.status === "reconnecting"))
      await Bun.sleep(0)
    const prompt = spyOn(client.session, "prompt").mockImplementation(
      (request) => ok({ data: promptAdmission(request) }) as never,
    )
    await transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_after_hanging_catalog", text: "hello", parts: [] },
    })
    expect(prompt).toHaveBeenCalled()
    await transport.close()
  })

  test("dedupes a projected step failure from live redelivery", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    spyOn(client.message, "list").mockImplementation(() =>
      ok({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "test", id: "model" },
            content: [],
            error: { type: "provider.transport", message: "provider failed" },
            time: { created: 2, completed: 3 },
          },
        ],
        cursor: {},
      }),
    )
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })
    events.push({
      id: "evt_step_failed",
      created: 2,
      type: "session.step.failed",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_assistant",
        error: { type: "provider.transport", message: "provider failed" },
      },
    })
    await Bun.sleep(0)

    expect(
      ui.commits.filter((commit) => commit.kind === "error" && commit.text.includes("provider failed")),
    ).toHaveLength(1)
    await transport.close()
  })

  test("shows why a turn failed before its first step, once, live and when the chat opens again", async () => {
    const error = { type: "provider.no-route", message: "Model unavailable: demo/gone" }
    const failed = {
      id: "evt_failed",
      created: 2,
      type: "session.execution.failed",
      durable: durable("ses_1", 1),
      data: { sessionID: "ses_1", error },
    } as const
    const idle = { id: "msg_failed", type: "idle", outcome: "failed", error, time: { created: 2 } } as const
    // What the server stores when it was a step that failed: the error on its message, and again on the turn's end.
    const step: SessionMessages[number] = {
      id: "msg_reply",
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "model" },
      content: [],
      error,
      time: { created: 1, completed: 2 },
    }
    // `messages` are newest first, as the server lists them.
    const errors = async (messages: SessionMessages, live: boolean) => {
      const events = feed()
      events.push(connected())
      const ui = footer()
      const transport = await createTransport({
        sdk: sdk({ streams: [events], messages: { ses_1: messages } }),
        sessionID: "ses_1",
        thinking: () => false,
        replay: true,
        footer: ui.api,
      })
      if (live) events.push(failed)
      await Bun.sleep(5)
      await transport.close()
      return ui.commits.filter((commit) => commit.kind === "error").map((commit) => commit.text.split("\n")[0])
    }
    const shown = ["This model can't be used"]
    expect(await errors([], true)).toEqual(shown)
    expect(await errors([idle], false)).toEqual(shown)
    expect(await errors([idle], true)).toEqual(shown)
    expect(await errors([idle, step], false)).toEqual(shown)
    // The event can arrive after Mini has read the stored messages.
    expect(await errors([idle, step], true)).toEqual(shown)
  })

  test("scopes text and reasoning ordinals by assistant message", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    spyOn(client.message, "list").mockImplementation(() =>
      ok({
        data: [
          {
            id: "msg_b",
            type: "assistant",
            agent: "build",
            model: { providerID: "test", id: "model" },
            content: [
              { type: "reasoning", text: "second thought" },
              { type: "text", text: "second answer" },
            ],
            time: { created: 4, completed: 5 },
          },
          {
            id: "msg_a",
            type: "assistant",
            agent: "build",
            model: { providerID: "test", id: "model" },
            content: [
              { type: "reasoning", text: "first thought" },
              { type: "text", text: "first answer" },
            ],
            time: { created: 2, completed: 3 },
          },
        ],
        cursor: {},
      }),
    )

    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => true,
      replay: true,
      footer: ui.api,
    })

    expect(ui.commits.map((item) => item.text)).toEqual([
      "Thinking: first thought",
      "first answer",
      "Thinking: second thought",
      "second answer",
    ])
    await transport.close()
  })

  test("renders full reasoning when only the ended event is observed", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => true,
      footer: ui.api,
    })
    events.push({
      id: "evt_reasoning",
      created: 0,
      type: "session.reasoning.ended",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_assistant",
        ordinal: 0,
        text: "considering",
      },
    })
    await Bun.sleep(0)
    await transport.close()
    expect(ui.commits.at(-1)?.text).toBe("Thinking: considering")
  })

  test("tracks repeated root call IDs independently across assistant messages", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })

    for (const [index, messageID] of ["msg_tool_one", "msg_tool_two"].entries()) {
      events.push({
        id: `evt_repeated_input_${index}`,
        created: index * 3 + 1,
        type: "session.tool.input.started",
        durable: durable("ses_1", index * 3),
        data: { sessionID: "ses_1", assistantMessageID: messageID, id: "call_repeated", name: "shell" },
      })
      events.push({
        id: `evt_repeated_called_${index}`,
        created: index * 3 + 2,
        type: "session.tool.called",
        durable: durable("ses_1", index * 3 + 1),
        data: {
          sessionID: "ses_1",
          assistantMessageID: messageID,
          id: "call_repeated",
          input: { command: `echo ${index + 1}` },
          executed: true,
        },
      })
      events.push({
        id: `evt_repeated_success_${index}`,
        created: index * 3 + 3,
        type: "session.tool.success",
        durable: durable("ses_1", index * 3 + 2, 2),
        data: {
          sessionID: "ses_1",
          assistantMessageID: messageID,
          id: "call_repeated",
          metadata: {},
          content: [{ type: "text", text: "" }],
          executed: true,
        },
      })
    }
    await Bun.sleep(0)

    await transport.close()
    expect(ui.commits.flatMap((item) => item.activity?.commands ?? []).map((item) => item.command)).toEqual([
      "echo 1",
      "echo 2",
    ])
  })

  test("prints a failed call once, with what it had already reported", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    events.push({
      id: "evt_progress_input",
      created: 1,
      type: "session.tool.input.started",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_progress",
        id: "call_progress",
        name: "shell",
      },
    })
    events.push({
      id: "evt_progress_called",
      created: 2,
      type: "session.tool.called",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_progress",
        id: "call_progress",
        input: { command: "printf partial && false" },
        executed: true,
      },
    })
    events.push({
      id: "evt_progress",
      created: 3,
      type: "session.tool.progress",
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_progress",
        id: "call_progress",
        metadata: { checkpoint: 1 },
      },
    })
    events.push({
      id: "evt_progress_failed",
      created: 4,
      type: "session.tool.failed",
      durable: durable("ses_1", 3, 2),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_progress",
        id: "call_progress",
        error: { type: "unknown", message: "boom" },
        metadata: { checkpoint: 1 },
        content: [{ type: "text", text: "partial" }],
        executed: true,
      },
    })
    await Bun.sleep(0)

    await transport.close()
    expect(ui.commits.flatMap((item) => item.activity?.commands ?? [])).toMatchObject([
      { command: "printf partial && false", status: "failed", output: "partial" },
    ])
  })

  const execution = (id: string, type: "started" | "succeeded") =>
    ({
      id,
      created: 1,
      type: `session.execution.${type}`,
      durable: durable("ses_1"),
      data: { sessionID: "ses_1" },
    }) as StreamEvent

  // Sends one tool call: its start, its input and, unless it keeps running, its end.
  const toolEvents = (
    events: ReturnType<typeof feed>,
    id: string,
    name: string,
    input: Record<string, string>,
    end: "success" | "failed" | "running" = "success",
    metadata: Record<string, string> = {},
  ) => {
    const data = { sessionID: "ses_1", assistantMessageID: "msg_tools", id, executed: true }
    events.push({
      id: `evt_${id}_start`,
      created: 1,
      type: "session.tool.input.started",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1", assistantMessageID: "msg_tools", id, name },
    })
    events.push({
      id: `evt_${id}_called`,
      created: 2,
      type: "session.tool.called",
      durable: durable("ses_1"),
      data: { ...data, input },
    })
    if (end === "success")
      events.push({
        id: `evt_${id}_end`,
        created: 3,
        type: "session.tool.success",
        durable: durable("ses_1", 0, 2),
        data: { ...data, metadata, content: [{ type: "text", text: "" }] },
      })
    if (end === "failed")
      events.push({
        id: `evt_${id}_end`,
        created: 3,
        type: "session.tool.failed",
        durable: durable("ses_1", 0, 2),
        data: { ...data, metadata: {}, error: { type: "unknown", message: "no" } },
      })
  }

  test("sums up reads in a row above whatever comes next", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    toolEvents(events, "one", "read", { path: "a.ts" })
    toolEvents(events, "two", "grep", { pattern: "x" })
    toolEvents(events, "bad", "read", { path: "b.ts" }, "failed")
    toolEvents(events, "three", "read", { path: "c.ts" })
    toolEvents(events, "run", "shell", { command: "ls" })
    await Bun.sleep(0)
    await transport.close()

    // A read that failed stands apart, without ending the row.
    const seen = ui.commits.map((item) => item.activity?.looks.map((part) => part.id) ?? item.part?.id)
    expect(seen).toEqual(["bad", ["one", "two", "three"]])
    expect(ui.commits.at(-1)?.activity?.commands).toHaveLength(1)
  })

  test("a thought that OpenCode ends only after the reply began prints once", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => true,
      footer: ui.api,
    })
    const data = { sessionID: "ses_1", assistantMessageID: "msg_1", ordinal: 0 }
    const push = (type: string, extra: object) =>
      events.push({
        id: `evt_${type}`,
        created: 1,
        type,
        durable: durable("ses_1"),
        data: { ...data, ...extra },
      } as StreamEvent)
    push("session.reasoning.delta", { delta: "why" })
    push("session.text.delta", { delta: "Because." })
    push("session.reasoning.ended", { text: "why" })
    await Bun.sleep(0)
    await transport.close()
    expect(ui.commits.map((item) => item.text)).toEqual(["Thinking: why", "Because."])
  })

  test("a thought that went by while thinking was hidden does not turn up once it is shown", async () => {
    const [first, second] = [feed(), feed()]
    first.push(connected())
    second.push(connected())
    const messages: SessionMessages = []
    const ui = footer()
    let thinking = false
    const transport = await createTransport({
      sdk: sdk({ streams: [first, second], messages: { ses_1: messages } }),
      sessionID: "ses_1",
      thinking: () => thinking,
      footer: ui.api,
    })
    const data = { sessionID: "ses_1", assistantMessageID: "msg_1", ordinal: 0 }
    first.push({
      id: "evt_thought",
      created: 1,
      type: "session.reasoning.ended",
      durable: durable("ses_1"),
      data: { ...data, text: "why" },
    })
    await Bun.sleep(0)
    thinking = true
    messages.push({
      id: "msg_1",
      type: "assistant",
      agent: "build",
      model: { providerID: "test", id: "model" },
      content: [
        { type: "reasoning", text: "why" },
        { type: "text", text: "Because." },
      ],
      time: { created: 1, completed: 2 },
    })
    // Reconnecting reads the stored messages again.
    first.close()
    while (!ui.commits.some((item) => item.text === "Because.")) await Bun.sleep(5)
    await transport.close()
    expect(ui.commits.some((item) => item.kind === "reasoning")).toBe(false)
  })

  test("a read before a separate edit of the same file stays", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    toolEvents(events, "look", "read", { path: "a.ts" })
    toolEvents(events, "change", "edit", { path: "a.ts" })
    await Bun.sleep(0)
    expect(ui.commits.map((item) => item.activity?.looks[0]?.id ?? item.part?.id)).toEqual(["look", "change"])
    await transport.close()
  })

  test("a chat opened while a command runs shows it with the time and output it has so far", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      active: () => ({ ses_1: { type: "running" } }),
      messages: {
        ses_1: [
          {
            id: "msg_work",
            type: "assistant",
            agent: "build",
            model: { providerID: "test", id: "model" },
            content: [toolPart("shell", { status: "running", input: { command: "bun test" }, metadata: {} }, "run")],
            time: { created: 1 },
          },
        ],
      },
    })
    const started = Date.now() - 60_000
    const shell = {
      id: "sh_1",
      status: "running",
      command: "bun test",
      metadata: { sessionID: "ses_1", callID: "run" },
      time: { started },
    }
    spyOn(client.shell, "list").mockImplementation(() => ok({ data: [shell] }) as never)
    spyOn(client.shell, "output").mockImplementation(
      () => ok({ data: { output: "3 pass", cursor: 6, size: 6, truncated: false } }) as never,
    )
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })
    const command = () => ui.events.findLast((event) => event.type === "stream.tools")?.activity?.commands[0]
    for (let tries = 0; !command()?.output && tries < 200; tries++) await Bun.sleep(5)
    expect(command()).toMatchObject({ status: "running", started, output: "3 pass" })
    await transport.close()
  })

  test("what printed is not shown as running while the next activity starts", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => true,
      footer: ui.api,
    })
    events.push(execution("evt_go", "started"))
    toolEvents(events, "run", "shell", { command: "ls" })
    const shown = () => ui.events.findLast((event) => event.type === "stream.tools")
    while (!shown()?.activity) await Bun.sleep(5)
    events.push({
      id: "evt_thought",
      created: 4,
      type: "session.reasoning.delta",
      data: { sessionID: "ses_1", assistantMessageID: "msg_tools", ordinal: 0, delta: "why" },
    })
    while (ui.commits.length === 0) await Bun.sleep(0)
    expect(shown()?.activity).toBeUndefined()
    await transport.close()
  })

  test("work left in the background is waited for once the turn is over, and leaves a line when it ends", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const job = (id: string, status: "running" | "completed", more: object) =>
      events.push({
        id: `evt_${id}_${status}`,
        created: 1,
        type: "experimental.job.updated",
        data: {
          info: {
            id,
            sessionID: "ses_1",
            status,
            time: { started: 1_000, ...(status === "completed" ? { completed: 61_000 } : {}) },
            ...more,
          },
        },
      } as StreamEvent)
    const waits = () => ui.events.findLast((event) => event.type === "stream.waiting")?.waits
    const until = async (done: () => boolean) => {
      for (let tries = 0; !done() && tries < 200; tries++) await Bun.sleep(5)
    }

    events.push(execution("evt_go", "started"))
    // Over before the agent was done talking, so nobody waited for it. The server is there for the user.
    job("quick", "running", { kind: "shell", command: "ls" })
    job("quick", "completed", { kind: "shell", command: "ls" })
    job("server", "running", { kind: "shell", command: "bun dev", persistent: true })
    job("script", "running", { kind: "codemode" })
    events.push({
      id: "evt_shell",
      created: 1,
      type: "shell.created",
      data: {
        info: {
          id: "sh_1",
          status: "running",
          command: "cd /repo && gh pr checks 17 --watch",
          metadata: { sessionID: "ses_1", callID: "wait" },
          time: { started: 1_000 },
        },
      },
    } as unknown as StreamEvent)
    toolEvents(events, "wait", "execute", { code: "" }, "success", { jobID: "script" })
    events.push(execution("evt_done", "succeeded"))
    await until(() => waits()?.[0]?.text === "gh pr checks 17 --watch")
    expect(waits()).toEqual([{ id: "script", text: "gh pr checks 17 --watch", started: 1_000 }])

    job("script", "completed", { kind: "codemode" })
    await until(() => waits()?.length === 0)
    expect(waits()).toEqual([])
    expect(ui.commits.flatMap((commit) => commit.activity?.waits ?? [])).toEqual([
      { id: "script", text: "gh pr checks 17 --watch", started: 1_000, ended: 61_000 },
    ])
    await transport.close()
  })

  test("a chat that opens while its agent waits says so, with the command its script runs", async () => {
    const events = feed()
    events.push(connected())
    const call = toolPart(
      "execute",
      {
        status: "completed",
        input: { code: "" },
        metadata: { jobID: "script" },
        content: [{ type: "text", text: "Script script started in the background." }],
      },
      "wait",
    )
    const client = sdk({
      streams: [events],
      messages: {
        ses_1: [
          {
            id: "msg_1",
            type: "assistant",
            agent: "build",
            content: [call],
            time: { created: 1, completed: 2 },
          } as never,
        ],
      },
    })
    spyOn(client.experimental.job, "list").mockImplementation(() =>
      ok([{ kind: "codemode", id: "script", sessionID: "ses_1", status: "running", time: { started: 1_000 } }]),
    )
    const shell = {
      id: "sh_1",
      status: "running",
      command: "gh pr checks 17 --watch",
      metadata: { sessionID: "ses_1", callID: "wait" },
      time: { started: 1_000 },
    }
    spyOn(client.shell, "list").mockImplementation(() => ok({ data: [shell] }) as never)
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })
    expect(ui.events.findLast((event) => event.type === "stream.waiting")?.waits).toEqual([
      { id: "script", text: "gh pr checks 17 --watch", started: 1_000 },
    ])
    await transport.close()
  })

  test("a command that runs when its turn is interrupted says it was stopped", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    toolEvents(events, "run", "shell", { command: "bun test" }, "running")
    events.push({
      id: "evt_stop",
      created: 4,
      type: "session.execution.interrupted",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1", reason: "user" },
    })
    await Bun.sleep(0)
    expect(ui.commits.flatMap((item) => item.activity?.commands ?? [])).toMatchObject([
      { status: "failed", detail: "stopped" },
    ])
    await transport.close()
  })

  test("commands in a row print as one entry once the model says something", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    toolEvents(events, "one", "shell", { command: "git status" })
    toolEvents(events, "two", "shell", { command: "bun test" }, "failed")
    toolEvents(events, "read", "read", { path: "a.ts" })
    await Bun.sleep(0)
    expect(ui.commits).toEqual([])
    events.push({
      id: "evt_said",
      created: 4,
      type: "session.text.delta",
      data: { sessionID: "ses_1", assistantMessageID: "msg_tools", ordinal: 0, delta: "Done." },
    })
    await Bun.sleep(0)
    expect(ui.commits.map((item) => item.text)).toEqual(["", "Done."])
    expect(ui.commits[0]!.activity).toMatchObject({
      commands: [{ status: "done" }, { status: "failed", output: "no" }],
      looks: [{ id: "read" }],
    })
    await transport.close()
  })

  test("what prints while a command runs goes above its entry, which still says how it ended", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const call = (id: string) => ({ sessionID: "ses_1", assistantMessageID: "msg_tools", id, executed: true })
    toolEvents(events, "test", "shell", { command: "bun test" }, "running")
    toolEvents(events, "shot", "read", { path: "shot.png" }, "running")
    events.push({
      id: "evt_shot_end",
      created: 3,
      type: "session.tool.success",
      durable: durable("ses_1", 0, 2),
      data: {
        ...call("shot"),
        metadata: {},
        content: [{ type: "file", uri: "data:image/png;base64,cG5n", mime: "image/png", name: "shot.png" }],
      },
    })
    // A script with a syntax error, which made no calls.
    toolEvents(events, "script", "execute", { code: "(" }, "failed")
    events.push({
      id: "evt_test_end",
      created: 4,
      type: "session.tool.failed",
      durable: durable("ses_1", 0, 2),
      data: { ...call("test"), metadata: {}, error: { type: "unknown", message: "2 fail" } },
    })
    await Bun.sleep(0)
    await transport.close()

    expect(
      ui.commits.map(
        (item) =>
          item.activity?.commands.map((command) => [command.command, command.status, command.output]) ??
          (item.image ? "image" : item.part?.id),
      ),
    ).toEqual(["image", "script", [["bun test", "failed", "2 fail"]]])
  })

  test("a thought while a command runs goes above its entry, which still says how it ended", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => true,
      footer: ui.api,
    })
    const push = (type: string, created: number, extra: object) =>
      events.push({
        id: `evt_${type}`,
        created,
        type,
        durable: durable("ses_1", created),
        data: { sessionID: "ses_1", assistantMessageID: "msg_tools", ...extra },
      } as StreamEvent)
    toolEvents(events, "test", "shell", { command: "bun test" }, "running")
    push("session.reasoning.delta", 5000, { ordinal: 0, delta: "why" })
    push("session.reasoning.ended", 9000, { ordinal: 0, text: "why" })
    push("session.tool.failed", 9500, {
      id: "test",
      executed: true,
      metadata: {},
      error: { type: "unknown", message: "2 fail" },
    })
    await Bun.sleep(0)
    await transport.close()

    expect(ui.commits).toMatchObject([
      { kind: "reasoning", text: "Thinking: why" },
      { activity: { commands: [{ command: "bun test", status: "failed", output: "2 fail" }] } },
    ])
  })

  test("reads and commands share a row until a thought comes between them", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => true,
      footer: ui.api,
    })
    toolEvents(events, "read", "read", { path: "a.ts" })
    toolEvents(events, "list", "shell", { command: "ls" })
    events.push({
      id: "evt_thought",
      created: 4,
      type: "session.reasoning.ended",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1", assistantMessageID: "msg_tools", ordinal: 0, text: "why" },
    })
    toolEvents(events, "test", "shell", { command: "bun test" })
    await Bun.sleep(0)
    await transport.close()
    expect(
      ui.commits.map(({ text, activity }) =>
        activity ? [...activity.looks.map((look) => look.id), ...activity.commands.map((run) => run.command)] : text,
      ),
    ).toEqual([["read", "ls"], "Thinking: why", ["bun test"]])
  })

  test("a script's commands and changes print as if the model made each call, with how its processes ended", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    spyOn(client.shell, "output").mockImplementation(
      () => ok({ data: { output: "1 fail\n", cursor: 7, size: 7, truncated: false } }) as never,
    )
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const call = { sessionID: "ses_1", assistantMessageID: "msg_script", id: "run", executed: true }
    const push = (type: string, data: object, created = 1) =>
      events.push({
        id: `evt_${type}_${created}`,
        created,
        type,
        durable: durable("ses_1", created),
        data,
      } as StreamEvent)
    push("session.tool.input.started", { ...call, name: "execute" })
    push("session.tool.called", { ...call, input: { code: "" } })
    push("shell.created", {
      info: {
        id: "sh_1",
        status: "running",
        command: "bun test",
        cwd: "/tmp",
        metadata: { sessionID: "ses_1", callID: "run" },
        time: { started: 1 },
      },
    })
    push("shell.exited", { id: "sh_1", exit: 3, status: "exited" }, 2)
    // OpenCode calls the command completed, whatever it ended with.
    const toolCalls = [
      { tool: "read", status: "completed", input: { path: "a.ts" } },
      { tool: "edit", status: "completed", input: { path: "a.ts" } },
      { tool: "edit", status: "completed", input: { path: "b.ts" } },
      { tool: "shell", status: "completed", input: { command: "bun test" } },
    ]
    const files = ["a.ts", "b.ts"].map((file) => ({
      file,
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: `--- ${file}\n+++ ${file}\n@@ -1 +1,2 @@\n one\n+two\n`,
    }))
    push("session.tool.success", { ...call, content: [], metadata: { toolCalls, files } }, 3)
    while (!ui.commits.some((item) => item.edited)) await Bun.sleep(0)
    await transport.close()

    // The read of a file it changed says nothing new.
    expect(
      ui.commits.map(
        (item) =>
          item.edited ??
          item.activity?.commands.map((command) => [command.command, command.status, command.output]) ??
          item.part?.id,
      ),
    ).toEqual(["run:file:0", "run:file:1", { files: 2, added: 2, removed: 0 }, [["bun test", "failed", "1 fail\n"]]])
  })

  test("shows running calls until the session stops, without printing them", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const steps = () =>
      ui.events.flatMap((event) => (event.type === "stream.tools" ? [event.activity?.commands ?? []] : []))
    events.push({
      id: "evt_run",
      created: 1,
      type: "session.execution.started",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1" },
    })
    toolEvents(events, "run", "shell", { command: "bun test" }, "running")
    while (steps().length === 0) await Bun.sleep(5)
    expect(steps().at(-1)).toMatchObject([{ command: "bun test", status: "running" }])
    expect(ui.commits).toEqual([])

    events.push({
      id: "evt_stop",
      created: 4,
      type: "session.execution.interrupted",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1", reason: "user" },
    })
    while (steps().at(-1)!.length > 0) await Bun.sleep(5)

    // The next run does not bring back a call that never got its end.
    events.push({
      id: "evt_run_again",
      created: 5,
      type: "session.execution.started",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1" },
    })
    toolEvents(events, "again", "shell", { command: "ls" }, "running")
    while (steps().at(-1)!.length === 0) await Bun.sleep(5)
    expect(steps().at(-1)).toMatchObject([{ command: "ls" }])
    await transport.close()
    // Nor does another chat, which starts with this footer once this one is closed.
    expect(steps().at(-1)).toEqual([])
  })

  test("falls back to the default model when selecting a variant on a fresh session", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      location: { directory: "/project" },
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    spyOn(client.session, "get").mockImplementation(() => ok({ model: undefined }) as never)
    const defaultModel = spyOn(client.model, "default").mockImplementation(
      () =>
        ok({
          location: { directory: "/tmp", project: { id: "proj_1", directory: "/tmp" } },
          data: { id: "gpt-5", providerID: "openai" },
        }) as never,
    )
    const switched = spyOn(client.session, "switchModel").mockImplementation(() => ok(undefined))
    let admitted = false
    // The generated method has conditional return types for throwOnError; this mock represents the successful branch.
    // @ts-expect-error successful SDK response is valid for both modes at runtime
    spyOn(client.session, "prompt").mockImplementation((request) => {
      admitted = true
      return ok({ data: promptAdmission(request) })
    })

    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: "high",
      prompt: { messageID: "msg_prompt", text: "hello", parts: [] },
    })
    while (!admitted) await Bun.sleep(0)
    events.push({
      id: "evt_prompted",
      created: 0,
      type: "session.inbox.delivered",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        inboxID: "msg_prompt",
      },
    })
    events.push({
      id: "evt_settled",
      created: 0,
      type: "session.execution.succeeded",
      durable: durable("ses_1"),
      data: { sessionID: "ses_1" },
    })
    await turn

    expect(switched).toHaveBeenCalledWith(
      { sessionID: "ses_1", model: { providerID: "openai", id: "gpt-5", variant: "high" } },
      { signal: undefined },
    )
    expect(defaultModel).toHaveBeenCalledWith({ location: { directory: "/project" } }, { signal: undefined })
    await transport.close()
  })

  test("interrupts the current Session when an active turn is aborted", async () => {
    const events = feed()
    events.push(connected())
    const idle = defer()
    const client = sdk({ streams: [events], wait: () => idle.promise })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let admitted = false
    // The generated method has conditional return types for throwOnError; this mock represents the successful branch.
    // @ts-expect-error successful SDK response is valid for both modes at runtime
    spyOn(client.session, "prompt").mockImplementation((request) => {
      admitted = true
      return ok({ data: promptAdmission(request) })
    })
    const interrupted = spyOn(client.session, "interrupt").mockImplementation(() => ok({ interrupted: true }))
    const controller = new AbortController()
    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { messageID: "msg_prompt", text: "hello", parts: [] },
      signal: controller.signal,
    })
    while (!admitted) await Bun.sleep(0)
    events.push({
      id: "evt_prompted",
      created: 0,
      type: "session.inbox.delivered",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        inboxID: "msg_prompt",
      },
    })
    await Bun.sleep(0)
    controller.abort()
    idle.resolve()
    await turn

    expect(interrupted).toHaveBeenCalledWith({ sessionID: "ses_1", resume: true })
    await transport.close()
  })

  test("shows a scheduled retry until the next attempt starts", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const steps = () => ui.events.flatMap((event) => (event.type === "stream.tools" ? [event.steps] : []))
    events.push(execution("evt_run", "started"))
    events.push({
      id: "evt_retry",
      created: 2,
      type: "session.retry.scheduled",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_reply",
        attempt: 2,
        at: 5000,
        error: { type: "provider.rate-limit", message: "Slow down" },
      },
    })
    while (steps().length === 0) await Bun.sleep(0)
    expect(steps().at(-1)).toEqual([{ text: "Slow down", retry: { at: 5000, attempt: 2 } }])

    events.push({
      id: "evt_step",
      created: 3,
      type: "session.step.started",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_reply",
        agent: "build",
        model: { providerID: "test", id: "model" },
        started: 3,
      },
    })
    while (steps().at(-1)!.length > 0) await Bun.sleep(0)
    await transport.close()
  })

  test("a slash command's turn lasts until its reply is done", async () => {
    const events = feed()
    events.push(connected())
    const idle = defer()
    const client = sdk({ streams: [events], wait: () => idle.promise })
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: footer().api,
    })
    const command = spyOn(client.session, "command").mockImplementation(() => ok(undefined))
    let done = false
    const turn = transport
      .runPromptTurn({
        agent: undefined,
        model: undefined,
        variant: undefined,
        prompt: { messageID: "msg_cmd", text: "/deploy", parts: [], command: { name: "deploy", arguments: "" } },
      })
      .then(() => (done = true))
    while (
      !command.mock.calls.length ||
      !(client.experimental.session.wait as ReturnType<typeof mock>).mock.calls.length
    )
      await Bun.sleep(0)
    await Bun.sleep(0)
    expect(done).toBe(false)
    idle.resolve()
    await turn
    await transport.close()
  })

  test("stopping a shell command ends it on the server and keeps what it wrote", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const info = {
      id: "sh_1",
      command: "watch",
      cwd: "/tmp",
      shell: "/bin/sh",
      file: "/tmp/out",
      metadata: {},
      time: { started: 0 },
    }
    spyOn(client.session, "shell").mockImplementation((input, options) => {
      events.push({
        id: input.id!.replace(/^msg_/, "evt_"),
        created: 0,
        type: "session.shell.started",
        durable: durable("ses_1"),
        data: { sessionID: "ses_1", shell: { ...info, status: "running" } },
      })
      return new Promise((_, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      }) as never
    })
    spyOn(client.shell, "output").mockImplementation(
      () => ok({ data: { output: "so far", cursor: 6, size: 6, truncated: false } }) as never,
    )
    const remove = spyOn(client.shell, "remove").mockImplementation(() => {
      events.push({
        id: "evt_ended",
        created: 1,
        type: "session.shell.ended",
        durable: durable("ses_1"),
        data: {
          sessionID: "ses_1",
          shell: { ...info, status: "killed" },
          output: { output: "no longer available", cursor: 0, size: 0, truncated: false },
        },
      })
      return ok(undefined)
    })
    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { text: "watch", parts: [], mode: "shell" },
    })
    while (ui.commits.length === 0) await Bun.sleep(0)
    await transport.interruptActiveTurn()
    await turn
    while (ui.commits.length < 3) await Bun.sleep(0)
    expect(remove.mock.calls[0]![0].id).toBe("sh_1")
    expect(ui.commits.map((commit) => commit.text)).toEqual(["running shell", "so far", "Shell killed"])
    await transport.close()
  })

  test("stopping a shell command frees the prompt when the server cannot end it", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    spyOn(client.session, "shell").mockImplementation((input, options) => {
      events.push({
        id: input.id!.replace(/^msg_/, "evt_"),
        created: 0,
        type: "session.shell.started",
        durable: durable("ses_1"),
        data: {
          sessionID: "ses_1",
          shell: {
            id: "sh_1",
            command: "watch",
            cwd: "/tmp",
            shell: "/bin/sh",
            file: "/tmp/out",
            metadata: {},
            time: { started: 0 },
            status: "running",
          },
        },
      })
      return new Promise((_, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      }) as never
    })
    spyOn(client.shell, "output").mockImplementation(() => Promise.reject(new Error("gone")) as never)
    spyOn(client.shell, "remove").mockImplementation(() => Promise.reject(new Error("gone")) as never)
    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { text: "watch", parts: [], mode: "shell" },
    })
    while (ui.commits.length === 0) await Bun.sleep(0)
    await transport.interruptActiveTurn().catch(() => {})
    await turn
    await transport.close()
  })

  test("showing tools in the middle of a step prints the text held back before later text", async () => {
    const events = feed()
    events.push(connected())
    let tools = false
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({ streams: [events] }),
      sessionID: "ses_1",
      thinking: () => false,
      tools: () => tools,
      footer: ui.api,
    })
    const delta = (id: string, text: string): StreamEvent => ({
      id,
      created: 1,
      type: "session.text.delta",
      data: { sessionID: "ses_1", assistantMessageID: "msg_reply", ordinal: 0, delta: text },
    })
    events.push(delta("evt_1", "one "))
    await Bun.sleep(0)
    tools = true
    events.push(delta("evt_2", "two"))
    events.push(execution("evt_done", "succeeded"))
    toolEvents(events, "run", "shell", { command: "ls" })
    await Bun.sleep(0)
    await transport.close()
    expect(ui.commits.map((commit) => commit.text || commit.activity?.commands[0]?.command)).toEqual(["one two", "ls"])
  })

  test("runs a shell turn through v2.session.shell and renders live output", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let request: Parameters<OpenCodeClient["session"]["shell"]>[0] | undefined
    spyOn(client.session, "shell").mockImplementation((input) => {
      request = input
      queueMicrotask(() => {
        events.push({
          id: input.id?.replace(/^msg_/, "evt_") ?? "evt_missing",
          created: 0,
          type: "session.shell.started",
          durable: durable("ses_1"),
          data: {
            sessionID: "ses_1",
            shell: {
              id: "sh_shell",
              status: "running",
              command: "ls",
              cwd: "/tmp",
              shell: "/bin/sh",
              file: "/tmp/opencode-shell",
              metadata: {},
              time: { started: 0 },
            },
          },
        })
        events.push({
          id: "evt_shell_end",
          created: 0,
          type: "session.shell.ended",
          durable: durable("ses_1", 1),
          data: {
            sessionID: "ses_1",
            shell: {
              id: "sh_shell",
              status: "exited",
              command: "ls",
              cwd: "/tmp",
              shell: "/bin/sh",
              file: "/tmp/opencode-shell",
              exit: 0,
              metadata: {},
              time: { started: 0, completed: 1 },
            },
            output: { output: "file.txt", cursor: 8, size: 8, truncated: false },
          },
        })
      })
      return ok(undefined) as never
    })

    await transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { text: "ls", parts: [], mode: "shell" },
    })

    expect(request).toMatchObject({ sessionID: "ses_1", command: "ls", id: expect.stringMatching(/^msg_/) })
    expect(ui.commits.filter((item) => item.shell)).toMatchObject([
      { phase: "start", partID: "shell:sh_shell", tool: "shell", toolState: "running", shell: { command: "ls" } },
      {
        phase: "progress",
        partID: "shell:sh_shell",
        text: "file.txt",
        toolState: "completed",
        shell: { command: "ls" },
      },
    ])
    expect(ui.events).toContainEqual({ type: "stream.patch", patch: { phase: "running", status: "running shell" } })
    await transport.close()
  })

  test("aborts an active shell turn without interrupting the session", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let started = false
    let aborted = false
    spyOn(client.session, "shell").mockImplementation(
      (_input, options) =>
        new Promise((_, reject) => {
          started = true
          options?.signal?.addEventListener("abort", () => {
            aborted = true
            reject(new Error("aborted"))
          })
        }) as never,
    )
    const interrupted = spyOn(client.session, "interrupt").mockImplementation(() => ok({ interrupted: true }))

    const turn = transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: { text: "sleep 100", parts: [], mode: "shell" },
    })
    while (!started) await Bun.sleep(0)
    await transport.interruptActiveTurn()
    await turn

    expect(aborted).toBe(true)
    expect(interrupted).not.toHaveBeenCalled()
    await transport.close()
  })

  test("does not resolve an owned shell output wait from an unrelated shell", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let request: Parameters<OpenCodeClient["session"]["shell"]>[0] | undefined
    let complete!: () => void
    spyOn(client.session, "shell").mockImplementation((input) => {
      request = input
      return new Promise<void>((resolve) => {
        complete = resolve
      }) as never
    })

    let done = false
    const turn = transport
      .runPromptTurn({
        agent: undefined,
        model: undefined,
        variant: undefined,
        prompt: { text: "pwd", parts: [], mode: "shell" },
      })
      .then(() => {
        done = true
      })
    while (!request) await Bun.sleep(0)
    events.push({
      id: "evt_unrelated_shell",
      created: 0,
      type: "session.shell.started",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        shell: {
          id: "sh_unrelated",
          status: "running",
          command: "other",
          cwd: "/tmp",
          shell: "/bin/sh",
          file: "/tmp/unrelated",
          metadata: {},
          time: { started: 0 },
        },
      },
    })
    events.push({
      id: "evt_unrelated_end",
      created: 0,
      type: "session.shell.ended",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        shell: {
          id: "sh_unrelated",
          status: "exited",
          command: "other",
          cwd: "/tmp",
          shell: "/bin/sh",
          file: "/tmp/unrelated",
          exit: 0,
          metadata: {},
          time: { started: 0, completed: 1 },
        },
        output: { output: "wrong", cursor: 5, size: 5, truncated: false },
      },
    })
    await Bun.sleep(0)
    complete()
    await Bun.sleep(0)
    expect(done).toBe(false)

    events.push({
      id: request.id?.replace(/^msg_/, "evt_") ?? "evt_missing",
      created: 0,
      type: "session.shell.started",
      durable: durable("ses_1", 2),
      data: {
        sessionID: "ses_1",
        shell: {
          id: "sh_owned",
          status: "running",
          command: "pwd",
          cwd: "/tmp",
          shell: "/bin/sh",
          file: "/tmp/owned",
          metadata: {},
          time: { started: 0 },
        },
      },
    })
    events.push({
      id: "evt_owned_end",
      created: 0,
      type: "session.shell.ended",
      durable: durable("ses_1", 3),
      data: {
        sessionID: "ses_1",
        shell: {
          id: "sh_owned",
          status: "exited",
          command: "pwd",
          cwd: "/tmp",
          shell: "/bin/sh",
          file: "/tmp/owned",
          exit: 0,
          metadata: {},
          time: { started: 0, completed: 1 },
        },
        output: { output: "/tmp", cursor: 4, size: 4, truncated: false },
      },
    })
    await turn

    expect(request.id).toMatch(/^msg_/)
    expect(ui.commits.some((item) => item.partID === "shell:sh_owned" && item.text === "/tmp")).toBe(true)
    await transport.close()
  })

  test("hydrates projected shell transcripts once and dedupes live redelivery", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      messages: {
        ses_1: [
          {
            id: "msg_shell",
            type: "shell" as const,
            shellID: "sh_1",
            status: "exited",
            command: "ls",
            exit: 0,
            output: { output: "file.txt", cursor: 8, size: 8, truncated: false },
            time: { created: 1, completed: 2 },
          },
        ],
      },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })
    events.push({
      id: "evt_shell_end",
      created: 0,
      type: "session.shell.ended",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        shell: {
          id: "sh_1",
          status: "exited",
          command: "ls",
          cwd: "/tmp",
          shell: "/bin/sh",
          file: "/tmp/opencode-shell",
          exit: 0,
          metadata: {},
          time: { started: 0, completed: 1 },
        },
        output: { output: "file.txt", cursor: 8, size: 8, truncated: false },
      },
    })
    await Bun.sleep(0)
    await Bun.sleep(0)

    expect(ui.commits.filter((item) => item.shell)).toMatchObject([
      { phase: "start", partID: "shell:sh_1", shell: { command: "ls" } },
      { phase: "progress", partID: "shell:sh_1", text: "file.txt", toolState: "completed" },
    ])
    await transport.close()
  })

  test("renders failed projected shells as errors and marks truncated live output", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      messages: {
        ses_1: [
          {
            id: "msg_failed_shell",
            type: "shell" as const,
            shellID: "sh_failed",
            status: "exited",
            command: "false",
            exit: 7,
            output: { output: "failure output", cursor: 14, size: 14, truncated: false },
            time: { created: 1, completed: 2 },
          },
        ],
      },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })
    events.push({
      id: "evt_truncated_start",
      created: 0,
      type: "session.shell.started",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        shell: {
          id: "sh_truncated",
          status: "running",
          command: "long",
          cwd: "/tmp",
          shell: "/bin/sh",
          file: "/tmp/truncated",
          metadata: {},
          time: { started: 0 },
        },
      },
    })
    events.push({
      id: "evt_truncated_end",
      created: 0,
      type: "session.shell.ended",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        shell: {
          id: "sh_truncated",
          status: "exited",
          command: "long",
          cwd: "/tmp",
          shell: "/bin/sh",
          file: "/tmp/truncated",
          exit: 0,
          metadata: {},
          time: { started: 0, completed: 1 },
        },
        output: { output: "partial", cursor: 7, size: 20, truncated: false },
      },
    })
    await Bun.sleep(0)

    expect(ui.commits).toContainEqual(
      expect.objectContaining({ toolState: "error", toolError: "Shell exited with code 7" }),
    )
    expect(ui.commits).toContainEqual(expect.objectContaining({ text: "partial\n[output truncated]" }))
    await transport.close()
  })

  test("routes command prompts through v2.session.command", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let request: Parameters<OpenCodeClient["session"]["command"]>[0] | undefined
    spyOn(client.session, "command").mockImplementation((input) => {
      request = input
      queueMicrotask(() => {
        events.push({
          id: "evt_prompted",
          created: 0,
          type: "session.inbox.delivered",
          durable: durable("ses_1"),
          data: {
            sessionID: "ses_1",
            inboxID: "msg_cmd",
          },
        })
        events.push({
          id: "evt_settled",
          created: 0,
          type: "session.execution.succeeded",
          durable: durable("ses_1"),
          data: { sessionID: "ses_1" },
        })
      })
      return ok(undefined)
    })

    await transport.runPromptTurn({
      agent: "build",
      model: { providerID: "test", modelID: "model" },
      variant: undefined,
      prompt: {
        messageID: "msg_cmd",
        text: "/deploy prod /api-design",
        parts: [
          {
            type: "file",
            url: "file:///tmp/mentioned.txt",
            filename: "mentioned.txt",
            source: { type: "file", text: { start: 8, end: 12, value: "prod" } },
          },
          {
            type: "skill",
            id: "api-design",
            source: { start: 13, end: 24, value: "/api-design" },
          },
        ],
        command: { name: "deploy", arguments: "prod" },
      },
    })

    expect(request).toMatchObject({
      sessionID: "ses_1",
      name: "deploy",
      text: "prod",
      files: [
        {
          uri: "file:///tmp/mentioned.txt",
          name: "mentioned.txt",
          mention: { start: 8, end: 12, text: "prod" },
        },
      ],
      skills: [{ id: "api-design", mention: { start: 13, end: 24, text: "/api-design" } }],
      delivery: "steer",
    })
    expect(client.session.switchAgent).not.toHaveBeenCalled()
    expect(client.session.switchModel).not.toHaveBeenCalled()
    await transport.close()
  })

  test("sends inline skill attachments with a normal prompt", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    let request: Parameters<OpenCodeClient["session"]["prompt"]>[0] | undefined
    spyOn(client.session, "prompt").mockImplementation((input) => {
      request = input
      queueMicrotask(() => {
        events.push({
          id: "evt_prompted",
          created: 0,
          type: "session.inbox.delivered",
          durable: durable("ses_1"),
          data: { sessionID: "ses_1", inboxID: "msg_skill_attachment" },
        })
        events.push({
          id: "evt_settled",
          created: 0,
          type: "session.execution.succeeded",
          durable: durable("ses_1"),
          data: { sessionID: "ses_1" },
        })
      })
      return ok({
        id: input.id ?? "msg_skill_attachment",
        sessionID: "ses_1",
        type: "user" as const,
        payload: { text: input.text },
        delivery: "steer" as const,
        time: { created: 2 },
      })
    })

    await transport.runPromptTurn({
      agent: undefined,
      model: undefined,
      variant: undefined,
      prompt: {
        messageID: "msg_skill_attachment",
        text: "Review this /api-design",
        parts: [
          {
            type: "skill",
            id: "api-design",
            source: { start: 12, end: 23, value: "/api-design" },
          },
        ],
      },
    })

    expect(request).toMatchObject({
      sessionID: "ses_1",
      id: "msg_skill_attachment",
      text: "Review this /api-design",
      skills: [{ id: "api-design", mention: { start: 12, end: 23, text: "/api-design" } }],
      delivery: "steer",
    })
    await transport.close()
  })

  test("refreshes catalogs on connection, location-scoped invalidations, and global credential switches", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const ui = footer()
    let refreshes = 0
    const transport = await createTransport({
      sdk: client,
      location: {
        directory: "/project",
      },
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
      onCatalogRefresh: () => refreshes++,
    })
    expect(refreshes).toBe(1)

    for (const type of [
      "provider.updated",
      "model.updated",
      "integration.updated",
      "agent.updated",
      "command.updated",
      "skill.updated",
      "reference.updated",
    ] as const)
      events.push({
        id: `evt_${type}`,
        created: 0,
        type,
        location: { directory: "/project" },
        data: {},
      })
    events.push({
      id: "evt_credential.updated",
      created: 0,
      type: "credential.updated",
      data: { integrationID: "openai", credentialID: "credential" },
    })
    for (const credentialID of ["credential", null])
      events.push({
        id: `evt_credential.switched.${credentialID}`,
        created: 0,
        type: "credential.switched",
        data: { credentialID, integrationID: "integration" },
      })
    for (const type of ["provider.updated", "model.updated"] as const)
      events.push({
        id: `evt_foreign_${type}`,
        created: 0,
        type,
        location: { directory: "/other" },
        data: {},
      })
    while (refreshes < 10) await Bun.sleep(0)
    await Bun.sleep(0)

    expect(refreshes).toBe(10)
    await transport.close()
  })

  test("hydrates skill activation messages once and dedupes live redelivery", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      messages: {
        ses_1: [
          {
            id: "msg_skill",
            type: "skill" as const,
            skill: "tigerstyle",
            name: "tigerstyle",
            text: "skill instructions",
            time: { created: 2 },
          },
        ],
      },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      footer: ui.api,
    })
    events.push({
      id: "evt_skill",
      created: 0,
      type: "session.skill.activated",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        id: "tigerstyle",
        name: "tigerstyle",
        text: "skill instructions",
      },
    })
    await Bun.sleep(0)
    await Bun.sleep(0)

    expect(ui.commits.filter((item) => item.text === 'Skill "tigerstyle"')).toHaveLength(1)
    await transport.close()
  })

  test("discovers a subagent from its terminal failure snapshot", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events], messages: { ses_child_failed: [] } })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    events.push({
      id: "evt_failed_subagent_input",
      created: 1,
      type: "session.tool.input.started",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_failed_subagent",
        id: "call_failed_subagent",
        name: "subagent",
      },
    })
    events.push({
      id: "evt_failed_subagent_called",
      created: 2,
      type: "session.tool.called",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_failed_subagent",
        id: "call_failed_subagent",
        input: { agent: "explore", description: "Inspect failure", prompt: "inspect" },
        executed: true,
      },
    })
    events.push({
      id: "evt_failed_subagent",
      created: 3,
      type: "session.tool.failed",
      durable: durable("ses_1", 2, 2),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_failed_subagent",
        id: "call_failed_subagent",
        error: { type: "unknown", message: "subagent failed" },
        metadata: { sessionID: "ses_child_failed", status: "running" },
        executed: true,
      },
    })

    while (!states().some((state) => state.tabs.some((tab) => tab.sessionID === "ses_child_failed"))) await Bun.sleep(0)
    expect(states().at(-1)?.tabs).toMatchObject([
      {
        sessionID: "ses_child_failed",
        label: "Explore",
        description: "Inspect failure",
      },
    ])
    await transport.close()
  })

  test("discovers current subagents from progress and reduces descendant tool state", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events], messages: { ses_child_progress: [] } })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    events.push({
      id: "evt_subagent_input",
      created: 1,
      type: "session.tool.input.started",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_subagent",
        id: "call_subagent",
        name: "subagent",
      },
    })
    events.push({
      id: "evt_subagent_called",
      created: 2,
      type: "session.tool.called",
      durable: durable("ses_1", 1),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_subagent",
        id: "call_subagent",
        input: { agent: "explore", description: "Inspect progress", prompt: "inspect" },
        executed: true,
      },
    })
    events.push({
      id: "evt_subagent_progress",
      created: 3,
      type: "session.tool.progress",
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_subagent",
        id: "call_subagent",
        metadata: { sessionID: "ses_child_progress", status: "running" },
      },
    })
    while (!states().some((state) => state.tabs.some((tab) => tab.sessionID === "ses_child_progress")))
      await Bun.sleep(0)
    expect(states().at(-1)?.tabs).toMatchObject([
      {
        sessionID: "ses_child_progress",
        label: "Explore",
        description: "Inspect progress",
        status: "running",
      },
    ])

    transport.selectSubagent("ses_child_progress")
    while (!states().at(-1)?.details.ses_child_progress) await Bun.sleep(0)
    events.push({
      id: "evt_child_tool_input",
      created: 4,
      type: "session.tool.input.started",
      durable: durable("ses_child_progress"),
      data: {
        sessionID: "ses_child_progress",
        assistantMessageID: "msg_child_tool",
        id: "call_child_shell",
        name: "shell",
      },
    })
    events.push({
      id: "evt_child_tool_called",
      created: 5,
      type: "session.tool.called",
      durable: durable("ses_child_progress", 1),
      data: {
        sessionID: "ses_child_progress",
        assistantMessageID: "msg_child_tool",
        id: "call_child_shell",
        input: { command: "printf child && false" },
        executed: true,
      },
    })
    events.push({
      id: "evt_child_tool_progress",
      created: 6,
      type: "session.tool.progress",
      data: {
        sessionID: "ses_child_progress",
        assistantMessageID: "msg_child_tool",
        id: "call_child_shell",
        metadata: { checkpoint: "child" },
      },
    })
    events.push({
      id: "evt_child_permission",
      created: 7,
      type: "permission.asked",
      data: {
        id: "per_child",
        sessionID: "ses_child_progress",
        action: "shell",
        resources: ["printf child && false"],
        source: { type: "tool", messageID: "msg_child_tool", id: "call_child_shell" },
      },
    })
    events.push({
      id: "evt_child_tool_failed",
      created: 8,
      type: "session.tool.failed",
      durable: durable("ses_child_progress", 3, 2),
      data: {
        sessionID: "ses_child_progress",
        assistantMessageID: "msg_child_tool",
        id: "call_child_shell",
        error: { type: "unknown", message: "child boom" },
        metadata: { checkpoint: "child" },
        content: [
          { type: "text", text: "child partial" },
          { type: "file", mime: "image/png", uri: "data:image/png;base64,cG5n" },
        ],
        executed: true,
      },
    })
    while (
      !states()
        .at(-1)
        ?.details.ses_child_progress?.commits.some(
          (item) => item.part?.id === "call_child_shell" && item.toolState === "error",
        )
    )
      await Bun.sleep(0)

    const commits = states().at(-1)?.details.ses_child_progress?.commits ?? []
    expect(
      commits
        .filter((item) => item.part?.id === "call_child_shell")
        .map((item) => [item.phase, item.text, item.toolState]),
    ).toEqual([["final", "child boom", "error"]])
    expect(
      commits.find((item) => item.part?.id === "call_child_shell" && item.toolState === "error")?.part?.state,
    ).toMatchObject({
      status: "error",
      metadata: { checkpoint: "child" },
      content: [
        { type: "text", text: "child partial" },
        { type: "file", mime: "image/png", uri: "data:image/png;base64,cG5n" },
      ],
    })
    expect(commits.filter((commit) => commit.image)).toEqual([
      expect.objectContaining({
        kind: "tool",
        messageID: "msg_child_tool",
        image: "data:image/png;base64,cG5n",
        phase: "final",
      }),
    ])
    expect(
      ui.events.find(
        (event) =>
          event.type === "stream.view" && event.view.type === "permission" && event.view.request.id === "per_child",
      ),
    ).toMatchObject({
      view: {
        request: {
          sessionID: "ses_child_progress",
          tool: { id: "call_child_shell", state: { input: { command: "printf child && false" } } },
        },
      },
    })
    await transport.close()
  })

  test("discovers a live child session and tracks its tab and selected detail", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      messages: {
        ses_child: [
          {
            id: "msg_task",
            type: "user" as const,
            text: "task prompt",
            files: [],
            agents: [],
            time: { created: 1 },
          },
          {
            id: "msg_child_a",
            type: "assistant" as const,
            agent: "explore",
            model: { providerID: "test", id: "model" },
            content: [{ type: "text" as const, text: "child answer" }],
            time: { created: 2 },
          },
        ],
      },
    })
    spyOn(client.session, "get").mockImplementation(
      () =>
        ok({
          id: "ses_child",
          parentID: "ses_1",
          projectID: "proj_1",
          agent: "explore",
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1, updated: 1 },
          title: "Find files",
          location: { directory: "/tmp" },
        }) as never,
    )
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    transport.selectSubagent("ses_child")

    events.push({
      id: "evt_child_step",
      created: 0,
      type: "session.step.started",
      durable: durable("ses_child"),
      data: {
        started: 0,
        sessionID: "ses_child",
        assistantMessageID: "msg_child_a",
        agent: "explore",
        model: { providerID: "test", id: "model" },
      },
    })
    while (!states().some((state) => state.details.ses_child?.commits.some((item) => item.text === "task prompt")))
      await Bun.sleep(0)
    expect(states().at(-1)?.tabs).toMatchObject([
      { sessionID: "ses_child", label: "Explore", title: "Find files", status: "running" },
    ])

    expect(
      states()
        .at(-1)
        ?.details.ses_child?.commits.filter((item) => item.text === "child answer"),
    ).toHaveLength(1)

    events.push({
      id: "evt_child_text_replayed",
      created: 0,
      type: "session.text.delta",
      data: {
        sessionID: "ses_child",
        assistantMessageID: "msg_child_a",
        ordinal: 0,
        delta: "answer",
      },
    })
    await Bun.sleep(0)
    expect(
      states()
        .at(-1)
        ?.details.ses_child?.commits.filter((item) => item.text === "child answer"),
    ).toHaveLength(1)

    events.push({
      id: "evt_child_text_suffix",
      created: 0,
      type: "session.text.delta",
      data: {
        sessionID: "ses_child",
        assistantMessageID: "msg_child_a",
        ordinal: 0,
        delta: " suffix",
      },
    })
    while (
      !states().some((state) => state.details.ses_child?.commits.some((item) => item.text === "child answer suffix"))
    )
      await Bun.sleep(0)

    events.push({
      id: "evt_child_settled",
      created: 0,
      type: "session.execution.succeeded",
      durable: durable("ses_child"),
      data: { sessionID: "ses_child" },
    })
    while (!states().some((state) => state.tabs.some((tab) => tab.status === "completed"))) await Bun.sleep(0)
    await transport.close()
  })

  test("reveals an admitted child prompt only when it is promoted after hydration", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      messages: { ses_child: [] },
      sessions: [{ id: "ses_child", parentID: "ses_1", time: { updated: 1 } }],
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    transport.selectSubagent("ses_child")
    while (!states().some((state) => state.details.ses_child)) await Bun.sleep(0)

    events.push({
      id: "evt_child_admitted",
      created: 1,
      type: "session.inbox.enqueued",
      durable: durable("ses_child"),
      data: {
        sessionID: "ses_child",
        inboxID: "msg_child_prompt",
        item: { type: "user", payload: { text: "actual child prompt", files: [image] }, delivery: "steer" },
      },
    })
    await Bun.sleep(0)
    expect(
      states()
        .at(-1)
        ?.details.ses_child?.commits.some((item) => item.messageID === "msg_child_prompt"),
    ).toBe(false)

    events.push({
      id: "evt_child_promoted",
      created: 2,
      type: "session.inbox.delivered",
      durable: durable("ses_child", 1),
      data: { sessionID: "ses_child", inboxID: "msg_child_prompt" },
    })
    while (
      !states()
        .at(-1)
        ?.details.ses_child?.commits.some(
          (item) => item.messageID === "msg_child_prompt" && item.text === "actual child prompt",
        )
    )
      await Bun.sleep(0)

    expect(
      states()
        .at(-1)
        ?.details.ses_child?.commits.filter((commit) => commit.image),
    ).toEqual([
      expect.objectContaining({ kind: "user", messageID: "msg_child_prompt", image: "data:image/png;base64,cG5n" }),
    ])
    await transport.close()
  })

  test("hydrates child images and keeps pending attachments hidden until delivery", async () => {
    const events = feed()
    events.push(connected())
    const ui = footer()
    const transport = await createTransport({
      sdk: sdk({
        streams: [events],
        sessions: [{ id: "ses_child", parentID: "ses_1", time: { updated: 1 } }],
        messages: {
          ses_child: [
            { id: "msg_old_image", type: "user", text: "", files: [image, image], time: { created: 1 } },
            {
              id: "msg_child_tool",
              type: "assistant",
              agent: "build",
              model: { providerID: "test", id: "model" },
              content: [
                toolPart("read", {
                  status: "completed",
                  input: {},
                  content: [{ type: "file", mime: "image/png", uri: "data:image/png;base64,cG5n" }],
                }),
              ],
              time: { created: 2 },
            },
          ],
        },
        pending: {
          ses_child: [
            {
              id: "msg_pending_image",
              sessionID: "ses_child",
              type: "user",
              payload: { text: "", files: [image] },
              delivery: "queue",
              time: { created: 3 },
            },
          ],
        },
      }),
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const images = () =>
      ui.events
        .flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
        .at(-1)
        ?.details.ses_child?.commits.filter((commit) => commit.image) ?? []
    transport.selectSubagent("ses_child")
    while (images().length < 2) await Bun.sleep(0)
    expect(
      images()
        .map((commit) => commit.kind)
        .sort(),
    ).toEqual(["tool", "user"])
    expect(images().some((commit) => commit.messageID === "msg_pending_image")).toBe(false)
    const delivered: StreamEvent = {
      id: "evt_child_image_delivered",
      created: 3,
      type: "session.inbox.delivered",
      durable: durable("ses_child", 3),
      data: { sessionID: "ses_child", inboxID: "msg_pending_image" },
    }
    events.push(delivered)
    events.push(delivered)
    while (images().length < 3) await Bun.sleep(0)
    expect(images().filter((commit) => commit.messageID === "msg_pending_image")).toHaveLength(1)
    await transport.close()
  })

  test("preserves a pre-hydration admission promoted during stale hydration", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      sessions: [{ id: "ses_child", parentID: "ses_1", time: { updated: 1 } }],
    })
    let childHydrating = false
    let releaseHydration!: () => void
    const hydration = new Promise<void>((resolve) => {
      releaseHydration = resolve
    })
    spyOn(client.message, "list").mockImplementation(async (request) => {
      if (request.sessionID === "ses_child") {
        childHydrating = true
        await hydration
      }
      return ok({ data: [], cursor: {} })
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    events.push({
      id: "evt_child_admitted_race",
      created: 1,
      type: "session.inbox.enqueued",
      durable: durable("ses_child"),
      data: {
        sessionID: "ses_child",
        inboxID: "msg_child_race",
        item: {
          type: "user",
          payload: { text: "prompt admitted before hydration", files: [image] },
          delivery: "steer",
        },
      },
    })
    await Bun.sleep(0)
    transport.selectSubagent("ses_child")
    while (!childHydrating) await Bun.sleep(0)
    events.push({
      id: "evt_child_promoted_race",
      created: 2,
      type: "session.inbox.delivered",
      durable: durable("ses_child", 1),
      data: { sessionID: "ses_child", inboxID: "msg_child_race" },
    })
    await Bun.sleep(0)
    releaseHydration()
    await Bun.sleep(0)
    await Bun.sleep(0)
    while (
      !states()
        .at(-1)
        ?.details.ses_child?.commits.some(
          (item) => item.messageID === "msg_child_race" && item.text === "prompt admitted before hydration",
        )
    )
      await Bun.sleep(0)

    expect(
      states()
        .at(-1)
        ?.details.ses_child?.commits.filter((commit) => commit.image),
    ).toEqual([
      expect.objectContaining({ kind: "user", messageID: "msg_child_race", image: "data:image/png;base64,cG5n" }),
    ])
    await transport.close()
  })

  test("retries child hydration after a bounded live-event overflow", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      sessions: [{ id: "ses_child", parentID: "ses_1", time: { updated: 1 } }],
    })
    let childRequests = 0
    let releaseStale!: () => void
    let releaseRetry!: () => void
    const stale = new Promise<void>((resolve) => {
      releaseStale = resolve
    })
    const retry = new Promise<void>((resolve) => {
      releaseRetry = resolve
    })
    spyOn(client.message, "list").mockImplementation(async (request) => {
      if (request.sessionID !== "ses_child") return ok({ data: [], cursor: {} })
      childRequests++
      if (childRequests === 1) {
        await stale
        return ok({ data: [], cursor: {} })
      }
      await retry
      return ok({
        data: [
          {
            id: "msg_overflow_assistant",
            type: "assistant" as const,
            agent: "explore",
            model: { providerID: "test", id: "model" },
            content: [{ type: "text" as const, id: "txt_overflow_64", text: "live 64" }],
            time: { created: 2, completed: 3 },
          },
          {
            id: "msg_overflow_baseline",
            type: "user" as const,
            text: "baseline history",
            files: [],
            agents: [],
            time: { created: 1 },
          },
        ],
        cursor: {},
      })
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    transport.selectSubagent("ses_child")
    while (childRequests < 1) await Bun.sleep(0)

    for (let index = 0; index < 65; index++)
      events.push({
        id: `evt_overflow_${index}`,
        created: index,
        type: "session.text.delta",
        data: {
          sessionID: "ses_child",
          assistantMessageID: "msg_overflow_assistant",
          ordinal: index,
          delta: `live ${index}`,
        },
      })
    while (
      !states()
        .at(-1)
        ?.details.ses_child?.commits.some((item) => item.text === "live 64")
    )
      await Bun.sleep(0)
    releaseStale()
    while (childRequests < 2) await Bun.sleep(0)
    expect(
      states()
        .at(-1)
        ?.details.ses_child?.commits.some((item) => item.text === "live 64"),
    ).toBe(true)

    releaseRetry()
    while (
      !states()
        .at(-1)
        ?.details.ses_child?.commits.some((item) => item.text === "baseline history")
    )
      await Bun.sleep(0)
    expect(
      states()
        .at(-1)
        ?.details.ses_child?.commits.some((item) => item.text === "live 64"),
    ).toBe(true)
    expect(childRequests).toBe(2)
    await transport.close()
  })

  test("reconciles pre-hydration tool metadata without downgrading projected completion", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      sessions: [{ id: "ses_child", parentID: "ses_1", time: { updated: 1 } }],
    })
    let childHydrating = false
    let releaseHydration!: () => void
    const hydration = new Promise<void>((resolve) => {
      releaseHydration = resolve
    })
    spyOn(client.message, "list").mockImplementation(async (request) => {
      if (request.sessionID !== "ses_child") return ok({ data: [], cursor: {} })
      childHydrating = true
      await hydration
      return ok({
        data: [
          {
            id: "msg_tool_projected",
            type: "assistant" as const,
            agent: "explore",
            model: { providerID: "test", id: "model" },
            content: [
              {
                type: "tool" as const,
                id: "call_overlap",
                name: "shell",
                state: {
                  status: "completed" as const,
                  input: { command: "projected" },
                  content: [{ type: "text" as const, text: "projected result" }],
                  metadata: {},
                },
                time: { created: 1, ran: 1, completed: 2 },
              },
            ],
            time: { created: 1, completed: 2 },
          },
        ],
        cursor: {},
      })
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    const inputStarted = (id: string, name: string, seq: number) =>
      events.push({
        id: `evt_started_${id}`,
        created: seq,
        type: "session.tool.input.started",
        durable: durable("ses_child", seq),
        data: { sessionID: "ses_child", assistantMessageID: "msg_tool_projected", id, name },
      })
    const called = (id: string, input: Record<string, unknown>, seq: number) =>
      events.push({
        id: `evt_called_${id}`,
        created: seq,
        type: "session.tool.called",
        durable: durable("ses_child", seq),
        data: {
          sessionID: "ses_child",
          assistantMessageID: "msg_tool_projected",
          id,
          input,
          executed: true,
        },
      })

    inputStarted("call_terminal", "grep", 0)
    called("call_terminal", { pattern: "needle" }, 1)
    await Bun.sleep(0)
    transport.selectSubagent("ses_child")
    while (!childHydrating) await Bun.sleep(0)
    events.push({
      id: "evt_success_terminal",
      created: 2,
      type: "session.tool.success",
      durable: durable("ses_child", 2, 2),
      data: {
        sessionID: "ses_child",
        assistantMessageID: "msg_tool_projected",
        id: "call_terminal",
        metadata: {},
        content: [{ type: "text", text: "found" }],
        executed: true,
      },
    })
    inputStarted("call_overlap", "shell", 3)
    called("call_overlap", { command: "stale" }, 4)
    await Bun.sleep(0)
    const beforeHydration = states().length
    releaseHydration()
    while (states().length === beforeHydration) await Bun.sleep(0)
    await Bun.sleep(0)

    const commits = states().at(-1)?.details.ses_child?.commits ?? []
    expect(commits.find((item) => item.partID === "prt_call_terminal")).toMatchObject({
      tool: "grep",
      toolState: "completed",
      part: { state: { input: { pattern: "needle" } } },
    })
    expect(commits.find((item) => item.partID === "prt_call_overlap")).toMatchObject({
      tool: "shell",
      toolState: "completed",
      part: { state: { input: { command: "projected" } } },
    })
    await transport.close()
  })

  test("keeps child terminal state observed during discovery", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    let resolveGet: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      resolveGet = resolve
    })
    spyOn(client.session, "get").mockImplementation(async () => {
      await gate
      return ok({
        id: "ses_child",
        parentID: "ses_1",
        projectID: "proj_1",
        agent: "explore",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1, updated: 1 },
        title: "Find files",
        location: { directory: "/tmp" },
      }) as never
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))

    // Both events arrive while session.get is still in flight.
    events.push({
      id: "evt_child_step",
      created: 0,
      type: "session.step.started",
      durable: durable("ses_child"),
      data: {
        started: 0,
        sessionID: "ses_child",
        assistantMessageID: "msg_child_a",
        agent: "explore",
        model: { providerID: "test", id: "model" },
      },
    })
    events.push({
      id: "evt_child_settled",
      created: 0,
      type: "session.execution.interrupted",
      durable: durable("ses_child"),
      data: { sessionID: "ses_child", reason: "user" },
    })
    await Bun.sleep(0)
    resolveGet?.()
    while (!states().some((state) => state.tabs.some((tab) => tab.status === "cancelled"))) await Bun.sleep(0)
    await transport.close()
  })

  test("does not resurrect a settled child from stale discovery buffer", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    let resolveGet: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      resolveGet = resolve
    })
    spyOn(client.session, "get").mockImplementation(async () => {
      await gate
      return ok({
        id: "ses_child",
        parentID: "ses_1",
        projectID: "proj_1",
        agent: "explore",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1, updated: 1 },
        title: "Find files",
        location: { directory: "/tmp" },
      }) as never
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = () => ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))

    // Child event arrives first and gets buffered behind the gated session.get.
    events.push({
      id: "evt_child_step",
      created: 0,
      type: "session.step.started",
      durable: durable("ses_child"),
      data: {
        started: 0,
        sessionID: "ses_child",
        assistantMessageID: "msg_child_a",
        agent: "explore",
        model: { providerID: "test", id: "model" },
      },
    })
    // Parent's subagent tool.success adopts the child mid-discovery.
    events.push({
      id: "evt_parent_input",
      created: 0,
      type: "session.tool.input.started",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_parent_a",
        id: "call_sub",
        name: "subagent",
      },
    })
    events.push({
      id: "evt_parent_call",
      created: 0,
      type: "session.tool.called",
      durable: durable("ses_1"),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_parent_a",
        id: "call_sub",
        input: { agent: "explore", description: "Find things", prompt: "go" },
        executed: true,
      },
    })
    events.push({
      id: "evt_parent_success",
      created: 0,
      type: "session.tool.success",
      durable: durable("ses_1", 1, 2),
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_parent_a",
        id: "call_sub",
        metadata: { sessionID: "ses_child", status: "running", output: "" },
        content: [{ type: "text", text: "" }],
        executed: true,
      },
    })
    // The settled event arrives after adoption, so it applies directly.
    events.push({
      id: "evt_child_settled",
      created: 0,
      type: "session.execution.interrupted",
      durable: durable("ses_child"),
      data: { sessionID: "ses_child", reason: "shutdown" },
    })
    while (!states().some((state) => state.tabs.some((tab) => tab.status === "cancelled"))) await Bun.sleep(0)

    // Resolving discovery must not replay the buffered step.started over the
    // terminal status.
    const before = states().length
    resolveGet?.()
    while (states().length === before) await Bun.sleep(0)
    await Bun.sleep(0)
    await Bun.sleep(0)
    expect(states().at(-1)?.tabs).toMatchObject([{ sessionID: "ses_child", status: "cancelled" }])
    await transport.close()
  })

  test("adopts historical children from the session family list", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      sessions: [
        { id: "ses_child_old", parentID: "ses_1", title: "Earlier subagent", agent: "explore", time: { updated: 9 } },
        { id: "ses_unrelated", title: "Different session", time: { updated: 5 } },
        { id: "ses_sibling", parentID: "ses_2", title: "Someone else's child", time: { updated: 4 } },
      ],
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    expect(client.session.list).toHaveBeenCalledWith(
      { parentID: "ses_1", limit: 100, order: "desc" },
      { signal: expect.any(AbortSignal) },
    )
    expect(states.at(-1)?.tabs).toMatchObject([
      {
        sessionID: "ses_child_old",
        label: "Explore",
        title: "Earlier subagent",
        status: "completed",
      },
    ])
    await transport.close()
  })

  test("hydrates completed subagent children from projected tool output", async () => {
    const events = feed()
    events.push(connected())
    const client = sdk({
      streams: [events],
      messages: {
        ses_1: [
          {
            id: "msg_parent",
            type: "assistant" as const,
            agent: "build",
            model: { providerID: "test", id: "model" },
            time: { created: 1, completed: 3 },
            content: [
              {
                type: "tool" as const,
                id: "call_sub",
                name: "subagent",
                state: {
                  status: "completed" as const,
                  input: { agent: "explore", description: "Find things", prompt: "go" },
                  content: [{ type: "text" as const, text: "done" }],
                  metadata: { sessionID: "ses_child", status: "completed", output: "done" },
                },
                time: { created: 1, ran: 1, completed: 2 },
              },
            ],
          },
        ],
      },
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      footer: ui.api,
    })
    const states = ui.events.flatMap((event) => (event.type === "stream.subagent" ? [event.state] : []))
    expect(states.at(-1)?.tabs).toMatchObject([
      {
        sessionID: "ses_child",
        label: "Explore",
        description: "Find things",
        status: "completed",
      },
    ])
    await transport.close()
  })

  test("replay limit counts only rendered messages and pages past bookkeeping rows", async () => {
    const rows: SessionMessages = [
      { id: "msg_idle", type: "idle", outcome: "succeeded", time: { created: 5 } },
      {
        id: "msg_reply",
        type: "assistant",
        agent: "build",
        model: { providerID: "test", id: "model" },
        content: [{ type: "text", text: "latest reply" }],
        time: { created: 4, completed: 4 },
      },
      { id: "msg_model", type: "model-switched", model: { providerID: "test", id: "model" }, time: { created: 3 } },
      { id: "msg_prompt", type: "user", text: "latest prompt", time: { created: 2 } },
      { id: "msg_old", type: "user", text: "older prompt", time: { created: 1 } },
    ]
    const events = feed()
    events.push(connected())
    const client = sdk({ streams: [events] })
    const requests: unknown[] = []
    spyOn(client.message, "list").mockImplementation((request) => {
      requests.push(request)
      const offset = Number(request.cursor ?? 0)
      const data = rows.slice(offset, offset + (request.limit ?? 50))
      return ok({ data, cursor: { next: String(offset + data.length) } })
    })
    const ui = footer()
    const transport = await createTransport({
      sdk: client,
      sessionID: "ses_1",
      thinking: () => false,
      replay: true,
      replayLimit: 2,
      footer: ui.api,
    })
    expect(ui.commits.map((commit) => [commit.kind, commit.text])).toEqual([
      ["user", "latest prompt"],
      ["assistant", "latest reply"],
    ])
    expect(requests).toEqual([
      { sessionID: "ses_1", limit: 2, order: "desc" },
      { sessionID: "ses_1", limit: 1, cursor: "2" },
      { sessionID: "ses_1", limit: 1, cursor: "3" },
    ])
    await transport.close()
  })
})
