# What comes from OpenCode

Mini started from [anomalyco/opencode](https://github.com/anomalyco/opencode) at
`2734b242417684675af2cfb7a8731ea4f1fcd151`:

| Here                                              | There                                      |
| ------------------------------------------------- | ------------------------------------------ |
| `src/`, except `src/cli*`                         | `packages/tui/src/`                        |
| `src/cli/{open,host,target,env}.ts`               | `packages/cli/src/`                        |
| `test/`, except `test/cli/config.test.ts`         | `packages/tui/test/`, `packages/cli/test/` |
| `patches/`                                        | `patches/`                                 |

Ported later, from `97df9afd65eb2dce85f3ebb666d13addb7cf764b`:

| Here                          | There                                                           |
| ----------------------------- | --------------------------------------------------------------- |
| `src/component/progress.tsx`  | `packages/cli/src/services/update-preflight.tsx`                |
| `src/component/shimmer.tsx`   | `packages/tui/src/component/{shimmer-text.tsx,masked-text.ts}`  |
| `src/footer/update.tsx`       | `packages/tui/src/component/dialog-update.tsx`                  |
| `src/footer/view.tsx` (the update notice) | `packages/tui/src/routes/home.tsx`                  |
| `src/chat/update.ts`          | `packages/tui/src/context/update-notification.tsx`              |
| `src/chat/copy.ts`            | `packages/tui/src/routes/session/index.tsx` (`messages.copy`)   |

And from `fafe77b58fc43a6cc8ba4e97e3327ebd47ce5c61`:

| Here                          | There                                                           |
| ----------------------------- | --------------------------------------------------------------- |
| `src/chat/failure.ts`         | `packages/tui/src/{component/usage.tsx,util/usage-limits.ts}`   |
| `src/theme/parsers.ts`        | `packages/tui/src/parsers-config.ts`                            |
| `src/footer/selection.ts`     | `packages/tui/src/{util/selection.ts,ui/link.tsx}`              |

Since then Mini has its own names, and the code it never ran is gone. Their patches no longer apply, so read what changed
and bring over what Mini needs by hand. Their changes up to `fc932c8cc17b4fe9120c5d5fa2b24de9ec6b6f06` have been read, so start there:

```sh
git -C ../opencode diff fc932c8cc17b4fe9120c5d5fa2b24de9ec6b6f06 origin/dev -- packages/tui/src/{mini,config}
```

Finding a file or name from there:

- Their `mini/` folder is four of ours. A file's first word is its folder: `footer.view.tsx` is `footer/view.tsx`,
  `stream-v2.transport.ts` is `stream/transport.ts`, `runtime.queue.ts` is `runtime/queue.ts`. Files with no drawing in
  them, such as `tool.ts`, `session.shared.ts` and `form.shared.ts`, are in `chat/`.
- The transcript's files changed words: `entry.body.ts` is `transcript/body.ts`, `scrollback.shared.ts` is
  `transcript/style.ts`, `scrollback.writer.tsx` is `transcript/entry.tsx`, and `prompt.editor.ts` is `chat/edited.ts`.
- Their `util/` is our `base/`, with `editor.ts`, `logo.ts` and `model-preference.ts` (`preference.ts`) from their root.
  Their root `clipboard.ts` joined `context/clipboard.ts`. `config/index.ts` is `config/settings.ts`, `theme/index.ts`
  is `theme/themes.ts`, and the spinner's two helper files are `component/dots.ts`.
- Files lost their dashes, `-v2` and `.shared`.
- Names lost `Run`, `Mini` and `Tui`: `RunPrompt` is `Prompt`, `RunFooterMenu` is `Menu`.

After bringing changes over, update the commits above, also in that command. Keep the `@opencode/*` packages on one version.

`overrides` in `package.json` holds fixed versions of packages that `@opencode/util` pulls in. Mini never loads them; they
are there so `./x audit` passes. Drop each one once OpenCode's own version is fixed.
