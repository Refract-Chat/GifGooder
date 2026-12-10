import { readdir } from "node:fs/promises";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEnv, makeGif, type TestEnv } from "./helpers.js";

let env: TestEnv;
let admin: string;
let user: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function boot(opts: Record<string, string> = {}) {
  env = await createEnv({ env: opts });
  admin = await env.token("admin");
  user = await env.token("user");
}
beforeEach(() => boot());
afterEach(() => env.cleanup());

const api = () => request(env.app);

/** An anonymous visitor submitting through the public form. */
async function submit(fields: Record<string, string> = {}, headers: Record<string, string> = {}) {
  return api()
    .post("/api/v1/submissions")
    .set(headers)
    .field({ name: "Surprised Pikachu", description: "shocked face", terms: "shocked, surprise", ...fields })
    .attach("file", await makeGif({ frames: 3 }), "pika.gif");
}

const pending = async () =>
  (await api().get("/api/v1/submissions").set(auth(admin)).expect(200)).body.submissions as {
    guid: string;
    suggestedName: string;
    terms: string[];
    width: number;
    height: number;
  }[];

describe("public submission", () => {
  it("tells the form whether submissions are open and how big a file may be", async () => {
    const res = await api().get("/api/v1/submissions/info").expect(200);
    expect(res.body).toEqual({ enabled: true, maxBytes: 10 * 1024 * 1024, packs: [{ id: "default", name: "Default" }] });
  });

  it('accepts an upload with no credentials and says nothing more than "pending"', async () => {
    const res = await submit();
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ status: "pending" });
  });

  it("keeps it invisible to everyone until approved", async () => {
    await submit();
    const [sub] = await pending();
    expect(sub).toMatchObject({ suggestedName: "surprised-pikachu", terms: ["shocked", "surprise"], width: 64, height: 48 });

    expect((await api().get("/api/v1/search?q=pikachu").set(auth(user)).expect(200)).body.total).toBe(0);
    expect((await api().get("/api/v1/search").set(auth(admin)).expect(200)).body.total).toBe(0);
    await api().get(`/api/v1/media/${sub!.guid}`).set(auth(admin)).expect(404);
    await api().get("/media-files/surprised-pikachu.webp").expect(404);
    await api().get("/media-files/surprised-pikachu.thumb.webp").expect(404);
    await api().get(`/media-files/${sub!.guid}.webp`).expect(404);
  });

  it("rejects bad uploads without leaving files behind", async () => {
    await api().post("/api/v1/submissions").field({ name: "x" }).expect(400);
    const notImage = await api().post("/api/v1/submissions").attach("file", Buffer.from("hello"), "x.gif");
    expect(notImage.status).toBe(415);
    expect(
      (
        await api()
          .post("/api/v1/submissions")
          .field({ terms: "a".repeat(5000) })
          .attach("file", await makeGif(), "a.gif")
      ).status,
    ).toBe(400);
    expect(await pending()).toHaveLength(0);
    expect(await readdir(env.store.uploadsDir)).toEqual([]);
  });

  it("has a smaller size limit than admin uploads", async () => {
    await env.cleanup();
    await boot({ MAX_SUBMISSION_MB: "0.001" });
    const res = await api()
      .post("/api/v1/submissions")
      .attach("file", await makeGif({ width: 200, height: 200, frames: 6 }), "big.gif");
    expect(res.status).toBe(413);
    expect(await readdir(env.store.uploadsDir)).toEqual([]);
  });

  it("can be switched off", async () => {
    await env.cleanup();
    await boot({ PUBLIC_SUBMISSIONS: "false" });
    expect((await api().get("/api/v1/submissions/info")).body.enabled).toBe(false);
    const res = await submit();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("submissions_disabled");
  });

  it("stops accepting once too many are waiting", async () => {
    await env.cleanup();
    await boot({ MAX_PENDING_SUBMISSIONS: "2", SUBMISSIONS_PER_HOUR: "100" });
    await submit().then((r) => expect(r.status).toBe(201));
    await submit().then((r) => expect(r.status).toBe(201));
    const res = await submit();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("submissions_full");
  });
});

