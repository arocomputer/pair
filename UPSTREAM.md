# What comes from OpenCode

Pair started from [anomalyco/opencode](https://github.com/anomalyco/opencode) at
`2734b242417684675af2cfb7a8731ea4f1fcd151`:

| Here                                    | There                                      |
| --------------------------------------- | ------------------------------------------ |
| `src/`, except `src/cli*`               | `packages/tui/src/`                        |
| `src/cli/{mini,host,target,env}.ts`     | `packages/cli/src/`                        |
| `test/`, except `test/cli/config.test.ts` | `packages/tui/test/`, `packages/cli/test/` |
| `patches/`                              | `patches/`                                 |

Ported later, from `97df9afd65eb2dce85f3ebb666d13addb7cf764b`:

| Here                          | There                                                           |
| ----------------------------- | --------------------------------------------------------------- |
| `src/component/progress.tsx`  | `packages/cli/src/services/update-preflight.tsx`                |
| `src/component/shimmer.tsx`   | `packages/tui/src/component/{shimmer-text.tsx,masked-text.ts}`  |
| `src/mini/footer.update.tsx`  | `packages/tui/src/component/dialog-update.tsx`                  |
| `src/mini/update.ts`          | `packages/tui/src/context/update-notification.tsx`              |
| `src/mini/copy.ts`            | `packages/tui/src/routes/session/index.tsx` (`messages.copy`)   |

Since then Pair has its own names, and the code it never ran is gone. Their patches no longer apply, so read what changed
and bring over what Pair needs by hand:

```sh
git -C ../opencode diff 2734b242417684675af2cfb7a8731ea4f1fcd151 origin/dev -- packages/tui/src/mini
```

Finding a file or name from there:

- Files lost their dashes, `-v2` and `.shared`: `stream-v2.transport.ts` is `stream.transport.ts`, `form.shared.ts` is
  `form.ts`.
- Names lost `Run`, `Mini` and `Tui`: `RunPrompt` is `Prompt`, `RunFooterMenu` is `Menu`.

After bringing changes over, update the commits above. Keep the `@opencode/*` packages on one version.

`overrides` in `package.json` holds fixed versions of packages that `@opencode/util` pulls in. Pair never loads them; they
are there so `./x audit` passes. Drop each one once OpenCode's own version is fixed.
