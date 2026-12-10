# gifgooder

A small reaction-GIF service in the vein of Giphy / Klipy. It exposes an authenticated search API that returns animated WebP reactions, each with a unique name, search terms and a description. Anyone can suggest a GIF through a public form; an admin reviews submissions before anything is shown. The whole library moves between instances as a single zip.

- **One central library, in packs.** Every GIF belongs to a pack (where it came from, or what kind of reaction it is) and has a name unique within that pack, plus search terms and a description. A pack can be marked NSFW; those are left out of search unless a caller asks for them.
- **Public submissions, reviewed.** The page at `/` lets anyone upload a GIF. It goes to a queue only admins can see, and appears in the library, search and public URLs only once an admin approves it at `/admin`.
- **Media** is transcoded to WebP on upload (animated GIFs stay animated) and stored on disk with its metadata and measured dimensions. The original upload is discarded.
- **Disk is the source of truth.** On startup the whole catalog is read from disk and rebuilt into the Redis cache and the search index.
- **Redis** holds the issued JWTs (so they can be revoked and listed), a cache of media metadata for fast API reads, and the submission rate-limit counters.
- **Auth** is a bearer JWT. Two roles: `user` (search/read) and `admin` (everything, including review and the management UI). The submit form needs no token.
- **Approved media files are public** (`<img>`-friendly, cacheable forever); the API is not. NSFW is a search filter, not access control: a file's URL works for anyone who has it.

```
backend/    Express 5 + TypeScript API, CLI and tests. Dev config (.env), dev data (data/) and the dev Redis compose file
frontend/   Vite + React: the public submit page (/) and the admin app (/admin)
docker/     Dockerfile, the production compose file, and the production config (.env) and data (data/)
```

`backend/` and `frontend/` are independent projects, each with its own `package.json` and `yarn.lock`. The repo root has its own small `package.json` too, but only for Prettier, which formats the whole repository.

## Local development

Requires Node 22.12+ (CI and the production image use Node 24), yarn 1, and Docker (for Redis).

```bash
# 1. Redis, on a non-standard port (6390)
docker compose -f backend/docker-compose.yaml up -d

# 2. Backend: API on http://localhost:3000
cd backend
yarn install
cp .env.example .env          # then set JWT_SECRET: openssl rand -base64 48
yarn dev

# 3. Frontend, in a second terminal: http://localhost:5173 (admin at /admin)
cd frontend
yarn install
yarn dev
```

- **Dev config** is `backend/.env` (template: [backend/.env.example](backend/.env.example)). Real environment variables always override it. Production uses a different file, `docker/.env`.
- **Dev data** (the library and the review queue) is in `backend/data/`, which is gitignored. Relative `DATA_DIR` paths resolve from `backend/`.
- **The frontend dev server** proxies `/api` and `/media-files` to `http://localhost:3000`. If the backend runs elsewhere, set `API_URL` in the environment or in `frontend/.env`.
- **Dev Redis** deliberately uses the non-standard port **6390**, so it never clashes with a Redis you already run on 6379. `backend/.env.example` and the built-in default both point there. To use a different port, set it in both places: `REDIS_PORT=6400 docker compose -f backend/docker-compose.yaml up -d` and `REDIS_URL=redis://localhost:6400` in `backend/.env`. (From inside `backend/` you can drop the `-f`.) The production stack is separate: its Redis is private to the compose network and isn't published on the host at all.

Issue yourself an admin token and paste it into the sign-in page at `/admin`:

```bash
cd backend && yarn -s token:issue --role admin --sub you
```

Other backend commands: `yarn test`, `yarn typecheck`, `yarn build`, and `yarn start` (runs the built backend, which also serves the UI when `frontend/` has been built with `yarn build`). The frontend has `yarn build` and `yarn typecheck`.

