# Pair

A terminal interface for OpenCode. It is a client: models, tools and sessions belong to the `opencode` server.

```sh
./x setup                     # dependencies and Git hooks, once per checkout
./x check                     # formatting, types, lint, scripts and tests
./x test test/cli             # one area
./x run -c                    # run this checkout, from this folder
./x demo                      # play a made-up session in this checkout
./x build                     # dist/pair
```

`./x help` lists the rest. CI runs the same commands.

- `src/` is in layers, lowest first: `base`, `config`, `theme`, `prompt`, `context`, `ui`, `component`, `chat`,
  `transcript`, `stream`, `footer`, `runtime`, `cli`. A file imports from its own layer and the ones before it.
  [The source map](src/README.md) says what each holds; start reading at `src/runtime/runtime.ts`.
- `test/` has the same folders, and `test/rules.test.ts` checks the layers, the names and the opening comments.
- Most of it started as OpenCode's code; `UPSTREAM.md` says how to bring over their changes.
- Pair must never stop or replace a running OpenCode service.
- `cli.json` is shared with OpenCode. Change only the values the user changed.
- Fewest moving parts. One focused test per behaviour, and no real model or network in tests.
- A change people will notice gets a `CHANGELOG.md` bullet under `## Unreleased`.
- `docs/` has the guides. A changed flag, slash command, key or setting changes `docs/commands.md` or
  `docs/settings.md` in the same pull request.
- `dev` takes changes only through pull requests, squashed. Its rules are in `.github/rulesets/`; change them there and
  on GitHub, then run `.github/rulesets/check.sh`.
- Releases and the repository's settings are in `.github/operations.md`. Never start, approve or tag a release unasked.

## Naming

- Files and folders are one lowercase word for what they are, and `.test` is the only suffix: `footer/prompt.tsx`,
  `test/footer/prompt.test.tsx`. A folder's main file has the folder's name: `footer/footer.ts`. Theme files are the
  exception: their names are the theme names people set.
- Name things for what they are, without the program's name: `Prompt`, not `MiniPrompt`. Let the file say the rest.
- Keep names that are OpenCode's contract: `cli.json` settings, key binding ids, API fields.
- Open each file with a comment on what it's for, in plain words. Comment a function when its name doesn't say it all.
- On screen Pair is OpenCode's Mini: its name, mark (`src/base/logo.ts`), terminal title and wording. Say "Pair" only
  where the two must be told apart: the `pair` command, its help and errors, and which of them has an update.

## Design

- If OpenCode already has a screen for something, port it from OpenCode's code: its words, layout, colours and animation.
  Read that code first, and name the file it came from in the new file's opening comment.
- Change it when ours is better: fewer steps, less waiting or less to read. Say in the pull request what differs and why.
- Colours come from the theme and keys from `cli.json`, so both stay the same in the two programs.

## Demo

Show changes with `./x demo`, never a drawn copy: it is this checkout with your own look, and only the model is made up.
For something it doesn't reach, add a step to `scripts/demo.ts`. Its commands and edits run for real, so write replies
that match what they do.

## Skills

Run a skill explicitly; none runs on its own. They are copies pinned in `.agents/skills.json`, so do not edit them here.

| Skill                                          | Use                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| [decomment](.agents/skills/decomment/SKILL.md) | Before review, to trim the diff's comments and check the code behind them |
| [writing](.agents/skills/writing/SKILL.md)     | To write or rewrite prose: release notes, READMEs, guides                 |
| [unslop](.agents/skills/unslop/SKILL.md)       | To cut AI tells from any writing                                          |

## Decomment

What the `decomment` skill needs to know about this repository.

- **What we can't change:** OpenCode's server, its API and `cli.json`, OpenTUI, SolidJS, Bun, and the terminals people use.
- **Checks:** `./x check`.