describe("abuse limits", () => {
  beforeEach(async () => {
    await env.cleanup();
    await boot({ SUBMISSIONS_PER_HOUR: "3" });
  });

  it("rate limits per client, counting failed attempts too", async () => {
    expect((await submit()).status).toBe(201);
    expect((await api().post("/api/v1/submissions").attach("file", Buffer.from("junk"), "x.gif")).status).toBe(415);
    expect((await submit({ name: "again" })).status).toBe(201);
    const limited = await submit({ name: "one more" });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("rate_limited");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(await pending()).toHaveLength(2);
  });

  it("refuses before reading the upload, so a throttled client cannot make us decode", async () => {
    for (let i = 0; i < 3; i++) await submit();
    const before = (await pending()).length;
    expect((await submit()).status).toBe(429);
    expect(await pending()).toHaveLength(before);
    expect(await readdir(env.store.uploadsDir)).toEqual([]);
  });

  it("ignores X-Forwarded-For unless TRUST_PROXY is set (it is spoofable)", async () => {
    for (let i = 0; i < 3; i++) expect((await submit({}, { "X-Forwarded-For": `203.0.113.${i}` })).status).toBe(201);
    expect((await submit({}, { "X-Forwarded-For": "203.0.113.99" })).status).toBe(429);
  });

  it("with a trusted proxy, gives each real client its own budget", async () => {
    await env.cleanup();
    // supertest connects from loopback, so loopback plays the part of the proxy
    await boot({ SUBMISSIONS_PER_HOUR: "2", TRUST_PROXY: "true", TRUST_PROXY_IPS: "loopback" });
    const from = (ip: string) => submit({}, { "X-Forwarded-For": ip });
    expect((await from("198.51.100.1")).status).toBe(201);
    expect((await from("198.51.100.1")).status).toBe(201);
    expect((await from("198.51.100.1")).status).toBe(429);
    expect((await from("198.51.100.2")).status).toBe(201); // someone else is unaffected
  });

  it("does not believe the header when the peer is not one of the trusted proxies", async () => {
    await env.cleanup();
    await boot({ SUBMISSIONS_PER_HOUR: "2", TRUST_PROXY: "true", TRUST_PROXY_IPS: "10.99.0.0/16" });
    for (let i = 0; i < 2; i++) expect((await submit({}, { "X-Forwarded-For": `198.51.100.${i}` })).status).toBe(201);
    expect((await submit({}, { "X-Forwarded-For": "198.51.100.77" })).status).toBe(429); // same socket peer, same budget
  });

  it("reads the configured header instead of X-Forwarded-For", async () => {
    await env.cleanup();
    await boot({ SUBMISSIONS_PER_HOUR: "1", TRUST_PROXY: "true", TRUST_PROXY_IPS: "loopback", TRUST_PROXY_HEADER: "CF-Connecting-IP" });
    expect((await submit({}, { "CF-Connecting-IP": "198.51.100.1" })).status).toBe(201);
    expect((await submit({}, { "CF-Connecting-IP": "198.51.100.1" })).status).toBe(429);
    expect((await submit({}, { "CF-Connecting-IP": "198.51.100.2" })).status).toBe(201);
    // the default header is now just noise a client could send, and must not matter
    expect((await submit({}, { "CF-Connecting-IP": "198.51.100.1", "X-Forwarded-For": "203.0.113.9" })).status).toBe(429);
  });
});