Formatting is [Prettier](https://prettier.io), configured in [.prettierrc.json](.prettierrc.json) and run from the repo root over every file git tracks: `yarn install` once at the root, then `yarn format` to rewrite files, or `yarn format:check` to see what would change. CI fails on anything unformatted. Editors with a Prettier extension pick up the same config.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org) (`feat(api): …`); see [CONTRIBUTING.md](CONTRIBUTING.md).

## Docker (production)

```bash
cd docker
cp .env.example .env                                                   # set JWT_SECRET, PUBLIC_BASE_URL and DOCKER_TAG
cp docker-compose.override.example.yaml docker-compose.override.yaml   # your hostname and Traefik settings
docker compose pull && docker compose up -d                            # run the published image
docker compose exec app yarn -s token:issue --role admin --sub admin
docker compose exec app yarn -s token:issue --role user --sub refract
```

Run compose from `docker/`: it then reads `docker/.env` and merges `docker-compose.override.yaml` by itself. `.env` is the production configuration ([docker/.env.example](docker/.env.example)); it is separate from the dev `backend/.env`, and neither is copied into the image. Everything in it is passed to the app as environment variables, and `DOCKER_TAG` also picks the image (`latest`, a version like `1.9.11`, or a minor like `1.9` for the newest `1.9.x`; see [CI and releases](#ci-and-releases)). To build the image from your checkout instead of pulling it, use `docker compose up -d --build`.

The stack is the app and Redis (append-only persistence), on a private `gifgooder-net`. **No host port is published**: the app is reachable only through Traefik, via the override below. All data lives on the host under `docker/data/` (gitignored):

```
docker/data/app/     the library and the review queue (media/<pack>/, submissions/)
docker/data/redis/   Redis' append-only files, i.e. the issued tokens
```

Back that directory up. A one-shot `init` container makes `app/` writable for the app's unprivileged user, so a fresh checkout works without any `chown`. Redis' folder is owned by the container's redis user, so deleting it by hand needs `sudo`. To use an external Redis instead of the bundled one, set `REDIS_URL` in `docker/.env`.

### Behind Traefik (the override)

[docker/docker-compose.override.example.yaml](docker/docker-compose.override.example.yaml) joins the app to your external `traefik-net` (which must already exist: `docker network create traefik-net` if your Traefik hasn't created it) and holds the labels that route to it (host rule, TLS resolver, middleware, port 3000). Copy it to `docker-compose.override.yaml` (gitignored) and change the host, resolver and middleware to match your Traefik. From anywhere other than `docker/`, name both files (`-f docker/docker-compose.yaml -f docker/docker-compose.override.yaml`), since a lone `-f` skips the override.

In `docker/.env` set `PUBLIC_BASE_URL=https://<your host>`, and trust Traefik so the submission rate limit sees real visitors rather than the proxy: `TRUST_PROXY=true` with `TRUST_PROXY_IPS` set to the subnet of `traefik-net` (`docker network inspect traefik-net`); see [Configuration](#configuration). Because the stack publishes no port, the only way in is through your proxy, which is what keeps the forwarded header trustworthy. (To reach it without a proxy, add `ports: ["3000:3000"]` to your override and leave `TRUST_PROXY` off.)

### CI and releases

GitHub Actions checks the code ([ci.yml](.github/workflows/ci.yml)) and publishes the image to the GitHub Container Registry as `ghcr.io/refract-chat/gifgooder` ([release.yml](.github/workflows/release.yml)). `backend/` and `frontend/` have separate lockfiles, so they are checked in parallel (typecheck, tests and a build for the backend; typecheck and a build for the frontend).

| Run                                   | Checks              | Image published                     |
| ------------------------------------- | ------------------- | ----------------------------------- |
| draft PR, or a PR into another branch | what the PR touches | none                                |
| ready PR into `main`                  | everything          | none                                |
| release `vX.Y.Z` on `main`            | everything          | `:X.Y.Z`, then `:X.Y` and `:latest` |

To release: on GitHub, draft a new release, create a new tag `vX.Y.Z` on `main` for it, write the notes and publish it. Publishing creates the tag, which starts the release workflow; saving a draft does not. The `:latest` and `:X.Y` tags move only after every check and build has passed and the new image has been smoke-tested (`sharp` loads, and the server reaches config validation, which catches missing production dependencies), so you can pin `DOCKER_TAG` to a minor such as `1.9` and still get its patches. Once they have moved, the workflow adds the image and a link to the changes since the previous release below your notes. Pushing a `vX.Y.Z` tag with no release also works: the workflow then creates the release itself. Nothing else publishes an image.

[scripts/release.sh](scripts/release.sh) checks the tag before anything else runs: it must be `vX.Y.Z`, be on `main`, and be newer than every existing release, otherwise the workflow stops before anything is published. The version comes from the tag alone; the `version` in each `package.json` is not used. The script has its own tests (`node --test scripts/release.test.mjs`), which CI runs.

The workflows need no secrets: they publish with the workflow's own token. A new package on the Container Registry is private by default, so after the first release make it public once (the package's settings → Change visibility) so that `docker compose pull` works without a login.

### Security scanning

[security.yml](.github/workflows/security.yml) runs on pull requests into `main`, on every push to `main`, and weekly, since new advisories appear without any code change. Findings go to the repository's **Security → Code scanning** tab, and a pull request gets a failing check when it adds a new one.

| Scanner     | What it checks                                                                                     | When                                |
| ----------- | -------------------------------------------------------------------------------------------------- | ----------------------------------- |
| CodeQL      | The TypeScript (backend and frontend) and the workflow files                                       | every run                           |
| OSV-Scanner | Both `yarn.lock` files against osv.dev; on a pull request it fails only on vulnerabilities it adds | every run                           |
| Trivy       | The `yarn.lock` files, Dockerfile misconfigurations and committed secrets                          | every run                           |
| Trivy       | The built image, including the base image's Debian packages                                        | weekly, or run the workflow by hand |

Accepted Trivy findings go in [.trivyignore.yaml](.trivyignore.yaml), each with a reason. Every action in the workflows is pinned to a commit SHA rather than a movable tag, and Dependabot ([.github/dependabot.yml](.github/dependabot.yml)) opens one grouped pull request a week to update them. The workflow is CodeQL's advanced setup, so leave CodeQL's **default setup** off in the repository settings: GitHub rejects these results while it is on.

## Public submissions and review

`/` is a form: pick or drop a GIF, optionally add a title, a pack, search terms and a description, and send it. The pack is a suggestion (NSFW packs aren't offered), and the admin can change it when approving. The visitor gets an acknowledgement and nothing else — they cannot see, edit or remove it afterwards, and anonymous requests to every other endpoint are refused.

At `/admin` → **Review** (the tab shows a count of what is waiting), admins work through the queue oldest first. Each submission's name, terms and description are pre-filled from what the visitor typed, and the admin has the final say before choosing **Approve** (it goes into the library under that name) or **Reject** (it is deleted). The item keeps the same `guid` through approval.

A pending submission is stored in `DATA_DIR/submissions/`, outside the library, so it cannot show up in search, in `/media-files/`, or in an export until approved. Admins preview pending images with their token.

Because this endpoint is open to the internet and decodes images, it is limited:

| Control                                                          | Default | Setting                    |
| ---------------------------------------------------------------- | ------- | -------------------------- |
| Uploads per client IP per hour (failed attempts count)           | 10      | `SUBMISSIONS_PER_HOUR`     |
| Max size of a submitted file                                     | 10 MB   | `MAX_SUBMISSION_MB`        |
| Submissions allowed to wait for review (then new ones get a 503) | 200     | `MAX_PENDING_SUBMISSIONS`  |
| Decoding runs at most 2 at a time; a short queue, then 503       | –       | –                          |
| Total pixels across all frames, to stop decompression bombs      | 50 M    | –                          |
| Turn the form off entirely                                       | on      | `PUBLIC_SUBMISSIONS=false` |

There is no CAPTCHA. If spam becomes a problem, the next steps are a CAPTCHA or a signed form token on `POST /submissions`.

## Tokens

Tokens are JWTs (HS256, signed with `JWT_SECRET`). A token is only honoured while its record exists in Redis, so each can be revoked individually. Run these in `backend/` (in the production container they run from `/app/backend`, so `docker compose exec app yarn -s token:issue …`, run from `docker/`, works).

| Command                                                                          |                                                                                                                        |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `yarn -s token:issue --role user\|admin --sub <name> [--ttl 30d] [--label text]` | Prints the JWT on stdout (details go to stderr). `--ttl` accepts `90s`, `45m`, `12h`, `30d`, `2w`; omit for no expiry. |
| `yarn token:list`                                                                | Live tokens with their `jti`.                                                                                          |
| `yarn token:revoke <jti>`                                                        | Takes effect immediately.                                                                                              |

Give servers a `user` token and call the API on behalf of your users. Keep `admin` tokens for people managing the library. Wiping Redis invalidates every token.

## API

Base path `/api/v1`. Send `Authorization: Bearer <token>`. Errors are `{"error": {"code", "message"}}`.

| Method & path                                                            | Role       |                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                                           | –          | Liveness; checks Redis.                                                                                                                                                                                                                                                                                                         |
| `GET /submissions/info`                                                  | –          | `{enabled, maxBytes, packs}` for the submit form. `packs` lists the packs a submitter may suggest (never NSFW).                                                                                                                                                                                                                 |
| `POST /submissions`                                                      | –          | **Public.** Multipart: `file`, and optionally `name` (a title), `pack` (a suggestion), `description`, `terms`. Returns `201 {"status":"pending"}`. Rate limited (429) and capped (503). An unknown or NSFW pack is a 400.                                                                                                       |
| `GET /auth/me`                                                           | user       | Who the token belongs to.                                                                                                                                                                                                                                                                                                       |
| `GET /search?q=&limit=25&pos=0&packs=&exclude_packs=&include_nsfw=false` | user       | Approved items only. Ranked by name (×3), terms (×2), description; prefix and small-typo tolerant. Empty `q` lists newest first. `packs` / `exclude_packs` narrow by pack (comma list or repeated); NSFW packs only with `include_nsfw=true`. Returns `{query, results, total, next}`; pass `next` back as `pos`. `limit` ≤ 50. |
| `GET /packs`                                                             | user       | `{packs}`: every pack with `nsfw`, `count` and its metadata.                                                                                                                                                                                                                                                                    |
| `POST /packs`                                                            | admin      | `{id, name, description?, nsfw?}`. 409 if the id is taken.                                                                                                                                                                                                                                                                      |
| `PATCH /packs/:pack`                                                     | admin      | `{name?, description?, nsfw?}`. The id can't change. Takes effect on the next search.                                                                                                                                                                                                                                           |
| `DELETE /packs/:pack`                                                    | admin      | Only empty packs. The default pack can't be deleted (409).                                                                                                                                                                                                                                                                      |
| `GET /media/:guid`                                                       | user       | One approved item.                                                                                                                                                                                                                                                                                                              |
| `POST /media`                                                            | admin      | Multipart: `file`, `name`, `pack` (defaults to the default pack), `description`, `terms` (comma list or JSON array). Published immediately. 409 if the name is taken in that pack; 404 if the pack doesn't exist.                                                                                                               |
| `PATCH /media/:guid`                                                     | admin      | `{description?, terms?, pack?}`. Changing `pack` moves the item and keeps its `guid`.                                                                                                                                                                                                                                           |
| `PUT /media/:guid/file`                                                  | admin      | Multipart `file`: replace the image, keep everything else.                                                                                                                                                                                                                                                                      |
| `DELETE /media/:guid`                                                    | admin      |                                                                                                                                                                                                                                                                                                                                 |
| `GET /submissions`                                                       | admin      | The review queue, oldest first: `{submissions, total}`. Each has `suggestedPack`.                                                                                                                                                                                                                                               |
| `GET /submissions/:guid/media` · `/thumb`                                | admin      | A pending image (needs the token, so fetch it rather than using `<img src>`).                                                                                                                                                                                                                                                   |
| `POST /submissions/:guid/approve`                                        | admin      | `{name, pack?, description?, terms?}` → the published item. `pack` defaults to the suggestion, then the default pack. 409 if the name is taken in that pack (the submission stays).                                                                                                                                             |
| `DELETE /submissions/:guid`                                              | admin      | Reject: delete a pending submission.                                                                                                                                                                                                                                                                                            |
| `GET /library/export[?pack=]`                                            | admin      | Streams the whole library as a zip, or only the named packs.                                                                                                                                                                                                                                                                    |
| `POST /library/import[?overwrite=true]`                                  | admin      | Multipart `file` (zip). Returns `{imported, replaced, skipped[], packsCreated}`.                                                                                                                                                                                                                                                |
| `GET /media-files/:pack/:name.webp`                                      | **public** | An approved image. `:name.thumb.webp` is a small still. The flat `/media-files/:name.webp` form serves the default pack.                                                                                                                                                                                                        |

The admin operations that do heavy work are rate limited per token: 60 image uploads a minute (`POST /media` and `PUT /media/:guid/file` together), and 10 library imports and exports a minute (together). Over the limit is a `429` with `Retry-After`. Load many images through a library import rather than one upload each. Search and the other reads have no limit, and media files are served directly.

```bash
TOKEN=$(cd backend && yarn -s token:issue --role user --sub my-server)
curl -s "http://localhost:3000/api/v1/search?q=facepalm&limit=5" -H "Authorization: Bearer $TOKEN"
```

```jsonc
{
  "guid": "7ff308d5-4d12-42cf-b4a4-a88565377281", // stable handle on this instance
  "name": "facepalm", // unique in the library; the portable identifier
  "description": "Captain face palm",
  "terms": ["disappointed", "picard"],
  "media": {
    "url": "http://…/media-files/facepalm.webp",
    "width": 320,
    "height": 240,
    "frames": 8,
    "durationMs": 640,
    "bytes": 18800,
    "format": "webp",
  },
  "thumb": {
    "url": "http://…/media-files/facepalm.thumb.webp",
    "width": 200,
    "height": 150,
  },
  "createdAt": "…",
  "updatedAt": "…",
}
```

`width` and `height` are measured from the stored image and are the size of a single frame, so they are what to lay the image out at before it loads. `guid` is assigned by each instance when media is uploaded, approved or imported, is never exported, and is what to store if you need to refer to an item later. Media files are served with a one-day `Cache-Control` and an `ETag`.

## Moving a library between instances

On disk, the library is `DATA_DIR/media/`, one directory per pack. The export zip has exactly that layout (at the root of the archive, no wrapper folder) plus a manifest:

```
library.json                        { schema: 2, exportedAt, count }
media/<pack>/pack.json              { id, name, description, nsfw, createdAt, updatedAt }
media/<pack>/<name>.webp            the animated (or still) WebP, width capped at MEDIA_MAX_WIDTH
media/<pack>/<name>.thumb.webp      small static preview
media/<pack>/<name>.json           { name, description, terms[], width, height, frames, durationMs, bytes, sha256, … }
```

- A pack's directory name is its id. Every pack has a `pack.json`; one is generated with defaults (not NSFW) if it's missing. The default pack (`DEFAULT_PACK`, `default`) is created on startup.
- **Export**: admin UI → Import / export, or `GET /library/export`. Use `?pack=<id>` to export only some packs. Items still awaiting review are not included.
- **Import** merges into the target library, creating any packs it doesn't have, and never deletes anything. An item whose name already exists in its pack is skipped, or replaced with `?overwrite=true` (the tick-box in the UI); replaced items keep their `guid`, so references held by clients stay valid. An existing pack keeps its metadata unless `overwrite` is set. In the UI you can also drop a zip anywhere on the page.
- Import is strict: only the layout above is accepted, never extracted by entry path, with limits on entry count, size, and compression ratio. Every JSON file is validated and every image is re-read to confirm it is a real WebP. **It is all-or-nothing**: if any item is bad, nothing is imported. Zips with a single wrapper folder and macOS `__MACOSX`/`.DS_Store` junk are tolerated, and a missing thumbnail is regenerated.
- Schema 1 zips (no pack folders, `media/<name>.*` at the root) still import; their items go into the default pack.
- You can also copy files into `DATA_DIR/media/<pack>/` by hand and restart; sidecars without a `guid` get one assigned. Edit metadata the same way by changing a `media/<pack>/<name>.json`.
- **Upgrading a flat library**: move the old files from `DATA_DIR/media/` into a `default` directory, then restart. Startup skips loose files in `media/` with a warning, so they stay unindexed until they are moved:
  ```bash
  cd DATA_DIR/media && mkdir default && mv *.webp *.json default/
  ```

## Configuration

Read from the environment. For local development the backend also reads `backend/.env` ([backend/.env.example](backend/.env.example)); in production compose sets them from `docker/.env` ([docker/.env.example](docker/.env.example)). Real environment variables always override a file.

| Variable                                                                 | Default                  |                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`                                                             | – (required)             | ≥ 32 chars.                                                                                                                                                                                                                                                                         |
| `PUBLIC_BASE_URL`                                                        | `http://localhost:3000`  | Origin used in media URLs.                                                                                                                                                                                                                                                          |
| `PORT`                                                                   | `3000`                   | What the app listens on. In production it is fixed at 3000 inside the container and no host port is published.                                                                                                                                                                      |
| `TRUST_PROXY`                                                            | `false`                  | `true` to take the client address from a header set by a trusted reverse proxy, so the submission rate limit is per visitor rather than per proxy. Never turn it on when clients can reach the app directly: they could forge the header.                                           |
| `TRUST_PROXY_IPS`                                                        | –                        | Required when `TRUST_PROXY=true`. The proxy address(es) to trust: IPs or CIDRs, comma separated (`172.20.0.0/16`), or the keywords `loopback`, `linklocal`, `uniquelocal`. The header is only believed when the connection really comes from one of these. A typo fails at startup. |
| `TRUST_PROXY_HEADER`                                                     | `X-Forwarded-For`        | The header carrying the client address, e.g. `CF-Connecting-IP`. For `X-Forwarded-For` the list is read from the right, skipping trusted proxies, so addresses a client prepends itself are never used. A header that doesn't resolve to a real IP is ignored.                      |
| `REDIS_URL`                                                              | `redis://localhost:6390` | The default matches the dev compose file. The production stack defaults it to its bundled Redis (`redis://redis:6379`); set it in `docker/.env` to use an external one.                                                                                                             |
| `DATA_DIR`                                                               | `./data`                 | Relative paths resolve from `backend/`. The production stack fixes this to `/data`, a bind mount of `docker/data/app/`.                                                                                                                                                             |
| `DEFAULT_PACK`                                                           | `default`                | The pack that holds items uploaded without one. Created on startup if missing; can't be deleted.                                                                                                                                                                                    |
| `PUBLIC_SUBMISSIONS`                                                     | `true`                   | `false` turns the public form off.                                                                                                                                                                                                                                                  |
| `MAX_SUBMISSION_MB` / `SUBMISSIONS_PER_HOUR` / `MAX_PENDING_SUBMISSIONS` | `10` / `10` / `200`      | See the table above.                                                                                                                                                                                                                                                                |
| `MAX_UPLOAD_MB` / `MAX_IMPORT_MB`                                        | `25` / `1024`            | Per admin image upload / per library zip (compressed and uncompressed).                                                                                                                                                                                                             |
| `MEDIA_MAX_WIDTH` / `THUMB_WIDTH` / `WEBP_QUALITY`                       | `480` / `200` / `75`     | Larger images are scaled down, never up.                                                                                                                                                                                                                                            |
| `CORS_ORIGINS`                                                           | empty                    | Comma-separated browser origins allowed to call the API. Not needed for server-to-server use.                                                                                                                                                                                       |
| `LOG_LEVEL`                                                              | `info`                   |                                                                                                                                                                                                                                                                                     |

## Design notes

Every mutation goes through `Catalog` ([backend/src/catalog/catalog.ts](backend/src/catalog/catalog.ts)), which writes disk first, then the Redis cache, then the search index, serialised by a single library lock. The search index ([searchIndex.ts](backend/src/catalog/searchIndex.ts)) and transcoder ([transcode.ts](backend/src/catalog/transcode.ts)) sit behind small interfaces, so swapping MiniSearch for Meilisearch/RediSearch, or adding ffmpeg for mp4/webm input, doesn't touch the routes.

Known limits of this MVP: single instance only (the search index is in-process and locks are in-memory); image input only (GIF, WebP, PNG, JPEG); no media rename (delete and re-add); an export that races a delete of the same item can truncate; public submissions are limited per IP rather than per token, so a server submitting on behalf of many users shares one IP's hourly budget; the admin rate limits are counted in memory, so a restart resets them.

## License

[MIT](LICENSE)
