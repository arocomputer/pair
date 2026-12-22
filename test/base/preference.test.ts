import { expect, test } from "bun:test"
import path from "node:path"
import { createPreferences } from "../../src/base/preference"
import { tmpdir } from "../fixture/folder"

test("favorites and variants are saved beside what OpenCode keeps in the file", async () => {
  await using folder = await tmpdir()
  const file = path.join(folder.path, "model.json")
  const saved = { providerID: "openai", modelID: "gpt-6" }
  await Bun.write(file, JSON.stringify({ recent: [saved], favorite: [saved], other: 1 }))
  const preferences = createPreferences(file)
  const model = { providerID: "claude-agent", modelID: "opus" }
  await Promise.all([preferences.setFavorite(model, true), preferences.saveVariant(model, "high")])
  expect(await preferences.favorites()).toEqual([model, saved])
  await preferences.setFavorite(saved, false)
  expect(await Bun.file(file).json()).toEqual({
    recent: [saved],
    favorite: [model],
    variant: { "claude-agent/opus": "high" },
    other: 1,
  })
})
