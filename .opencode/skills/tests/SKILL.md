---
name: tests
description: Use when writing, fixing, reviewing or speeding up tests under `test/` in Mini, including OpenTUI render tests with `testRender` or `createTestRenderer`, keyboard and mouse checks, clock-driven typing, footer and transcript layout tests, and failures or slowness in `./x test`.
---

# Mini's tests

`./x test [file ...]` runs `bun test --timeout 30000` with the preload in `bunfig.toml` and `test/preload.ts`. Tests never use a real model or network. The whole suite is about 500 tests in one Bun process and takes about 15 seconds locally.

Read `AGENTS.md` and `src/README.md` first. `test/rules.test.ts` enforces the layout rules in `src/README.md`.

## Layout and rules

- A test sits in the folder of the layer it covers: `src/footer/view.tsx` is tested by `test/footer/view.test.tsx`; `src/base/locale.ts` by `test/base/locale.test.ts`. Shared fixtures live in `test/fixture/`.
- Files and folders are one lowercase word, with `.test` as the only suffix, except names under `src/theme/assets/`.
- Imports follow the layer order in `src/README.md`: a file imports from its own layer and lower layers only. `test/rules.test.ts` fails on an upward import.
- Every source file under `src/` opens with a `//` or `/*` comment saying what it is for. Test files should also say what they cover when it is not obvious.
- Markdown links between repository files must point at existing files; `test/rules.test.ts` checks them, including `.opencode/`.
- `test/dependencies.test.ts` keeps every `@opencode/*` package on one version and keeps `@opentui/*` and `effect` aligned with `@opencode/theme`. Change those versions together.

## Stub the server

Use the fixtures in `test/fixture/` instead of starting OpenCode or calling a provider:

- `stubCatalogLists(sdk, { providers, models })` in `test/fixture/catalog.ts` spies the catalog methods on an `OpenCode.make(...)` client.
- `footerFixture()` in `test/fixture/footer.ts` captures events and commits and lets a test submit a prompt.
- `toolPart()` in `test/fixture/tool.ts` builds tool states; `changed()` in `test/fixture/settings.ts` applies a setting change; `testConfig()` in `test/fixture/config.ts` gives tests the stable old-design and `opencode-classic` theme.
- `tmpdir()` in `test/fixture/folder.ts` creates a temporary directory and removes it with `await using`. For one-off files, use `mkdtemp` and remove it in `finally`.
- Restore spies with `afterEach(() => mock.restore())`. Do not use `mock.module`; it leaks between files in Bun's shared process.
- A test must leave the checkout clean; CI checks `git status --porcelain` after checks and builds. Never write into the repository from a test.

## OpenTUI render tests

A `.tsx` test starts with `/** @jsxImportSource @opentui/solid */`.

- `testRender(() => <View />, { width, height })` from `@opentui/solid` renders a component and returns `renderer`, `mockInput`, `captureCharFrame`, `waitForFrame`, `flush` and `renderOnce`. Always pass `width` and `height`; otherwise the result depends on the terminal. Pass `kittyKeyboard: true` when the test reads keyboard input.
- `createTestRenderer(...)` from `@opentui/core/testing` is for terminal-level tests such as `test/transcript/printer.test.tsx` and `test/footer/footer.test.ts`. Pass the terminal size and clean it up.
- For component logic, change state and call `await app.renderOnce()`; the result is deterministic. `waitForFrame((frame) => ...)` waits for a frame predicate, not for a fixed time. If a frame wait fails, check the predicate and the state it waits for before raising passes or a timeout.
- Some layout needs more than one pass: `test/transcript/transcript.test.tsx` calls `renderOnce()` three times before reading a frame. Use `renderOnce()` until the layout settles when you know what should appear.
- Time-driven behavior uses `ManualClock` from `@opentui/core/testing`: create the renderer with `{ clock }`, advance it with `clock.advance(...)`, and render once. `test/base/typing.test.tsx` shows the `TYPING_HOLD` question behavior.
- Drive input through `app.mockInput`: `pressKey`, `pressEnter`, `pressEscape`, `typeText`, `pressArrow` and `pasteBracketedText`. Mouse tests use `app.mockMouse`. Do not send raw escape sequences unless the test is specifically about terminal parsing.
- Destroy renderers in `finally` or `afterEach`: `app.renderer.destroy()` and `await app.renderer.closed` where the renderer starts its own loop. `renderFooter()` in `test/footer/view.test.tsx` shows the blur-before-destroy cleanup.
- `test/preload.ts` removes a developer's `OPENCODE_FLAGS` and works around OpenTUI's `OutputBusy` frame read. Keep those workarounds; they are not test noise.

## Before handing on

- Run the narrowest test file first, then `./x test --rerun-each 10 <file>` for a timing-sensitive change.
- Run `./x check` for formatting, types, lint, shell checks and the full suite.
- For a visible change, also follow the `dev` skill and check it with `./x demo`.
