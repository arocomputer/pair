// What `/copy` and the copy entries in the menu put on the clipboard: the original text of a message, without the
// line breaks and borders that selecting it in the terminal picks up. The reply is chosen as OpenCode's
// `messages.copy` does in `packages/tui/src/routes/session/index.tsx`.
import type { SessionMessageInfo } from "@opencode/client/promise"

export type CopyTarget = "reply" | "code" | "message"

export const COPY_LABELS: Record<CopyTarget, string> = { reply: "reply", code: "code block", message: "message" }

/** The newest text of that kind. Takes the session's messages newest first. */
export function copyText(messages: readonly SessionMessageInfo[], target: CopyTarget): string | undefined {
  for (const message of messages) {
    const text = target === "message" ? (message.type === "user" ? message.text : "") : replyText(message)
    const found = target === "code" ? codeBlocks(text).at(-1) : text.trim()
    if (found) return found
  }
}

function replyText(message: SessionMessageInfo) {
  if (message.type === "compaction") return message.status === "completed" ? message.summary : ""
  if (message.type !== "assistant") return ""
  return message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")
}

function codeBlocks(markdown: string) {
  const blocks: string[] = []
  Bun.markdown.render(markdown, {
    code: (text) => {
      blocks.push(text.replace(/\n$/, ""))
      return ""
    },
  })
  return blocks
}
