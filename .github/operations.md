# Running this repository

## Release a version

1. Run `./x release v0.1.0`. It opens a pull request that moves the notes under `## Unreleased` in `CHANGELOG.md` to
   that version. To change the notes, edit that branch. To add later changes from `dev`, run the command again.
2. Merge it. Once CI passes on `dev`, the version is tagged and built for macOS and Linux.
3. Open the link commented on the pull request and approve. Mini is then published on GitHub and in Homebrew, and
   installed once on each system to prove it works.

Nothing is public before step 3, except the tag. If a job fails, use **Re-run failed jobs** on that run; starting
over would find the version already tagged and stop. A version such as `v0.2.0-rc.1` is a pre-release and stays out of
Homebrew.

With the first release, also add Mini to the table in the tap's README, replace "Mini has no release yet" in
`README.md` and `docs/install.md`, and show `brew install fschrhunt/tap/mini` there.

## What runs by itself

| Workflow | What it does |
| --- | --- |
| `ci`, `guard` | Tests, packages and lints every change, and scans it for secrets |
| `release` | The steps above |

Dependabot opens one pull request a week with updates to OpenCode's packages and the rest.

## Settings on GitHub

- **No bot account.** Workflows use their own short-lived token, as `github-actions[bot]`. Actions may open pull requests.
- **`Release` environment:** only runs from `dev` can use it, and only after @fschrhunt approves. It holds `TAP_KEY`.
- **`TAP_KEY`:** the private half of the deploy key "Mini releases" on `fschrhunt/homebrew-tap`. It can write to that
  repository and nothing else. To replace it, make a new pair with `ssh-keygen -t ed25519`, add the public half there with
  write access, set the private half with `gh secret set TAP_KEY --env Release`, and delete the old key.
- **Actions policies:** every action is pinned to a full commit, and GitHub refuses one that isn't.
- **Rulesets:** in `.github/rulesets/`; `check.sh` compares them with GitHub.
