# Running this repository

## Release a version

1. Run `./x release v0.1.0`. It opens a pull request that moves the notes under `## Unreleased` in `CHANGELOG.md` to
   that version. To change the notes, edit that branch. To add later changes from `dev`, run the command again.
2. Merge it. Once CI passes on `dev`, the version is tagged and built for macOS and Linux.
3. Open the link commented on the pull request and approve. Pair is then published on GitHub and in Homebrew, and
   installed once on each system to prove it works.

Nothing is public before step 3, except the tag. If a job fails, use **Re-run failed jobs** on that run; starting
over would find the version already tagged and stop. A version such as `v0.2.0-rc.1` is a pre-release and stays out of
Homebrew.

With the first release, also add Pair to the table in the tap's README and replace "Not released yet" in ours with
`brew install arocomputer/tap/pair`.

## What runs by itself

| Workflow | What it does |
| --- | --- |
| `ci`, `guard` | Tests, packages and lints every change, and scans it for secrets |
| `triage`, `labels` | Labels issues and pull requests |
| `updates` | Explains Dependabot's pull requests, which bring OpenCode's packages and the rest up to date |
| `report` | Keeps an issue open while `ci`, `guard` or `release` is failing |
| `release` | The steps above |

## Settings on GitHub

- **No bot account.** Workflows use their own short-lived token, as `github-actions[bot]`. Actions may open pull requests.
- **`Release` environment:** only runs from `dev` can use it, and only after @fschrhunt approves. It holds `TAP_KEY`.
- **`TAP_KEY`:** the private half of the deploy key "Pair releases" on `arocomputer/homebrew-tap`. It can write to that
  repository and nothing else. To replace it, make a new pair with `ssh-keygen -t ed25519`, add the public half there with
  write access, set the private half with `gh secret set TAP_KEY --env Release`, and delete the old key.
- **Actions policies:** `pull_request_target` is allowed only in `triage.yml` and `updates.yml`, which never run code
  from a pull request.
- **Rulesets:** `dev` is protected by `.github/rulesets/dev.json`; `check.sh` compares it with GitHub. Release tags are
  protected by the organisation's own ruleset.
