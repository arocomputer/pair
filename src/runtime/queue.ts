// Run prompts one at a time.
//
// A prompt sent during a turn goes straight to the server's own queue. Commands Mini handles itself, such as /new, wait
// their turn here. Resolves once the footer is closed and the work in flight is done.
import { SessionMessage } from "@opencode/schema/session-message"
import { Locale } from "../base/locale"
import { isCompactCommand, isExitCommand, isNewCommand } from "../chat/prompt"
import type { FooterApi, FooterEvent, Delivery, Prompt } from "../chat/types"

type Trace = {
  write(type: string, data?: unknown): void
}

export type QueueInput = {
  footer: FooterApi
  initialInput?: string
  trace?: Trace
  onSend?: (prompt: Prompt) => void
  onAdmissionError?: (prompt: Prompt, error: unknown) => void | Promise<void>
  onNewSession?: () => void | Promise<void>
  onCompact?: () => void | Promise<void>
  admit: (prompt: Prompt, delivery: Delivery, signal: AbortSignal) => Promise<void>
  settle: () => Promise<void>
  /** Shows a failed /compact, or a failed wait for follow-ups. The queue goes on. */
  onError?: (error: unknown) => void | Promise<void>
  /** Receives a function that takes a waiting prompt back. It returns false when the prompt is not waiting here. */
  bindCancel?: (cancel: (id: string) => boolean) => void
  run: (prompt: Prompt, signal: AbortSignal, admitted: () => void) => Promise<void>
}

type State = {
  queue: Array<{ id: string; prompt: Prompt }>
  active?: Prompt
  admission?: Promise<void>
  ctrl?: AbortController
  closed: boolean
}

