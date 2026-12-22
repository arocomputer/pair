// Fit the status line to the terminal: what to drop first as it gets narrower.
import { Locale } from "../base/locale"
import { stringWidth } from "../base/width"

type FooterAction = {
  key: string
  label: string
  expanded?: string
}

export type StatuslineGroup = {
  id:
    | "spinner"
    | "status"
    | "escape"
    | "queued"
    | "subagents"
    | "agent"
    | "model"
    | "context"
    | "cost"
    | "provider"
    | "menu"
  parts: Array<{ text: string; tone: "text" | "muted" | "agent" | "status" }>
}

export function statusline(input: {
  width: number
  mono?: boolean
  status?: { text: string; expanded?: string }
  escape?: FooterAction
  work: Array<FooterAction & { id: "queued" | "subagents" }>
  model?: { name: string; variant?: string }
  agent?: string
  context?: { compact: string; full: string }
  cost?: string
  provider?: string
  menu?: FooterAction
  /** Columns of the text at the right end, such as an update, with the gap before it. */
  right?: number
  spinner?: string
}) {
  let width = input.width
  let right = false
  const group = (
    id: StatuslineGroup["id"],
    text: string,
    tone: StatuslineGroup["parts"][number]["tone"] = "muted",
  ): StatuslineGroup => ({ id, parts: [{ text, tone }] })
  const action = (id: StatuslineGroup["id"], value: FooterAction, expanded = false): StatuslineGroup => ({
    id,
    parts: [
      { text: value.key, tone: "text" },
      { text: ` ${expanded ? (value.expanded ?? value.label) : value.label}`, tone: "muted" },
    ],
  })
  const identity = (cells: number) => {
    const name = input.model!.name
    const ellipsis = input.mono ? "..." : "\u2026"
    const text =
      stringWidth(name) > cells + stringWidth(ellipsis) ? Locale.takeWidth(name, cells).trimEnd() + ellipsis : name
    return group("model", text + (input.model!.variant ? ` [${input.model!.variant}]` : ""), "text")
  }
  const selected = new Map<StatuslineGroup["id"], StatuslineGroup>()
  if (input.spinner) selected.set("spinner", group("spinner", input.spinner, "text"))
  if (input.status?.text) selected.set("status", group("status", input.status.text, "status"))
  if (input.escape) selected.set("escape", action("escape", input.escape))

  const place = () => {
    const order: StatuslineGroup["id"][] = [
      "spinner",
      "status",
      "escape",
      "queued",
      "subagents",
      "agent",
      "model",
      "context",
      "provider",
      "cost",
      "menu",
    ]
    const groups = order.flatMap((id) => selected.get(id) ?? [])
    const separator = input.mono ? " - " : " \u00b7 "
    return {
      groups,
      /** Whether the text at the right end fits. */
      right,
      text: groups
        .map(
          (item, index) =>
            (index === 0 ? "" : groups[index - 1]!.id === "spinner" ? " " : separator) +
            item.parts.map((part) => part.text).join(""),
        )
        .join(""),
    }
  }
  let layout = place()
  // Required controls may wrap. Optional information never crowds that fallback.
  if (stringWidth(layout.text) > input.width || layout.text.includes("\n")) return layout

  // Each stage retains earlier information. Stop at the first non-fitting stage:
  // backfilling shorter, lower-priority groups would make resizing unstable.
  const stages = [
    ...input.work.map((item) => action(item.id, item)),
    ...(input.model ? [identity(8)] : []),
    ...(input.agent ? [group("agent", input.agent, "agent")] : []),
    ...(input.context ? [group("context", input.context.compact)] : []),
    ...(input.model ? [identity(24)] : []),
    ...(input.context ? [group("context", input.context.full)] : []),
    ...(input.right ? ["right" as const] : []),
    ...(input.cost ? [group("cost", input.cost)] : []),
    ...(input.provider ? [group("provider", input.provider)] : []),
    ...(input.menu ? [action("menu", input.menu)] : []),
    ...(input.model ? [identity(Infinity)] : []),
    ...input.work.filter((item) => item.expanded).map((item) => action(item.id, item, true)),
    ...(input.status?.expanded ? [group("status", input.status.expanded, "status")] : []),
  ]
  for (const stage of stages) {
    if (stage === "right") {
      width -= input.right!
      right = true
    } else selected.set(stage.id, stage)
    const next = place()
    if (stringWidth(next.text) > width || next.text.includes("\n")) break
    layout = next
  }
  return layout
}
