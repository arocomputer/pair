# Mini

A terminal interface for OpenCode. Mini is a client: models, tools, sessions, history and permissions belong to the `opencode` server.

```sh
./x setup                     # dependencies and Git hooks, once per checkout
./x check                     # formatting, types, lint, scripts and tests
./x test test/cli             # one area
./x run -c                    # run this checkout, from this folder
./x demo                      # play a made-up session in this checkout
./x build                     # dist/mini
```

`./x help` lists the rest. CI runs the same commands.

## Where things are

- `src/` is in layers, lowest first: `base`, `config`, `theme`, `prompt`, `context`, `ui`, `component`, `chat`,
  `transcript`, `stream`, `footer`, `runtime`, `cli`. A file imports from its own layer and the layers before it.
  [The source map](src/README.md) says what each holds; start reading at `src/runtime/runtime.ts`.
- `test/` mirrors `src/`, with shared helpers in `test/fixture/`. [`test/rules.test.ts`](test/rules.test.ts) checks the
  layer imports, file names, opening comments and Markdown links.
- `docs/` has the user guides. `UPSTREAM.md` maps Mini to OpenCode. `.opencode/` holds Mini's skills and commands.
- `.opencode/opencode.jsonc` adds two references: `opencode` for OpenCode's upstream source and `opencode-logs` for the server logs on this machine. Read only the files a task needs.
- `.github/operations.md` covers releases and repository settings; `.github/rulesets/` holds the branch rules.

## Ground rules

- Fewest moving parts. Prefer a small change in the right layer over a new abstraction or configuration.
- Mini must never stop or replace a running OpenCode service. Leave OpenCode's `service.json` and session database alone unless a task is specifically about a session; never print or copy secrets.
- `cli.json` is shared with OpenCode. Change only the value the user changed, and keep OpenCode's names and shapes.
- One focused test per behaviour, and no real model or network in tests. A test must leave the checkout clean.
- A change people will notice gets a `CHANGELOG.md` bullet under `## Unreleased`. A changed flag, slash command, key or
  setting also updates `docs/commands.md` or `docs/settings.md` in the same pull request.
- `dev` takes changes only through pull requests, squashed. Never start, approve or tag a release unasked.

## Naming

- Files and folders are one lowercase word for what they are, and `.test` is the only suffix:
  `footer/prompt.tsx`, `test/footer/prompt.test.tsx`. A folder's main file has the folder's name:
  `footer/footer.ts`. Theme files are the exception: their names are the themes people set. Outside those files, no dashes.
- Name things for what they are, without the program's name: `Prompt`, not `MiniPrompt`. Keep names that are
  OpenCode's contract: `cli.json` settings, key binding ids, API fields.
- Open every source file with a comment on what it is for, in plain words. Comment a function when its name doesn't say
  it all.
- On screen Mini looks like OpenCode's own Mini: its name, mark (`src/base/logo.ts`), terminal title and wording. In
  text that could mean either, call theirs "OpenCode's Mini".

## Design

- If OpenCode already has a screen for something, read its code first: words, layout, colours and motion. Name the file
  it came from in the new file's opening comment.
- Change it when ours is better: fewer steps, less waiting or less to read. Say in the pull request what differs and why.
- Choose theme tokens by meaning, not by their current colour. Do not use raw colour values or borrow an unrelated token
  to get an appearance; extend the theme schema, defaults and tests when a role is missing. Keys come from `cli.json`
  and keep OpenCode's binding ids.
- Follow the layer order. State and text shaping live in `chat/`; `ui/` and `component/` hold reusable drawing;
  `transcript/` and `footer/` draw the chat and prompt.

## Demo

Show visual changes with `./x demo`, never a drawn copy. It runs this checkout with your look, the real OpenCode server
and tools, and only the model made up, in a temporary copy of the working tree with its own home. For something it
doesn't reach, add a step to `scripts/demo.ts`. Its commands and edits run for real, so write replies that match what
they do.

