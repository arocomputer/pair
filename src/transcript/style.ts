// The colour and weight of each kind of transcript entry.
import { SyntaxStyle, TextAttributes, parseColor, type ColorInput, type NativeResourceOwner } from "@opentui/core"
import { type EntryTheme, type MiniTheme } from "../chat/theme"
import type { StreamCommit } from "../chat/types"

export function entrySyntax(theme: MiniTheme, owner: NativeResourceOwner): SyntaxStyle {
  return SyntaxStyle.fromStyles(theme.block.syntax?.getAllStyles() ?? {}, owner)
}

/** A thought is muted whatever is in it, as in OpenCode's `thinking-syntax.ts`. Only emphasis, as its label has, is not. */
export function thinkingSyntax(theme: MiniTheme, owner: NativeResourceOwner): SyntaxStyle {
  const fg = parseColor(theme.block.muted)
  const styles = [...(theme.block.syntax?.getAllStyles() ?? [])]
  return SyntaxStyle.fromStyles(
    Object.fromEntries(styles.map(([name, style]) => [name, name === "markup.italic" ? style : { ...style, fg }])),
    owner,
  )
}

function entryFailed(commit: StreamCommit): boolean {
  return commit.kind === "tool" && (commit.toolState === "error" || commit.part?.state.status === "error")
}

export function entryLook(commit: StreamCommit, theme: EntryTheme): { fg: ColorInput; attrs?: number } {
  if (commit.kind === "user") {
    return {
      fg: theme.user.body,
      //attrs: TextAttributes.BOLD,
    }
  }

  if (entryFailed(commit)) {
    return {
      fg: theme.error.body,
      attrs: TextAttributes.BOLD,
    }
  }

  if (commit.phase === "final") {
    return {
      fg: theme.system.body,
    }
  }

  if (commit.kind === "tool" && commit.phase === "start") {
    return {
      fg: theme.tool.start ?? theme.tool.body,
    }
  }

  if (commit.kind === "assistant") {
    return { fg: theme.assistant.body }
  }

  if (commit.kind === "reasoning") {
    return {
      fg: theme.reasoning.body,
    }
  }

  if (commit.kind === "error") {
    return {
      fg: theme.error.body,
      attrs: TextAttributes.BOLD,
    }
  }

  if (commit.kind === "tool") {
    return { fg: theme.tool.body }
  }

  return { fg: theme.system.body }
}

export function entryColor(commit: StreamCommit, theme: MiniTheme): ColorInput {
  if (commit.kind === "assistant") {
    return theme.entry.assistant.body
  }

  if (commit.kind === "reasoning") {
    return theme.entry.reasoning.body
  }

  if (entryFailed(commit)) {
    return theme.entry.error.body
  }

  if (commit.kind === "tool") {
    return theme.block.text
  }

  return entryLook(commit, theme.entry).fg
}
