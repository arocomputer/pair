---
name: settings
description: Use when changing `cli.json` settings, defaults, key bindings, theme discovery, or how Mini reads and writes its shared configuration with OpenCode.
---

# Settings, themes and keys

Mini shares OpenCode's `cli.json` and reads OpenCode's themes, models, logins and keys. Read the settings rules in `AGENTS.md` and `docs/settings.md` first. A change to what people can set is a change to both programs' file, so keep OpenCode's names and shapes.

## Where things live

- `src/config/settings.ts` defines the settings schema, defaults and resolution. `resolve` turns the stored file into the values the interface uses; unknown values are left out by name rather than rejected.
- `src/cli/config.ts` reads and updates `cli.json` in place. It keeps comments, unrelated keys and a symlink intact, and reports invalid JSON with the row and column. Do not replace it with a plain read/write that drops those properties.
- `src/config/keybind.ts` owns the key binding ids and defaults. Those ids are OpenCode's contract: keep them and the OpenCode wording, even when Mini does not use every binding.
- `src/base/directories.ts` decides where project and global `.opencode` folders are found. `src/theme/discovery.ts` and `src/theme/themes.ts` find and parse themes; `src/theme/v1.ts` reads older theme files. `src/cli/doctor.ts` reports settings, theme and server problems without changing anything.
- The `mini` block in `cli.json` is Mini's own set of settings, named for OpenCode's Mini mode. Keep its defaults in `src/config/settings.ts` and document every user-visible one in `docs/settings.md`. Several of them (splash, work spinner, mono, replay) are set only in the file, not in `/settings`.

## Changing a setting

- Add the field to the schema with a default and update `resolve`; then use the resolved value rather than reading `cli.json` directly in a screen.
- Keep a value Mini does not know in the file and name it when Mini starts; never silently delete it. OpenCode may write a newer value that Mini should preserve.
- If OpenCode already has the setting, match its name, values and wording exactly. If it is Mini-only, put it under `mini` and say so in `docs/settings.md`.
- Changing a flag, slash command, key or setting also updates `docs/commands.md` or `docs/settings.md` in the same change. A user-noticeable change gets a `CHANGELOG.md` bullet under `## Unreleased`.
- Theme changes belong in the theme resolver and built-in theme assets, not in a component. A user theme must be parsed safely; a broken theme falls back to the default and `mini doctor` says so.

## Verify

- Test the resolved value in `test/fixture/config.ts` or directly against `openConfig` with a temporary directory, as `test/cli/config.test.ts` does for comments, symlinks, broken JSON and unknown values. Test theme parsing in `test/chat/theme.test.ts`.
- Run the `tests` skill's narrowed tests, then `./x check`.
- Check `./x run doctor` and, when a screen reads the setting, `./x demo` with that setting changed. Do not write to the developer's real `~/.config/opencode/cli.json` from a test.