## Tests and checks

- Read [`.opencode/skills/tests/SKILL.md`](.opencode/skills/tests/SKILL.md) before writing or changing tests.
- While iterating, run the narrowest `./x test <file>` or `./x <check>` that proves the change. Run `./x check` once
  before handing work on or opening a pull request.
- Prefer the stubs in `test/fixture/` to a real server or model. Temp files go outside the repository and are removed
  before the test ends.
- A test that fails once is not fixed by a larger timeout. Find the signal or timer it should wait on.

## Settings and themes

- Settings are read and written through `src/config/settings.ts` and `src/cli/config.ts`. Keep comments, unknown
  values and symlinks intact; an unknown value is ignored by name, not deleted.
- Themes live in `src/theme/` and `cli.json`. A broken or unknown theme falls back to the default, and `mini doctor`
  says so.
- Read [`.opencode/skills/settings/SKILL.md`](.opencode/skills/settings/SKILL.md) before changing a setting, key bind or
  theme.

## Commits and pull requests

- Branch from `origin/dev` and target `dev`. Use a short branch name that says what the change does.
- Pull request titles and commit subjects use `type: summary` or `type(scope): summary`, with a type from `feat`,
  `fix`, `docs`, `chore`, `refactor` or `test`. A scope is one area such as `cli`, `footer` or `theme`; never
  comma-separate scopes.
- Keep one logical change per pull request. Split independent features or large refactors.
- Before opening or editing a pull request, read [`.opencode/skills/pr/SKILL.md`](.opencode/skills/pr/SKILL.md). Use
  [`.github/pull_request_template.md`](.github/pull_request_template.md) verbatim, keep the write-up brief, and include
  the commands you ran. A visible change needs a screenshot or recording.
- For a bug fix, link the issue when one exists. For a feature, say what problem it solves.

## Issues

- A bug report includes the reproduction, expected and actual result, and the output of `mini doctor`. Remove
  secrets and private code before posting.
- A feature idea says what you are trying to do and what a useful result would look like.
- Report vulnerabilities privately as [`SECURITY.md`](SECURITY.md) says. Problems with models, logins or tools belong
  to [OpenCode](https://github.com/anomalyco/opencode/issues).

## Skills

Mini's own workflows live in `.opencode/skills/`. OpenCode offers each to the model when its description matches.

| Skill                                               | Use                                                                     |
| --------------------------------------------------- | ----------------------------------------------------------------------- |
| [dev](.opencode/skills/dev/SKILL.md)                 | Running, debugging and checking Mini: `./x demo`, server modes, traces  |
| [settings](.opencode/skills/settings/SKILL.md)       | `cli.json`, key binds, themes and shared settings with OpenCode          |
| [tests](.opencode/skills/tests/SKILL.md)             | Writing and fixing tests, including OpenTUI render tests                |
| [ui](.opencode/skills/ui/SKILL.md)                   | Drawing Mini's terminal interface, layout, themes and both render paths  |
| [upstream](.opencode/skills/upstream/SKILL.md)       | Bringing a change over from OpenCode and updating `UPSTREAM.md`          |
| [pr](.opencode/skills/pr/SKILL.md)                   | Preparing, opening or editing a pull request                            |

The prose skills in `.agents/skills/` are copies pinned in `.agents/skills.json`, so do not edit them here. Run them
explicitly; they are not offered to the model.

| Skill                                          | Use                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| [decomment](.agents/skills/decomment/SKILL.md) | Before review, to trim the diff's comments and check the code behind them |
| [writing](.agents/skills/writing/SKILL.md)     | To write or rewrite prose: release notes, READMEs, guides                 |
| [unslop](.agents/skills/unslop/SKILL.md)       | To cut AI tells from any writing                                          |

## Decomment

What the `decomment` skill needs to know about this repository.

- **What we can't change:** OpenCode's server, its API and `cli.json`, OpenTUI, SolidJS, Bun, and the terminals people use.
- **Checks:** `./x check`.
