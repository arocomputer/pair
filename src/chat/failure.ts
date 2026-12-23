// What went wrong, in words that say what to do next, for every error a session can end on. The usage limits and OpenCode
// Go's refusals read as in OpenCode's `component/usage.tsx` and `util/usage-limits.ts`.
import type { SessionMessageAssistant } from "@opencode/client/promise"
import { GoRefusal } from "@opencode/schema/go-refusal"
import type { Provider, StreamCommit } from "./types"

export type SessionError = NonNullable<SessionMessageAssistant["error"]>

/** What is known of the failed request besides its error. */
type Context = {
  /** When it failed. A provider's wait is counted from then. */
  at: number
  provider?: Provider
  modelID?: string
}

const SWITCH = "Switch model with /models."
const LATER = "Try again in a moment, or switch model with /models."

// The server's error types and, when there is one, the step that helps. A type that is not here is told in its own words.
const FAILURES: Record<string, { title: string; next?: string }> = {
  "provider.free-limit": {
    title: "You've used today's free messages",
    next: "Switch model with /models, or get OpenCode Go with /connect in OpenCode.",
  },
  "provider.go-active": {
    title: "This free model's limit is reached",
    next: "You have OpenCode Go. Switch to one of its models with /models to continue.",
  },
  "provider.chatgpt-limit": { title: "ChatGPT usage limit reached", next: SWITCH },
  "provider.chatgpt-workspace-limit": { title: "ChatGPT workspace limit reached", next: SWITCH },
  "provider.rate-limit": { title: "Too many requests to the provider", next: LATER },
  "provider.quota": { title: "The provider's quota is used up", next: SWITCH },
  "provider.auth": {
    title: "The provider refused the sign-in",
    next: "Sign in again with /connect in OpenCode, or switch model with /models.",
  },
  "provider.go-access": { title: "OpenCode Go refused the request", next: SWITCH },
  "provider.no-route": { title: "This model can't be used", next: SWITCH },
  "provider.unsupported-operation": { title: "This model can't do that", next: SWITCH },
  "provider.content-filter": { title: "The provider blocked the request or its reply" },
  "provider.invalid-request": { title: "The provider rejected the request" },
  "provider.invalid-output": { title: "The model's reply could not be read", next: LATER },
  "provider.internal": { title: "The provider had a problem", next: LATER },
  "provider.unknown": { title: "The provider failed", next: LATER },
  "provider.timeout": { title: "The provider took too long", next: LATER },
  "provider.transport": { title: "The connection to the provider failed", next: LATER },
  "output-limit": { title: "The reply was too long for the model" },
  "compaction.failed": { title: "The session could not be compacted" },
}

// Their own titles and steps say all there is, so the server's sentence would only repeat them.
const TOLD = new Set(["provider.free-limit", "provider.go-active"])

/** The transcript entry for an error. Its first line is the headline. Stopping the model is not a failure. */
export function failureCommit(messageID: string, error: SessionError, context: Context): StreamCommit {
  if (error.type === "aborted" && error.message === "Step interrupted")
    return { kind: "system", source: "system", text: "Interrupted", phase: "final", messageID }
  return { kind: "error", source: "system", text: failureText(error, context), phase: "start", messageID }
}

export function failureText(error: SessionError, context: Context): string {
  const lines = usageLimit(error, context) ?? failure(error, context)
  return lines.filter(Boolean).join("\n")
}

function failure(error: SessionError, context: Context): string[] {
  const message = error.message.trim()
  const known = FAILURES[error.type]
  if (!known) return [message || "Something went wrong"]
  const reset = error.type === "provider.rate-limit" ? resetTime(error, context) : undefined
  // Some of the server's sentences open with the headline.
  const reason = message.startsWith(known.title) ? message.slice(known.title.length).replace(/^[.:\s]+/, "") : message
  return [
    known.title,
    TOLD.has(error.type) ? "" : [error.status, reason].filter(Boolean).join(" · "),
    reset === undefined ? (known.next ?? "") : `Try again after ${formatReset(reset)}, or switch model with /models.`,
  ]
}

/** A limit or an empty balance: when it resets, how to go on, and the steps OpenCode Console offers. */
function usageLimit(error: SessionError, context: Context): string[] | undefined {
  const reset = resetTime(error, context)
  const resets = reset === undefined ? "" : `Resets ${formatReset(reset)}. `
  const go = goRefusal(error, resets, context)
  if (go) return go
  const free = "Switch to a free model with /models to continue."
  if (error.type === "provider.go-limit")
    return [
      `OpenCode Go ${[windowName(metadata(error, "limitName")), "usage limit reached"].filter(Boolean).join(" ")}`,
      resets + free,
      `Or turn on Extra Usage on your Go page to keep going now: ${GoRefusal.goPage(workspace(error))}`,
    ]
  if (error.type === "provider.model-budget-limit") {
    const id = context.modelID
    const name = id === undefined ? "Model" : (context.provider?.models[id]?.name ?? id)
    return [`${name} usage limit reached`, `${resets}Switch model with /models to continue.`]
  }
  if (error.type === "provider.budget-limit") return ["Usage limit reached", `${resets}Paid models are paused. ${free}`]
  if (error.status === 402 && fromConsole(context) && context.provider?.id !== "opencode-go")
    return [
      "Your workspace is out of credits",
      "Paid models are paused until an admin adds credits in OpenCode Console.",
    ]
  return
}

