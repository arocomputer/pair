---
name: pr
description: Use when preparing, opening or editing a GitHub pull request for Mini, or before running `gh pr create`, `gh pr edit` or pushing a branch.
---

# Pull requests

Read `AGENTS.md` and `CONTRIBUTING.md` first. `dev` takes changes only through pull requests, squashed. Its rules are in `.github/rulesets/`. Never start, approve or tag a release unasked; `.github/operations.md` owns releases.

## Before opening

- Branch from `origin/dev` and target `dev`. Keep one logical change per pull request; split unrelated features or large refactors before opening.
- Check `git diff --stat origin/dev...HEAD` to see the size and scope. Inspect the whole diff for debug code, unrelated formatting and missing tests.
- Give the pull request a title in `type: summary` or `type(scope): summary` form, using `feat`, `fix`, `docs`, `chore`, `refactor` or `test`. Keep one optional scope; never comma-separate scopes. The title becomes the commit on `dev`.
- Run `./x check` (format, types, lint, shell checks and tests). Run `./x workflows` if a workflow changed, and `./x audit` if dependencies changed.
- A change people will notice gets a bullet in `CHANGELOG.md` under `## Unreleased`. A changed flag, slash command, key or setting also updates `docs/commands.md` or `docs/settings.md`.
- For a visible change, run `./x demo` and include a screenshot or recording. Do not draw a replacement image.
- If `.github/rulesets/` changed, change GitHub too and run `.github/rulesets/check.sh`.

## The description

Use `.github/pull_request_template.md` verbatim and keep all three headings:

```md
## What changed and why

## Verification

## Limitations
```

- **What changed and why:** the problem and what is different now. Link an issue with `Closes #<number>` when one exists.
- **Verification:** the commands you ran, including `./x check`; add `./x demo` and a screenshot or recording for a visible change. Do not claim checks you did not run.
- **Limitations:** what is untested, skipped or still missing. Write `None` when there is nothing rather than dropping the heading.

Keep the write-up short and specific to the change.
