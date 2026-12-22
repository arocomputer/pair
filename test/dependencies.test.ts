import { expect, test } from "bun:test"
import { dependencies } from "../package.json"
import theme from "../node_modules/@opencode/theme/package.json"

// A second copy of either breaks Mini: one copy's values are not recognised by the other.
test("OpenTUI and Effect are the versions OpenCode's packages need", () => {
  expect({
    "@opentui/core": dependencies["@opentui/core"],
    "@opentui/keymap": dependencies["@opentui/keymap"],
    "@opentui/solid": dependencies["@opentui/solid"],
    effect: dependencies.effect,
  }).toEqual({
    "@opentui/core": theme.dependencies["@opentui/core"],
    "@opentui/keymap": theme.dependencies["@opentui/core"],
    "@opentui/solid": theme.dependencies["@opentui/core"],
    effect: theme.dependencies.effect,
  })
})

test("OpenCode's packages are all on one version", () => {
  const versions = Object.entries(dependencies).flatMap(([name, version]) =>
    name.startsWith("@opencode/") ? [version] : [],
  )
  expect(new Set(versions).size).toBe(1)
})