describe("what an anonymous visitor cannot do", () => {
  it("anything else at all", async () => {
    const guid = "3b241101-e2bb-4255-8caf-4136c566a962";
    await submit();
    const [sub] = await pending();
    const attempts = [
      api().get("/api/v1/search"),
      api().get(`/api/v1/media/${guid}`),
      api()
        .post("/api/v1/media")
        .field({ name: "x" })
        .attach("file", await makeGif(), "x.gif"),
      api().patch(`/api/v1/media/${guid}`).send({ description: "x" }),
      api()
        .put(`/api/v1/media/${guid}/file`)
        .attach("file", await makeGif(), "x.gif"),
      api().delete(`/api/v1/media/${guid}`),
      api().get("/api/v1/submissions"),
      api().get(`/api/v1/submissions/${sub!.guid}/media`),
      api().get(`/api/v1/submissions/${sub!.guid}/thumb`),
      api().post(`/api/v1/submissions/${sub!.guid}/approve`).send({ name: "mine" }),
      api().delete(`/api/v1/submissions/${sub!.guid}`),
      api().get("/api/v1/library/export"),
      api().post("/api/v1/library/import").attach("file", Buffer.from("x"), "x.zip"),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status).toBe(401);
    expect(await pending()).toHaveLength(1); // nothing happened
  });
});

describe("review (admin)", () => {
  it("previews pending images with a token only", async () => {
    await submit();
    const [sub] = await pending();
    const res = await api().get(`/api/v1/submissions/${sub!.guid}/media`).set(auth(admin)).expect(200);
    expect(res.headers["content-type"]).toBe("image/webp");
    expect(res.headers["cache-control"]).toContain("private");
    await api().get(`/api/v1/submissions/${sub!.guid}/thumb`).set(auth(admin)).expect(200);
    await api().get("/api/v1/submissions/3b241101-e2bb-4255-8caf-4136c566a962/media").set(auth(admin)).expect(404);
    await api().get("/api/v1/submissions/not-a-guid/media").set(auth(admin)).expect(400);
  });

  it("approving publishes under the reviewer's name and metadata, with the same guid", async () => {
    await submit({ name: "garbage name" });
    const [sub] = await pending();
    const res = await api()
      .post(`/api/v1/submissions/${sub!.guid}/approve`)
      .set(auth(admin))
      .send({ name: "surprised-pikachu", description: "Surprised Pikachu", terms: ["Shocked", "meme"] })
      .expect(200);
    expect(res.body).toMatchObject({
      guid: sub!.guid,
      name: "surprised-pikachu",
      description: "Surprised Pikachu",
      terms: ["shocked", "meme"],
      media: { width: 64, height: 48, frames: 3 },
    });

    expect(await pending()).toHaveLength(0);
    const found = await api().get("/api/v1/search?q=meme").set(auth(user)).expect(200);
    expect(found.body.results.map((r: { guid: string }) => r.guid)).toEqual([sub!.guid]);
    await api().get("/media-files/surprised-pikachu.webp").expect(200); // public now
    await api().get("/media-files/surprised-pikachu.thumb.webp").expect(200);
  });

  it("refuses a taken or invalid name and keeps the submission to be fixed", async () => {
    await api()
      .post("/api/v1/media")
      .set(auth(admin))
      .field({ name: "taken" })
      .attach("file", await makeGif(), "x.gif")
      .expect(201);
    await submit();
    const [sub] = await pending();
    const approve = (body: object) => api().post(`/api/v1/submissions/${sub!.guid}/approve`).set(auth(admin)).send(body);

    expect((await approve({ name: "taken" })).status).toBe(409);
    expect((await approve({ name: "Not A Slug" })).status).toBe(400);
    expect((await approve({})).status).toBe(400);
    expect(await pending()).toHaveLength(1);
    expect((await approve({ name: "free-now" })).status).toBe(200);
  });

  it("rejecting removes it for good", async () => {
    await submit();
    const [sub] = await pending();
    await api().delete(`/api/v1/submissions/${sub!.guid}`).set(auth(admin)).expect(204);
    expect(await pending()).toHaveLength(0);
    await api().delete(`/api/v1/submissions/${sub!.guid}`).set(auth(admin)).expect(404);
    await api().get(`/api/v1/submissions/${sub!.guid}/media`).set(auth(admin)).expect(404);
    expect(await readdir(env.store.submissionsDir)).toEqual([]);
  });

  it("lists oldest first", async () => {
    await submit({ name: "first" });
    await submit({ name: "second" });
    expect((await pending()).map((s) => s.suggestedName)).toEqual(["first", "second"]);
  });
});
