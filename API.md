# gifgooder API

The short version: get a token, list or search for GIFs, fetch an item, load its image.

Base URL: `https://gif.example.com` (locally `http://localhost:3000`). All API paths start with `/api/v1`.

## 1. Get a token

Tokens are issued by an admin on the server; there is no sign-up endpoint. A `user` token is enough for everything below.

```bash
cd backend
yarn -s token:issue --role user --sub my-app --ttl 90d
# in production: docker compose exec app yarn -s token:issue --role user --sub my-app
```

It prints the token on stdout. Keep it server-side and send it on every API request:

```
Authorization: Bearer <token>
```

Check that it works:

```bash
export GIF_URL=https://gif.example.com
export TOKEN=<token>

curl -s "$GIF_URL/api/v1/auth/me" -H "Authorization: Bearer $TOKEN"
# {"sub":"my-app","role":"user","jti":"…","expiresAt":"2027-01-24T…"}
```

## 2. List and search

`GET /api/v1/search`

| Query           | Default | Notes                                                                                         |
| --------------- | ------- | --------------------------------------------------------------------------------------------- |
| `q`             | empty   | Search text. Empty lists everything, newest first.                                            |
| `limit`         | `25`    | 1 to 50.                                                                                      |
| `pos`           | `0`     | Offset. Pass the `next` value from the previous page.                                         |
| `packs`         | all sfw | Only these packs. Repeat the parameter or comma separate: `packs=memes,reactions`.            |
| `exclude_packs` | none    | Never these packs. Same format as `packs`.                                                    |
| `include_nsfw`  | `false` | `true` to include NSFW packs. Without it they are never returned, even when named in `packs`. |

```bash
# list the newest 10
curl -s "$GIF_URL/api/v1/search?limit=10" -H "Authorization: Bearer $TOKEN"

# search
curl -s "$GIF_URL/api/v1/search?q=facepalm&limit=5" -H "Authorization: Bearer $TOKEN"
```

```jsonc
{
  "query": "facepalm",
  "results": [/* media items, see below */],
  "total": 42, // all matches, not just this page
  "next": "5", // pass as ?pos=5 for the next page; null on the last page
}
```

To walk the whole library, repeat the request with `pos=<next>` until `next` is `null`.

## Packs

Every item belongs to a pack, which says where it came from or what kind of reaction it is. `GET /api/v1/packs` lists them with their item counts and whether they are NSFW:

```bash
curl -s "$GIF_URL/api/v1/packs" -H "Authorization: Bearer $TOKEN"
# {"packs":[{"id":"reactions","name":"Reactions","description":"","nsfw":false,"count":412,…}, …]}
```

Search covers every pack except NSFW ones. Use `packs`, `exclude_packs` and `include_nsfw` to narrow or widen it. Omitting them gives everything that is safe for work. NSFW packs are only returned with `include_nsfw=true`.

## 3. Get one item

`GET /api/v1/media/:guid`, where `guid` comes from a search result. It returns one media item (`404` if it doesn't exist).

```bash
curl -s "$GIF_URL/api/v1/media/7ff308d5-4d12-42cf-b4a4-a88565377281" -H "Authorization: Bearer $TOKEN"
```

```jsonc
{
  "guid": "7ff308d5-4d12-42cf-b4a4-a88565377281", // store this to refer back to the item
  "name": "facepalm", // unique within its pack, lowercase slug
  "pack": "reactions", // the pack it belongs to
  "description": "Captain face palm",
  "terms": ["disappointed", "picard"],
  "media": {
    "url": "https://gif.example.com/media-files/reactions/facepalm.webp",
    "width": 320, // size of a single frame
    "height": 240,
    "frames": 8,
    "durationMs": 640,
    "bytes": 18800,
    "format": "webp",
  },
  "thumb": {
    "url": "https://gif.example.com/media-files/reactions/facepalm.thumb.webp",
    "width": 200,
    "height": 150,
  },
  "createdAt": "2026-10-01T00:00:00.000Z",
  "updatedAt": "2026-10-01T00:00:00.000Z",
}
```

## 4. Get the media

The image URLs in `media.url` and `thumb.url` are **public**: no token needed, so they work directly in `<img src>` or `curl`.

```html
<img src="https://gif.example.com/media-files/reactions/facepalm.webp" width="320" height="240" />
```

```bash
curl -s -o facepalm.webp "$(curl -s "$GIF_URL/api/v1/media/$GUID" -H "Authorization: Bearer $TOKEN" | jq -r .media.url)"
```

- `media.url` is the animated WebP. `thumb.url` is a small still of it.
- Files are cached for a day and revalidated with an `ETag` after that, so you can cache them on your side too.
- Set the `<img>` size from `width` and `height` to avoid layout jumps while it loads.
- Use the URLs the API returns rather than building them. URLs from before packs existed (`/media-files/facepalm.webp`) still work for items in the default pack.
- Files are public by URL. The NSFW flag keeps a pack out of search, not out of reach for anyone who already has its URL.

## Errors

Failures return JSON in this shape:

```json
{ "error": { "code": "unauthorized", "message": "Missing or invalid token" } }
```

| Status | Code              | Meaning                                                            |
| ------ | ----------------- | ------------------------------------------------------------------ |
| 400    | `invalid_request` | Bad query or body, e.g. `limit=500` or a `guid` that isn't a UUID. |
| 401    | `unauthorized`    | No token, or it is invalid, expired or revoked.                    |
| 403    | `forbidden`       | The token's role is too low (the endpoint needs `admin`).          |
| 404    | `not_found`       | No such item or route.                                             |
| 503    | `unavailable`     | The token store (Redis) is down. Retry shortly.                    |

Everything else (uploading, editing, review queue, import/export) is admin-only and listed in the [README](README.md#api).