/** A refusal of OpenCode Go's that says in its details what to do about it. */
function goRefusal(error: SessionError, resets: string, context: Context): string[] | undefined {
  // Any provider can answer 402 with a body, so only OpenCode Console's own gets Go's wording.
  const funding = error.status === 402 && fromConsole(context)
  if (!funding && error.type !== "provider.go-limit" && error.type !== "provider.go-access") return
  const refusal = GoRefusal.decode(error.response?.body)
  if (!refusal) return
  const plan = GoRefusal.planName(refusal.product)
  const links = [refusal.action, refusal.secondary].flatMap((action) =>
    action ? [`${actionLabel(action.kind, plan)}: ${action.url}`] : [],
  )
  const free = "Switch to a free model with /models to continue."
  // Console offers no step to someone who can't take it, only who can.
  const admin = (text: string) => (links.length > 0 ? "" : `${text} `)
  if (funding) {
    if (refusal.source === undefined || (links.length === 0 && refusal.workspace === undefined)) return
    const balance = refusal.source === "go_balance"
    return [
      balance ? "OpenCode Go limit used up" : "Your balance is empty",
      `${balance ? "Your balance has run out. " : ""}${admin("An owner or admin can add balance.")}${free}`,
      ...links,
    ]
  }
  if (error.type === "provider.go-limit") {
    if (links.length === 0 && refusal.workspace === undefined) return
    return [
      `OpenCode ${plan} ${[windowName(refusal.limitName), "limit reached"].filter(Boolean).join(" ")}`,
      `${resets}${admin("An owner or admin can turn on Use balance.")}${free}`,
      ...links,
    ]
  }
  if (links.length === 0) return
  if (refusal.reason === "ended")
    return [`OpenCode ${plan} has ended`, `Your sessions and settings are unchanged. ${free}`, ...links]
  if (refusal.reason === "paused")
    return refusal.resumesAt === undefined
      ? [`OpenCode ${plan} is paused`, `It resumes on its own at the end of the pause. ${free}`, ...links]
      : [
          `OpenCode ${plan} is paused until ${formatDay(refusal.resumesAt)}`,
          `It resumes on its own then. ${free}`,
          ...links,
        ]
  if (refusal.reason === "lapsed") {
    const back = refusal.action?.kind === "pay" ? "as soon as next month is paid" : "once the payment method is updated"
    return [`OpenCode ${plan} is waiting for its renewal`, `${plan} comes back ${back}. ${free}`, ...links]
  }
  return
}

function fromConsole(context: Context) {
  return context.provider?.integrationID === "opencode"
}

/** A value from the details OpenCode Console adds, which sit elsewhere in each provider's kind of error. */
function metadata(error: SessionError, name: string) {
  return new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`).exec(error.response?.body ?? "")?.[1]
}

function workspace(error: SessionError) {
  const id = metadata(error, "workspace")
  return id && /^(?:org|wrk)_[\w-]+$/.test(id) ? id : undefined
}

/** When the limit resets: the time Console names, or the wait the provider asked for unless that is past 45 days. */
function resetTime(error: SessionError, context: Context) {
  const named = Date.parse(metadata(error, "resetsAt") ?? "")
  if (!Number.isNaN(named)) return named
  const wait = error.retryAfterMs
  if (wait === undefined || !Number.isFinite(wait) || wait < 0 || wait > 45 * 86_400_000) return
  return context.at + wait
}

/** The time when that is today, or else the day, with the time unless it is midnight. */
function formatReset(at: number) {
  const date = new Date(at)
  // The narrow space before AM and PM has the wrong width in some terminals.
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\u202f/g, " ")
  if (date.toDateString() === new Date().toDateString()) return `${time} today`
  return date.getHours() === 0 && date.getMinutes() === 0 ? formatDay(at) : `${formatDay(at)}, ${time}`
}

function formatDay(at: number) {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

function windowName(limit: string | undefined) {
  return limit === "5 hour" ? "5-hour" : limit
}

function actionLabel(kind: GoRefusal.ActionKind, plan: string) {
  return {
    renew: `Renew ${plan}`,
    pay: "Pay for next month",
    update_payment: "Update payment method",
    resume: `Resume ${plan}`,
    extra_usage: "Turn on Use balance",
    upgrade: "Upgrade to Go Plus",
    add_balance: "Add balance",
  }[kind]
}