// Runs the prompt queue until the footer closes.
//
// Subscribes to footer prompt events and drains operations through input.run().
// Ordinary prompts submitted during an ordinary active turn are admitted as
// durable queued work instead of remaining editable process-local state.
export async function runPromptQueue(input: QueueInput): Promise<void> {
  const stop = Promise.withResolvers<{ type: "closed" }>()
  const done = Promise.withResolvers<void>()
  const state: State = {
    queue: [],
    closed: input.footer.isClosed,
  }
  let draining: Promise<void> | undefined
  let admissions = Promise.resolve()
  let admissionVersion = 0
  const admissionController = new AbortController()

  const emit = (next: FooterEvent, row: Record<string, unknown>) => {
    input.trace?.write("ui.patch", row)
    input.footer.event(next)
  }

  const report = (error: unknown) => (state.closed ? undefined : input.onError?.(error))

  let waitingID = 0
  let shown = ""
  const showWaiting = () => {
    const ids = state.queue.map((item) => item.id).join()
    if (ids === shown) return
    shown = ids
    emit(
      {
        type: "waiting.prompts",
        prompts: state.queue.map((item) => ({
          messageID: item.id,
          prompt: item.prompt,
          delivery: "queue",
          waiting: true,
        })),
      },
      { waiting: state.queue.length },
    )
  }
  input.bindCancel?.((id) => {
    const index = state.queue.findIndex((item) => item.id === id)
    if (index === -1) return false
    state.queue.splice(index, 1)
    showWaiting()
    return true
  })

  const finish = () => {
    if (!state.closed || draining) {
      return
    }

    done.resolve()
  }

  const close = () => {
    if (state.closed) {
      return
    }

    state.closed = true
    state.queue.length = 0
    // Ordinary turn signals map to session.interrupt; exiting should only detach Mini.
    if (state.active?.mode === "shell") state.ctrl?.abort()
    admissionController.abort()
    stop.resolve({ type: "closed" })
    finish()
  }

  const drain = () => {
    if (draining || state.closed || state.queue.length === 0) {
      return
    }

    draining = (async () => {
      try {
        while (!state.closed && state.queue.length > 0) {
          const prompt = state.queue.shift()!.prompt
          showWaiting()

          if (prompt.mode !== "shell" && isNewCommand(prompt.text)) {
            if (!input.onNewSession) {
              emit(
                {
                  type: "stream.patch",
                  patch: {
                    status: "new sessions unavailable",
                  },
                },
                {
                  status: "new sessions unavailable",
                },
              )
              continue
            }

            emit(
              {
                type: "stream.patch",
                patch: {
                  phase: "running",
                  status: "starting new session",
                },
              },
              {
                phase: "running",
                status: "starting new session",
              },
            )
            await input.onNewSession()
            continue
          }

          if (prompt.mode !== "shell" && isCompactCommand(prompt.text)) {
            emit(
              {
                type: "stream.patch",
                patch: {
                  phase: "running",
                  status: "compacting session",
                },
              },
              {
                phase: "running",
                status: "compacting session",
              },
            )
            await Promise.resolve(input.onCompact?.()).catch(report)
            continue
          }

          const sent =
            prompt.mode === "shell"
              ? prompt
              : {
                  ...prompt,
                  messageID: prompt.messageID ?? SessionMessage.ID.create(),
                }
          state.active = sent

          emit(
            { type: "turn.send" },
            {
              phase: "running",
              status: "sending prompt",
            },
          )
          const start = Date.now()
          const ctrl = new AbortController()
          const admission = Promise.withResolvers<void>()
          const version = admissionVersion
          state.ctrl = ctrl
          state.admission = admission.promise

          try {
            await input.footer.idle()
            if (state.closed) {
              break
            }

            input.onSend?.(sent)

            if (state.closed) {
              break
            }

            const task = input.run(sent, ctrl.signal, admission.resolve).then(
              () => ({ type: "done" as const }),
              (error) => ({ type: "error" as const, error }),
            )

            const next = await Promise.race([task, stop.promise])
            if (next.type === "closed") {
              break
            }

            if (next.type === "error") {
              throw next.error
            }
            if (sent.mode !== "shell" && admissionVersion !== version) {
              do {
                const current = admissionVersion
                await admissions
                if (state.closed) break
                await input.settle().catch(report)
                if (current === admissionVersion) break
              } while (!state.closed)
            }
          } finally {
            admission.resolve()
            if (state.ctrl === ctrl) {
              state.ctrl = undefined
            }
            if (state.admission === admission.promise) state.admission = undefined

            if (sent.mode !== "shell") {
              const duration = Locale.duration(Math.max(0, Date.now() - start))
              emit(
                {
                  type: "turn.duration",
                  started: start,
                },
                {
                  duration,
                },
              )
            }
            state.active = undefined
          }
        }
      } catch (error) {
        done.reject(error)
        return
      } finally {
        draining = undefined
        emit(
          { type: "turn.idle" },
          {
            phase: "idle",
            status: "",
          },
        )
      }

      finish()
    })()
  }

  const submit = (prompt: Prompt) => {
    if (
      state.closed ||
      (!prompt.text.trim() && (prompt.mode === "shell" || !prompt.parts.some((part) => part.type === "file")))
    ) {
      return
    }

    if (prompt.mode !== "shell" && isExitCommand(prompt.text)) {
      input.footer.close()
      return
    }

    const active = state.active
    if (
      active &&
      active.mode !== "shell" &&
      prompt.mode !== "shell" &&
      prompt.command?.source !== "skill" &&
      !isNewCommand(prompt.text) &&
      !isCompactCommand(prompt.text) &&
      !state.queue.some(
        (item) =>
          item.prompt.mode !== "shell" && (isNewCommand(item.prompt.text) || isCompactCommand(item.prompt.text)),
      )
    ) {
      const sent = { ...prompt, messageID: SessionMessage.ID.create() }
      const admission = state.admission
      admissionVersion += 1
      const delivery = prompt.delivery ?? "queue"
      input.onSend?.(sent)
      admissions = admissions
        .then(() => admission)
        .then(() => input.admit(sent, delivery, admissionController.signal))
        .catch((error) => (state.closed ? undefined : input.onAdmissionError?.(sent, error)))
      return
    }

    state.queue.push({ id: `waiting:${++waitingID}`, prompt })
    if (prompt.mode !== "shell" && (isNewCommand(prompt.text) || isCompactCommand(prompt.text))) {
      drain()
      showWaiting()
      return
    }

    emit(
      {
        type: "first",
        first: false,
      },
      {
        first: false,
      },
    )
    drain()
    showWaiting()
  }

  const offPrompt = input.footer.onPrompt((prompt) => {
    submit(prompt)
  })
  const offClose = input.footer.onClose(() => {
    close()
  })
  try {
    if (state.closed) {
      return
    }

    submit({
      text: input.initialInput ?? "",
      parts: [],
    })
    finish()
    await done.promise
  } finally {
    offPrompt()
    offClose()
    close()
    await draining?.catch(() => {})
    await admissions
  }
}
