# Contributing

How to set the project up and run it is in the [README](README.md#local-development). This file covers what to do before you commit, and how to write the commit message.

## Before you commit

1. Run `yarn format` at the repo root (after `yarn install` there once). CI fails on any file Prettier would change.
2. Run the checks for what you changed. CI runs the same ones on every pull request.

   | Changed              | Run                                                            |
   | -------------------- | -------------------------------------------------------------- |
   | `backend/`           | `yarn typecheck && yarn test` in `backend/`                    |
   | `frontend/`          | `yarn typecheck` in `frontend/` (`yarn build` also typechecks) |
   | `scripts/release.sh` | `node --test scripts/release.test.mjs`                         |

3. Keep the docs in step: the Configuration and API tables in the [README](README.md), and [API.md](API.md) for anything a client sees.

Don't change the `version` in any `package.json`. A release takes its version from its git tag (see [CI and releases](README.md#ci-and-releases)).

## Commit messages

Commit messages follow [Conventional Commits 1.0](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <summary>

<body>

<footers>
```

### The header

- **type** is required: one of the types below.
- **scope** is optional but preferred: the area the change is in, from the scopes below. Leave it out for a change across the whole repository.
- **`!`** after the scope (or after the type, with no scope) marks a breaking change: `feat(api)!: …`.
- **summary** says what the commit does, in the imperative ("add", not "added" or "adds"), starting lowercase, with no full stop at the end.
- The whole header is at most 72 characters.

### Types

| Type       | For                                                                                   |
| ---------- | ------------------------------------------------------------------------------------- |
| `feat`     | New behaviour that a visitor, an admin or an API client can see                       |
| `fix`      | A bug fix                                                                             |
| `perf`     | Faster or lighter, with the same behaviour                                            |
| `refactor` | A code change that changes no behaviour                                               |
| `test`     | Adding or fixing tests, and nothing else                                              |
| `docs`     | README, API.md, CONTRIBUTING.md, code comments                                        |
| `style`    | Formatting only (Prettier), no code change                                            |
| `build`    | The Dockerfile, dependencies (`package.json`, `yarn.lock`), tsconfig, the Vite config |
| `ci`       | Workflows and actions under `.github/`, and `scripts/release.sh`                      |
| `chore`    | Anything else that changes nothing that ships                                         |
| `revert`   | Reverting an earlier commit                                                           |

When you publish a release, the commits since the previous tag decide its number: a breaking change bumps the major version, otherwise a `feat` bumps the minor, otherwise the patch.

### Scopes

| Scope         | Area                                                                            |
| ------------- | ------------------------------------------------------------------------------- |
| `api`         | HTTP routes and their request and response shapes (`backend/src/routes`)        |
| `auth`        | Tokens, JWT signing and the auth middleware                                     |
| `catalog`     | The library on disk, the Redis metadata cache, the search index and transcoding |
| `submissions` | Public submissions, their rate limits and the review queue                      |
| `library`     | Library import and export                                                       |
| `cli`         | The backend CLI (the `token:*` commands)                                        |
| `config`      | Environment variables and their validation                                      |
| `admin`       | The admin UI at `/admin`                                                        |
| `submit`      | The public submit page at `/`                                                   |
| `docker`      | The Dockerfile and the compose files                                            |
| `release`     | The release workflow and `scripts/release.sh`                                   |
| `security`    | The security workflow and `.trivyignore.yaml`                                   |
| `deps`        | Dependency updates                                                              |

If none fits, use `backend` or `frontend` for a change inside one project, or leave the scope out.

### The body

- Leave a blank line after the header.
- Say what changed and why. The diff already shows how.
- Wrap lines at 72 characters. Lists with `-` are fine.
- Say what an operator has to do, if anything: a new or renamed environment variable, a data migration.

A one-line change that needs no explanation can skip the body.

### Breaking changes

A change is breaking when an existing deployment or API client has to do something to keep working, for example:

- the API's requests or responses change shape, or an endpoint is removed;
- an environment variable is removed or renamed, or its meaning changes;
- the layout of `DATA_DIR` or the export zip changes in a way older versions can't read;
- the image's port, user or paths change.

Mark it with `!` in the header, and add a `BREAKING CHANGE:` footer that says what breaks and what to do about it.

### Footers

Footers go after the body, separated from it by a blank line, one per line:

- `BREAKING CHANGE: <what breaks, and what to do>`
- `Closes #123` or `Refs #123`
- `Co-authored-by: Name <email>`

### Examples

```
fix(submissions): count rejected uploads against the hourly limit
```

```
feat(api): filter search results by pack

Search takes `packs` and `exclude_packs`, each a comma list or a
repeated parameter. NSFW packs stay out unless `include_nsfw=true`,
even when named in `packs`.

Closes #12
```

```
feat(config)!: rename MAX_UPLOAD_MB to MAX_ADMIN_UPLOAD_MB

The old name was easy to confuse with MAX_SUBMISSION_MB.

BREAKING CHANGE: set MAX_ADMIN_UPLOAD_MB in docker/.env instead of
MAX_UPLOAD_MB. The old name is no longer read.
```

```
ci(security): scan the built image weekly with trivy
```

```
style: apply prettier to the whole repository
```

### One change per commit

Keep each commit to one logical change, and put formatting-only changes in their own `style` commit so they don't hide the real ones. If a pull request is squash-merged, its title becomes the commit header, so pull request titles follow the same format.
