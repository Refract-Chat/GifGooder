# Instructions for coding agents

For AI coding agents working in this repository. People should start with the [README](README.md) and [CONTRIBUTING.md](CONTRIBUTING.md); this file repeats the rules from them that an agent must follow.

## Layout

- `backend/` (Express 5 + TypeScript, tests in vitest) and `frontend/` (Vite + React) are independent yarn 1 projects with their own lockfiles. Run their commands inside each directory.
- The root `package.json` holds only Prettier.
- Node 22.12+ is supported. CI and the Docker image use Node 24.

## Before committing

1. Run `yarn format` at the repo root. CI fails on any file Prettier would change.
2. Run the checks for what changed: `yarn typecheck && yarn test` in `backend/`, `yarn typecheck` in `frontend/`, and `node --test scripts/release.test.mjs` for `scripts/release.sh`.
3. Keep the README's Configuration and API tables, and `API.md`, in step with any behaviour change.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), exactly as described in [CONTRIBUTING.md](CONTRIBUTING.md#commit-messages), which has the full rules and examples. In short:

```
<type>(<scope>): <summary>

<body>

<footers>
```

- **Header:** at most 72 characters. The summary is in the imperative ("add", not "added"), starts lowercase and has no full stop.
- **Types:** `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `style`, `build`, `ci`, `chore`, `revert`.
- **Scopes:** `api`, `auth`, `catalog`, `submissions`, `library`, `cli`, `config`, `admin`, `submit`, `docker`, `release`, `security`, `deps`. Use `backend` or `frontend` if none fits, or leave the scope out for a repo-wide change.
- **Body:** after a blank line, say what changed and why, wrapped at 72 characters. Include anything an operator has to do.
- **Breaking changes:** anything that makes an existing deployment or API client change something gets `!` after the scope and a `BREAKING CHANGE: <what to do>` footer.
- One logical change per commit. Formatting-only changes go in their own `style` commit.

## Don't

- Don't change the `version` in any `package.json`. Releases take their version from the git tag.
- Don't commit `.env` files, `data/` directories or anything under `IGNORE/`.
- Don't reference an action under `.github/` by tag: pin it to a full commit SHA with its version in a comment (`uses: owner/action@<sha> # v1.2.3`).
