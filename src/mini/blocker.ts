// Which question from the server holds up the turn, and what the status line says about it.
import type { FooterView, PendingForm, PendingPermission } from "./types"

export function pickBlockerView(input: { permission?: PendingPermission; form?: PendingForm }): FooterView {
  if (input.permission) return { type: "permission", request: input.permission }
  if (input.form) return { type: "form", request: input.form }
  return { type: "prompt" }
}

export function blockerStatus(view: FooterView) {
  if (view.type === "permission") return "awaiting permission"
  if (view.type === "form") return "awaiting form"
  return ""
}
