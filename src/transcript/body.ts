// Decide how one transcript entry prints: as plain text, code, Markdown or a structured tool result.
import { toolEntryBody } from "../chat/step"
import { monoPrefix, monoText, monoToolText } from "../chat/mono"
import type { EntryBody, ScrollbackOptions, StreamCommit } from "../chat/types"

export type EntryFlags = {
  startOnNewLine: boolean
  trailingNewline: boolean
}

/** What an error starts with. Its first line says what went wrong, and the rest why and what to do about it. */
export const ERROR = "Error:"

const NOTHING: EntryBody = {
  type: "none",
}

function cleanText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

function textBody(content: string): EntryBody {
  if (!content) {
    return NOTHING
  }

  return {
    type: "text",
    content,
  }
}

function codeBody(content: string, filetype?: string): EntryBody {
  if (!content) {
    return NOTHING
  }

  return {
    type: "code",
    content,
    filetype,
  }
}

function markdownBody(content: string): EntryBody {
  if (!content) {
    return NOTHING
  }

  return {
    type: "markdown",
    content,
  }
}

// The line beside a sent message runs its whole height, so blank rows around the text are left out.
function userBody(raw: string): EntryBody {
  return textBody(raw.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd())
}

// Rendered reasoning is native Markdown, as answers are; source reasoning is highlighted Markdown source.
function reasoningBody(raw: string, rendered: boolean): EntryBody {
  const clean = raw.replace(/\[REDACTED\]/g, "")
  if (!clean || (clean !== raw && clean.trim() === "Thinking:")) {
    return NOTHING
  }

  const lead = clean.match(/^\n+/)?.[0] ?? ""
  const body = lead ? clean.slice(lead.length) : clean
  const mark = "Thinking:"
  const styled = (content: string) => (rendered ? markdownBody(content) : codeBody(content, "markdown"))
  if (body.startsWith(mark)) {
    return styled(`${lead}_Thinking:_ ${body.slice(mark.length).trimStart()}`)
  }

  return styled(clean)
}

function systemBody(raw: string, phase: StreamCommit["phase"]): EntryBody {
  return textBody(phase === "progress" ? raw : raw.trim())
}

export function entryFlags(commit: StreamCommit): EntryFlags {
  if (commit.summary) {
    return {
      startOnNewLine: true,
      trailingNewline: false,
    }
  }

  if (commit.kind === "user") {
    return {
      startOnNewLine: true,
      trailingNewline: false,
    }
  }

  if (commit.kind === "tool") {
    if (commit.phase === "progress") {
      return {
        startOnNewLine: false,
        trailingNewline: false,
      }
    }

    // A row leaves no empty row below it, so the footer starts right under it and a live row is drawn where the next
    // one prints. Whatever follows starts its own line, except a direct command's output, which goes on below its own.
    return {
      startOnNewLine: true,
      trailingNewline: commit.shell !== undefined,
    }
  }

  if (commit.kind === "assistant" || commit.kind === "reasoning") {
    if (commit.phase === "progress") {
      return {
        startOnNewLine: false,
        trailingNewline: false,
      }
    }

    return {
      startOnNewLine: true,
      trailingNewline: true,
    }
  }

  if (commit.kind === "error") {
    return {
      startOnNewLine: true,
      trailingNewline: false,
    }
  }

  return {
    startOnNewLine: true,
    trailingNewline: true,
  }
}

export function entryDone(commit: StreamCommit): boolean {
  if (commit.kind === "assistant" || commit.kind === "reasoning") {
    return commit.phase === "final"
  }

  return true
}

export function entryCanStream(commit: StreamCommit, body: EntryBody): boolean {
  if (commit.phase !== "progress") {
    return false
  }

  if (body.type === "none") {
    return false
  }

  return commit.kind === "assistant" || commit.kind === "reasoning"
}

export function entryBody(commit: StreamCommit, options?: ScrollbackOptions): EntryBody {
  if (commit.summary) {
    return NOTHING
  }

  const raw = cleanText(commit.text)
  const mono = options?.mono === true

  if (commit.image) {
    const caption = raw.trim() || "Image"
    return commit.kind === "user" ? userBody(caption) : textBody(monoToolText(caption, mono))
  }

  if (commit.kind === "user") {
    return userBody(raw)
  }

  if (commit.kind === "tool") {
    return toolEntryBody(commit, options?.shellOutput === true, options?.quiet === true)
  }

  if (commit.kind === "assistant") {
    if (commit.phase === "start") {
      return NOTHING
    }

    if (commit.phase === "final") {
      return commit.interrupted ? textBody("assistant interrupted") : NOTHING
    }

    return markdownBody(raw)
  }

  if (commit.kind === "reasoning") {
    if (commit.phase === "start") {
      return NOTHING
    }

    if (commit.phase === "final") {
      return commit.interrupted ? textBody("reasoning interrupted") : NOTHING
    }

    return reasoningBody(raw, options?.markdown !== "source")
  }

  if (commit.kind === "error") {
    const said = raw.trim().replace(/^error:\s*/i, "")
    return textBody(said && `${ERROR} ${mono ? monoText(said) : said}`)
  }

  const body = systemBody(raw, commit.phase)
  if (!mono || body.type !== "text") return body
  return textBody(monoPrefix(body.content, true))
}
