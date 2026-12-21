// Tool calls as the server's events describe them, for the chat and for its subagents.
import type { EventSubscribeOutput, PermissionRequest, SessionMessageAssistantTool } from "@opencode/client/promise"

type ToolEvent = Extract<
  EventSubscribeOutput,
  {
    type:
      | "session.tool.input.started"
      | "session.tool.input.delta"
      | "session.tool.input.ended"
      | "session.tool.called"
      | "session.tool.progress"
      | "session.tool.success"
      | "session.tool.failed"
  }
>

const TOOL_EVENTS = new Set<string>([
  "session.tool.input.started",
  "session.tool.input.delta",
  "session.tool.input.ended",
  "session.tool.called",
  "session.tool.progress",
  "session.tool.success",
  "session.tool.failed",
] satisfies ToolEvent["type"][])

export function isToolEvent(event: EventSubscribeOutput): event is ToolEvent {
  return TOOL_EVENTS.has(event.type)
}

/** One key for a part of a message. Call IDs repeat between messages. */
export function streamPartKey(messageID: string, partID: string) {
  return `${messageID}\u0000${partID}`
}

/** A permission request with the call it is about, when that is known. */
export function permissionTool(request: PermissionRequest, tools: Map<string, SessionMessageAssistantTool>) {
  if (request.source?.type !== "tool") return request
  const tool = tools.get(streamPartKey(request.source.messageID, request.source.id))
  return tool ? { ...request, tool } : request
}

/**
 * The call as it is after `event`. `current` is what earlier events said about it, which can be nothing when Pair joins
 * late. Returns undefined for input that is no longer expected.
 */
export function toolFromEvent(
  event: ToolEvent,
  current: SessionMessageAssistantTool | undefined,
): SessionMessageAssistantTool | undefined {
  if (event.type === "session.tool.input.started")
    return {
      type: "tool",
      id: event.data.id,
      name: event.data.name,
      state: { status: "streaming", input: "" },
      time: { created: event.created },
    }
  if (event.type === "session.tool.input.delta" || event.type === "session.tool.input.ended") {
    if (current?.state.status !== "streaming") return
    return {
      ...current,
      state: {
        status: "streaming",
        input: event.type === "session.tool.input.ended" ? event.data.text : current.state.input + event.data.delta,
      },
    }
  }
  const base = { type: "tool" as const, id: event.data.id, name: current?.name ?? "tool" }
  const created = current?.time.created ?? event.created
  if (event.type === "session.tool.called")
    return {
      ...base,
      executed: event.data.executed,
      native: event.data.native,
      state: { status: "running", input: event.data.input, metadata: {} },
      time: { created, ran: event.created },
    }
  const input = current && current.state.status !== "streaming" ? current.state.input : {}
  if (event.type === "session.tool.progress")
    return {
      ...base,
      executed: current?.executed,
      native: current?.native,
      state: { status: "running", input, metadata: event.data.metadata },
      time: { created, ran: current?.time.ran ?? event.created },
    }
  const metadata = event.data.metadata
  return {
    ...base,
    executed: event.data.executed,
    native: event.data.native ? { ...current?.native, ...event.data.native } : current?.native,
    state:
      event.type === "session.tool.failed"
        ? { status: "error", input, metadata, content: event.data.content, error: event.data.error }
        : { status: "completed", input, metadata, content: event.data.content },
    time: { created, ran: current?.time.ran, completed: event.created },
  }
}
