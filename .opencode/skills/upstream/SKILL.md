---
name: upstream
description: Use when bringing a change over from OpenCode into Mini, updating Mini after OpenCode changes, refreshing the upstream commit in `UPSTREAM.md`, or deciding where an OpenCode file belongs here.
---

# Bringing OpenCode changes into Mini

Mini started from OpenCode's own Mini interface. It is a port, not a mirror: Mini has its own layers, names and simplifications. Read `UPSTREAM.md` and the Naming and Design sections of `AGENTS.md` before moving code.

For reading OpenCode, prefer a local checkout when one is configured or present: the sibling `../opencode`, or a local reference such as `opencode-checkout` if `~/.config/opencode/opencode.jsonc` defines one. Otherwise use the `opencode` reference in `.opencode/opencode.jsonc`, which tracks OpenCode's `dev` branch. Do not edit the OpenCode checkout from Mini; read its history with `git -C ../opencode ...` and leave it alone. When a port touches their TUI or CLI, read the relevant `packages/tui/AGENTS.md` or `packages/cli/AGENTS.md` from the OpenCode source for its local rules, not their monorepo root `AGENTS.md`.

## Find the change

1. Read the recorded boundary commit in `UPSTREAM.md` (the file and the command in it are the source of truth).
2. Look at the OpenCode diff from that boundary to the current `origin/dev` for the paths that matter:
   `packages/tui/src/{mini,config}`, `packages/cli/src/`, and their tests. The `upstream` reference in `.opencode/opencode.jsonc` can also hold the source for reading.
3. Choose the commits or files that belong to the requested change; do not copy unrelated refactors.

## Map the files

`UPSTREAM.md` has the full table. The main mappings:

- OpenCode's `packages/tui/src/mini/` folder became Mini's layers. A file's first word is its layer: `footer.view.tsx` is `src/footer/view.tsx`, `stream-v2.transport.ts` is `src/stream/transport.ts`, `runtime.queue.ts` is `src/runtime/queue.ts`. Files with no drawing, such as `tool.ts`, `session.shared.ts` and `form.shared.ts`, live under `src/chat/`.
- Transcript files changed names: `entry.body.ts` is `src/transcript/body.ts`, `scrollback.shared.ts` is `src/transcript/style.ts`, `scrollback.writer.tsx` is `src/transcript/entry.tsx`, `prompt.editor.ts` is `src/chat/edited.ts`.
- Their `util/` is Mini's `src/base/`, with `editor.ts`, `logo.ts` and `model-preference.ts` (`src/base/preference.ts`) from their root. Root `clipboard.ts` is `src/context/clipboard.ts`; `config/index.ts` is `src/config/settings.ts`; `theme/index.ts` is `src/theme/themes.ts`; the spinner's helpers are `src/component/dots.ts`.
- Their CLI files `open`, `host`, `target` and `env` are in `src/cli/`.
- Names lose their dashes, `-v2` and `.shared`; types and functions lose `Run`, `Mini` and `Tui`.

## Port it

- Read the OpenCode implementation and its tests first. Bring over the behavior and the focused test, then simplify it to what Mini runs. Do not add machinery Mini never uses.
- Keep imports inside the layer order in `src/README.md`; open every new source file with a plain comment on what it is for.
- Keep names for what things are, without the program's name. Keep OpenCode's names where they are its contract: `cli.json` settings, key binding ids and API fields.
- On screen, Mini uses OpenCode's own Mini name, mark, terminal title and wording. In prose that could mean either program, say "OpenCode's Mini".
- Port the matching test under `test/<layer>/` and run `./x check`. For a visible change, check it with `./x demo` and add a step to `scripts/demo.ts` if it is not reached.

## Update the boundary

After the change is in, update the commit boundary and the command in `UPSTREAM.md` to the OpenCode commit you read up to. Keep every `@opencode/*` package on one version, and keep the `overrides` in `package.json` only while `./x audit` needs them (`test/dependencies.test.ts` checks the package versions). Never edit the pinned skill copies in `.agents/`.
