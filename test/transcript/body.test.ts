import { describe, expect, test } from "bun:test"
import { entryBody, entryCanStream } from "../../src/transcript/body"
import type { StreamCommit } from "../../src/chat/types"

function commit(input: Partial<StreamCommit> & Pick<StreamCommit, "kind" | "text" | "phase" | "source">): StreamCommit {
  return input
}

describe("run entry body", () => {
  test("renders assistant, reasoning, and user entries in their display formats", () => {
    expect(
      entryBody(
        commit({
          kind: "assistant",
          text: "# Title\n\nHello **world**",
          phase: "progress",
          source: "assistant",
          partID: "part-1",
        }),
      ),
    ).toEqual({
      type: "markdown",
      content: "# Title\n\nHello **world**",
    })

    const thought = commit({
      kind: "reasoning",
      text: "Thinking: plan next steps",
      phase: "progress",
      source: "reasoning",
      partID: "reason-1",
    })
    const reasoning = entryBody(thought)
    // Reasoning follows session.markdown: native Markdown when rendered (the default), highlighted source otherwise.
    for (const [options, body] of [
      [undefined, { type: "markdown", content: "_Thinking:_ plan next steps" }],
      [{ markdown: "rendered" }, { type: "markdown", content: "_Thinking:_ plan next steps" }],
      [{ markdown: "source" }, { type: "code", filetype: "markdown", content: "_Thinking:_ plan next steps" }],
      [
        { markdown: "rendered", mono: true },
        { type: "text", content: "Thinking: plan next steps" },
      ],
    ] as const)
      expect(entryBody(thought, options)).toEqual(body)
    expect(
      entryCanStream(
        commit({
          kind: "reasoning",
          text: "Thinking: plan next steps",
          phase: "progress",
          source: "reasoning",
        }),
        reasoning,
      ),
    ).toBe(true)

    expect(
      entryBody(commit({ kind: "user", text: "\n\n  indented\n\nlast\n", phase: "start", source: "system" })),
    ).toEqual({ type: "text", content: "  indented\n\nlast" })
  })

  test("renders direct shell commits without a synthetic shell header", () => {
    expect(
      entryBody(
        commit({
          kind: "tool",
          text: "running shell",
          phase: "start",
          source: "tool",
          tool: "shell",
          partID: "shell:call-1",
          toolState: "running",
          shell: {
            command: "pwd",
          },
        }),
      ),
    ).toEqual({
      type: "text",
      content: "$ pwd",
    })
    expect(
      entryBody(
        commit({
          kind: "tool",
          text: "/tmp/demo\n",
          phase: "progress",
          source: "tool",
          tool: "shell",
          partID: "shell:call-1",
          toolState: "completed",
          shell: {
            command: "pwd",
          },
        }),
      ),
    ).toEqual({
      type: "text",
      content: "\n/tmp/demo",
    })
  })

  test("prints a direct command as it runs whatever the output setting", () => {
    const output = commit({ kind: "tool", text: "output", phase: "progress", source: "tool", tool: "shell" })
    expect(entryBody({ ...output, shell: { command: "pwd" } }, { shellOutput: false })).toEqual({
      type: "text",
      content: "\noutput",
    })
  })

  test("renders interrupted assistant finals as text", () => {
    expect(
      entryBody(
        commit({
          kind: "assistant",
          text: "",
          phase: "final",
          source: "assistant",
          interrupted: true,
          partID: "part-1",
        }),
      ),
    ).toEqual({
      type: "text",
      content: "assistant interrupted",
    })
  })
})
