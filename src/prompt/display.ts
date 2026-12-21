// Find where a `@` mention or `/` command being typed starts.
import { measureEditText, type WidthMethod } from "@opentui/core"

export function mentionTriggerIndex(text: string, widthMethod: WidthMethod) {
  const index = text.lastIndexOf("@")
  if (index === -1) return

  const before = index === 0 ? undefined : text[index - 1]
  const query = text.slice(index)
  if ((before === undefined || /\s/.test(before)) && !/\s/.test(query)) {
    return measureEditText(text.slice(0, index), { widthMethod })
  }
}

export function slashTriggerIndex(text: string, widthMethod: WidthMethod) {
  for (let index = text.lastIndexOf("/"); index >= 0; index = text.lastIndexOf("/", index - 1)) {
    const before = index === 0 ? undefined : text[index - 1]
    const query = text.slice(index)
    if (before !== undefined && !/\s/.test(before)) continue
    if (/\s/.test(query) || query.slice(1).includes("/")) return
    return measureEditText(text.slice(0, index), { widthMethod })
  }
}
