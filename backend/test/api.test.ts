import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT } from "jose";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEnv, makeGif, SECRET, type TestEnv } from "./helpers.js";

let env: TestEnv;
let admin: string;
let user: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeEach(async () => {
  env = await createEnv();
  admin = await env.token("admin");
  user = await env.token("user");
});
afterEach(() => env.cleanup());

const api = () => request(env.app);

async function upload(name = "facepalm", fields: Record<string, string> = {}) {
  return api()
    .post("/api/v1/media")
    .set(auth(admin))
    .field({ name, description: "a description", terms: "one, two", ...fields })
    .attach("file", await makeGif(), "x.gif");
}

describe("authentication", () => {
  it("serves healthz without a token", async () => {
    await api().get("/api/v1/healthz").expect(200, { status: "ok" });
  });

  it("requires a bearer token", async () => {
    const res = await api().get("/api/v1/search").expect(401);
    expect(res.body.error.code).toBe("unauthorized");
    expect(res.headers["www-authenticate"]).toContain("Bearer");
  });

  it("rejects garbage and tokens signed with a different secret", async () => {
    await api().get("/api/v1/search").set(auth("not.a.jwt")).expect(401);
    const forged = await new SignJWT({ role: "admin" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("evil")
      .setJti("x")
      .setIssuedAt()
      .sign(new TextEncoder().encode("some-other-secret-some-other-secret-0000"));
    await api().get("/api/v1/search").set(auth(forged)).expect(401);
  });

  it("rejects a correctly keyed token using another algorithm", async () => {
    const { token } = await env.tokens.issue({ sub: "x", role: "admin" });
    const claims = await env.jwt.verify(token);
    const hs512 = await new SignJWT({ role: "admin" })
      .setProtectedHeader({ alg: "HS512" })
      .setSubject(claims.sub)
      .setJti(claims.jti)
      .setIssuedAt()
      .sign(new TextEncoder().encode(SECRET));
    await api().get("/api/v1/search").set(auth(hs512)).expect(401);
  });

  it("rejects an expired token", async () => {
    const { record } = await env.tokens.issue({ sub: "x", role: "user" });
    const expired = await new SignJWT({ role: "user" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("x")
      .setJti(record.jti)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 100)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 50)
      .sign(new TextEncoder().encode(SECRET));
    await api().get("/api/v1/search").set(auth(expired)).expect(401);
  });

  it("rejects a revoked token and a validly signed token Redis has never heard of", async () => {
    const { token, record } = await env.tokens.issue({ sub: "x", role: "user" });
    await api().get("/api/v1/search").set(auth(token)).expect(200);
    await env.tokens.revoke(record.jti);
    const res = await api().get("/api/v1/search").set(auth(token)).expect(401);
    expect(res.body.error.message).toMatch(/revoked/);

    const stray = await env.jwt.sign({ jti: "unknown", sub: "x", role: "admin", iat: Math.floor(Date.now() / 1000) });
    await api().get("/api/v1/search").set(auth(stray)).expect(401);
  });

  it("enforces roles: users read, only admins write or review", async () => {
    const guid = "3b241101-e2bb-4255-8caf-4136c566a962";
    await api().get("/api/v1/search").set(auth(user)).expect(200);
    await api().post("/api/v1/media").set(auth(user)).expect(403);
    await api().patch(`/api/v1/media/${guid}`).set(auth(user)).send({ description: "x" }).expect(403);
    await api().delete(`/api/v1/media/${guid}`).set(auth(user)).expect(403);
    await api().get("/api/v1/library/export").set(auth(user)).expect(403);
    await api().post("/api/v1/library/import").set(auth(user)).expect(403);
    await api().get("/api/v1/submissions").set(auth(user)).expect(403);
    await api().get(`/api/v1/submissions/${guid}/media`).set(auth(user)).expect(403);
    await api().post(`/api/v1/submissions/${guid}/approve`).set(auth(user)).send({ name: "x" }).expect(403);
    await api().delete(`/api/v1/submissions/${guid}`).set(auth(user)).expect(403);
    await api().get("/api/v1/submissions").set(auth(admin)).expect(200);
  });

  it("reports who the caller is", async () => {
    const res = await api().get("/api/v1/auth/me").set(auth(user)).expect(200);
    expect(res.body).toMatchObject({ sub: "test-user", role: "user", expiresAt: null });
  });
});

describe("media API", () => {
  it("uploads, searches and fetches by guid with absolute URLs and dimensions", async () => {
    const created = await upload().then((r) => {
      expect(r.status).toBe(201);
      return r.body;
    });
    expect(created).toMatchObject({ name: "facepalm", terms: ["one", "two"], description: "a description" });
    expect(created.pack).toBe("default");
    expect(created.media).toMatchObject({ width: 64, height: 48, frames: 3, format: "webp" });
    expect(created.thumb).toMatchObject({ width: 64, height: 48 });
    expect(created.media.url).toBe("http://test.local/media-files/default/facepalm.webp");
    expect(created.thumb.url).toBe("http://test.local/media-files/default/facepalm.thumb.webp");

    const search = await api().get("/api/v1/search?q=face&limit=5").set(auth(user)).expect(200);
    expect(search.body).toMatchObject({ query: "face", total: 1, next: null });
    expect(search.body.results[0].guid).toBe(created.guid);

    const one = await api().get(`/api/v1/media/${created.guid}`).set(auth(user)).expect(200);
    expect(one.body).toEqual(created);
  });

  it("serves the media files publicly, cached for a day with an etag, and nothing else", async () => {
    const { media, thumb } = (await upload()).body;
    const res = await api().get(new URL(media.url).pathname).expect(200);
    expect(res.headers["content-type"]).toBe("image/webp");
    expect(res.headers["cache-control"]).toBe("public, max-age=86400");
    expect(res.headers["etag"]).toBeTruthy();
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    await api().get(new URL(thumb.url).pathname).expect(200);

    await api().get("/media-files/facepalm.json").expect(404);
    await api().get("/media-files/nope.webp").expect(404);
    await api().get("/media-files/..%2Fsubmissions%2Fx.webp").expect(404);
    await api().get("/media-files/%2e%2e%2f.env").expect(404);
  });

  it("edits metadata, replaces the file, and deletes", async () => {
    const { guid, media } = (await upload()).body;
    const patched = await api()
      .patch(`/api/v1/media/${guid}`)
      .set(auth(admin))
      .send({ terms: ["Fresh", "Terms"], description: "edited" })
      .expect(200);
    expect(patched.body).toMatchObject({ guid, terms: ["fresh", "terms"], description: "edited" });

    const replaced = await api()
      .put(`/api/v1/media/${guid}/file`)
      .set(auth(admin))
      .attach("file", await makeGif({ frames: 5 }), "y.gif")
      .expect(200);
    expect(replaced.body.media.frames).toBe(5);
    expect(replaced.body.media.url).toBe(media.url);
    expect(replaced.body.terms).toEqual(["fresh", "terms"]);

    await api().delete(`/api/v1/media/${guid}`).set(auth(admin)).expect(204);
    await api().get(`/api/v1/media/${guid}`).set(auth(user)).expect(404);
  });

  it("validates input", async () => {
    expect((await upload("Bad Name")).status).toBe(400);
    expect((await upload("facepalm")).status).toBe(201);
    expect((await upload("facepalm")).status).toBe(409);

    await api().post("/api/v1/media").set(auth(admin)).field({ name: "nofile" }).expect(400);
    const notImage = await api()
      .post("/api/v1/media")
      .set(auth(admin))
      .field({ name: "text" })
      .attach("file", Buffer.from("hello"), "x.gif");
    expect(notImage.status).toBe(415);

    await api().get("/api/v1/media/not-a-guid").set(auth(user)).expect(400);
    await api().get("/api/v1/search?limit=500").set(auth(user)).expect(400);
    await api().patch("/api/v1/media/3b241101-e2bb-4255-8caf-4136c566a962").set(auth(admin)).send({}).expect(400);
  });

  it("rejects uploads over the size limit", async () => {
    const small = await createEnv({ env: { MAX_UPLOAD_MB: "0.001" } });
    try {
      const res = await request(small.app)
        .post("/api/v1/media")
        .set(auth(await small.token("admin")))
        .field({ name: "big" })
        .attach("file", await makeGif({ width: 200, height: 200, frames: 6 }), "big.gif");
      expect(res.status).toBe(413);
    } finally {
      await small.cleanup();
    }
  });

  it("returns JSON 404s for unknown API routes", async () => {
    const res = await api().get("/api/v1/nothing").set(auth(user)).expect(404);
    expect(res.body.error.code).toBe("not_found");
  });

  it("leaves no temp uploads behind", async () => {
    await upload();
    await upload("bad name");
    expect(await readdir(env.store.uploadsDir)).toEqual([]);
  });
});

describe("admin rate limits (per token)", () => {
  it("allows 60 uploads a minute per token, then answers 429 in the usual error shape", async () => {
    // No file attached: each one fails validation after the limiter has counted it, which is quick.
    for (let i = 0; i < 60; i++) await api().post("/api/v1/media").set(auth(admin)).expect(400);
    const res = await api().post("/api/v1/media").set(auth(admin)).expect(429);
    expect(res.body.error.code).toBe("rate_limited");
    expect(res.headers["retry-after"]).toBeDefined();
    expect(res.headers["ratelimit"]).toBeDefined();
    // Replacing a file shares the budget; another token has its own.
    await api().put("/api/v1/media/3b241101-e2bb-4255-8caf-4136c566a962/file").set(auth(admin)).expect(429);
    await api()
      .post("/api/v1/media")
      .set(auth(await env.token("admin")))
      .expect(400);
  });

  it("allows 10 library imports and exports a minute per token, together", async () => {
    for (let i = 0; i < 9; i++) await api().get("/api/v1/library/export").set(auth(admin)).expect(200);
    await api().post("/api/v1/library/import").set(auth(admin)).expect(400); // the 10th: no file
    const res = await api().get("/api/v1/library/export").set(auth(admin)).expect(429);
    expect(res.body.error.code).toBe("rate_limited");
  });

  it("doesn't count requests the role check refuses", async () => {
    for (let i = 0; i < 12; i++) await api().get("/api/v1/library/export").set(auth(user)).expect(403);
    await api().get("/api/v1/library/export").set(auth(admin)).expect(200);
  });
});

describe("bundled admin UI", () => {
  it("serves index.html from memory for app paths, never for API or media paths", async () => {
    const ui = await mkdtemp(join(tmpdir(), "gifgooder-ui-"));
    await writeFile(join(ui, "index.html"), "<!doctype html><title>gifgooder-test-ui</title>");
    const withUi = await createEnv({ env: { FRONTEND_DIR: ui } });
    try {
      await rm(join(ui, "index.html")); // read at startup, so serving doesn't need the file any more
      const page = await request(withUi.app).get("/admin/review").expect(200);
      expect(page.headers["content-type"]).toMatch(/^text\/html/);
      expect(page.headers["cache-control"]).toBe("no-cache");
      expect(page.text).toContain("gifgooder-test-ui");
      const apiRes = await request(withUi.app).get("/api/v1/nothing").expect(401);
      expect(apiRes.body.error.code).toBe("unauthorized");
      await request(withUi.app).get("/media-files/default/nothing.webp").expect(404);
    } finally {
      await withUi.cleanup();
      await rm(ui, { recursive: true, force: true });
    }
  });
});
