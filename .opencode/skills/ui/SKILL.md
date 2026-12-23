---
name: ui
description: "Use when changing or reviewing how Mini looks or behaves in the terminal: a transcript entry, footer, prompt, menu, dialog, diff, spinner, theme colour, width, resize, full screen, printed output or monochrome rendering."
---

# Mini's interface

Mini draws with OpenTUI and SolidJS. Read `src/README.md` for the layers and the Design section of `AGENTS.md` before changing a screen. The render path splits into a chat view (`src/transcript/transcript.tsx`), a footer (`src/footer/footer.ts` and `src/footer/view.tsx`), and a printer for the terminal's own screen (`src/transcript/printer.tsx`).

## Start from the existing screen

- If OpenCode has the same screen, read its code first and port its words, layout, colours and motion. Name the OpenCode file in the new file's opening comment.
- Improve it only when Mini is better: fewer steps, less waiting, less noise. Say what differs and why in the pull request.
- Keep drawing in the layer that owns it. `src/ui/` and `src/component/` hold reusable pieces; `src/chat/` holds state and text with no drawing; `src/transcript/` and `src/footer/` draw the chat and prompt. Imports go only to the same layer or a lower one, and `test/rules.test.ts` checks that.
- Follow the naming and comment rules in `AGENTS.md`. State belongs in `chat/`; components take values and callbacks rather than reaching for the server.

## Layout and width

- Measure in terminal columns with `stringWidth` from `src/base/width.ts`. When cutting text, use `Locale.truncateWidth`, `takeWidth` or `truncate` from `src/base/locale.ts` by what they count; never slice UTF-16 units or assume one code point is one cell.
- Always pass the current width down; menus, rows, diffs and the prompt must not be wider than the screen. Test narrow and wide terminals, including a resize after content has rendered.
- Keep full screen and `--no-fullscreen` working. The first draws in Mini's own view (`TranscriptView`); the second hands finished rows to the terminal through `Printer`. A new entry should appear once in the right place in both, and a resize should not duplicate rows or lose words.
- Full screen scrolls: keep the view following the end unless the reader scrolled up. Check `ctrl+o`, clicks and the wheel where the screen handles them.
- Respect `mono`: no colour, plain ASCII marks, and the same layout.

## Colour, type and motion

- Take colours and styles from the theme in `src/chat/theme.ts` (the resolved `MiniTheme`), not raw values. Extend the theme tokens and their tests when a screen needs a new meaning; do not borrow an unrelated token. A new theme or terminal palette should repaint rows already on screen.
- Keep the prompt's style and the message's left line in the agent's colour, through the existing helpers.
- Animation belongs in the UI layer. Use `src/ui/motion.ts` and existing components where possible; every animation must stop when its renderer is destroyed and obey `"animations": false`.
- Diff rendering goes through `PatchDiff` and `src/chat/step.ts`, with added and removed sides highlighted separately. Keep the signs, tinted rows and the cut-the-last-diff behaviour intact.

## Keys, clicks and questions

- Key bindings are OpenCode's contract: use ids and defaults from `src/config/keybind.ts` (backed by `cli.json`), not a new hard-coded key. Menus and forms should close on navigation away and not steal keys from a question that needs an answer.
- Mouse support is checked by `cli.json`'s `mouse` setting. Clicks in the prompt move the cursor only in terminals that report them; wheel scrolling belongs to Mini in full screen and to the terminal in printed mode.
- A permission question, form or subagent view replaces the prompt; it must not lose the prompt's draft or accept keys accidentally while the user is typing elsewhere.

## Verify

- Add or update focused tests beside the layer. Use the `tests` skill: `testRender` for components, `createTestRenderer` for the printer and terminal output, `ManualClock` for typing and timers, and `mockInput` for keys.
- Run `./x check`, then show the change with `./x demo`. If the demo does not reach the changed screen, add a step to `scripts/demo.ts` and make its replies match the real commands and edits.
- Check a narrow and a wide terminal, full screen and `--no-fullscreen`, and monochrome when the change touches style or marks. For a pull request, include a screenshot or recording of what looks different.
