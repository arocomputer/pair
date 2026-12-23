# Contributing

You need Git, [OpenCode](https://opencode.ai), ShellCheck and the Bun version in `.bun-version`.

```sh
git clone https://github.com/fschrhunt/mini.git
cd mini
git switch -c <name>
./x setup
./x check
./x run
```

`./x help` lists every command; CI runs the same checks on Linux and macOS.

## Making a change

- Branch from `origin/dev` and target `dev`. Pick a short branch name that says what the change does.
- Keep a pull request to one logical change. Discuss a large one in an issue first.
- Give the pull request and commit subject a title like `fix: keep the prompt after a resize`, `feat(footer): add a model filter` or `docs: explain settings`. Use `feat`, `fix`, `docs`, `chore`, `refactor` or `test`; a single scope is optional.
- Add one focused test for each behavior you change. Tests never call a network or a real model, and leave no files behind.
- Run `./x check` before opening the pull request. For a visible change, show it with `./x demo` and include a screenshot or recording.
- A change people will notice gets a line in `CHANGELOG.md` under `## Unreleased`. A changed flag, slash command, key or setting also updates `docs/commands.md` or `docs/settings.md`.
- Open the pull request with [.github/pull_request_template.md](.github/pull_request_template.md) verbatim. Keep it short.
- Do not start, approve or tag a release unasked; [`.github/operations.md`](.github/operations.md) has that process.
- Follow the names, layers and wording in [AGENTS.md](AGENTS.md).

## Issues

- A bug report includes steps to reproduce, what you expected and what happened, and the output of `mini doctor`. Remove secrets and private code before posting.
- A feature idea says what you are trying to do and what a useful result would look like.
- Report vulnerabilities privately through [GitHub's private reporting](https://github.com/fschrhunt/mini/security/advisories/new), not a public issue. See [SECURITY.md](SECURITY.md).
- Problems with models, logins or tools belong to [OpenCode](https://github.com/anomalyco/opencode/issues). If it also happens in `opencode`, report it there.

Contributions are licensed under the [MIT License](LICENSE).
