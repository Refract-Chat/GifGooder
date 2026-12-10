import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEnv, makeGif, type TestEnv } from "./helpers.js";

let env: TestEnv;
let admin: string;
let user: string;
const api = () => request(env.app);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

interface Found {
  results: { pack: string; name: string }[];
  total: number;
  next: string | null;
}

async function search(query: string): Promise<Found> {
  const res = await api().get(`/api/v1/search?${query}`).set(auth(user)).expect(200);
  return res.body;
}

async function addMedia(pack: string | undefined, name: string) {
  const req = api()
    .post("/api/v1/media")
    .set(auth(admin))
    .field("name", name)
    .attach("file", await makeGif(), `${name}.gif`);
  if (pack) req.field("pack", pack);
  return (await req.expect(201)).body as { guid: string; pack: string; name: string; media: { url: string } };
}

/** Exports the library (or some packs of it) as a zip buffer. */
async function exportZip(query = ""): Promise<Buffer> {
  const res = await api()
    .get(`/api/v1/library/export${query}`)
    .set(auth(admin))
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    })
    .expect(200);
  return res.body as Buffer;
}

beforeEach(async () => {
  env = await createEnv({ env: { SUBMISSIONS_PER_HOUR: "100" } });
  admin = await env.token("admin");
  user = await env.token("user");
  await api().post("/api/v1/packs").set(auth(admin)).send({ id: "spicy", name: "Spicy", nsfw: true }).expect(201);
  await api().post("/api/v1/packs").set(auth(admin)).send({ id: "memes", name: "Memes" }).expect(201);
  // The same name in two packs is fine: names are unique within a pack.
  await addMedia("memes", "cat-typing");
  await addMedia("spicy", "cat-typing");
  await addMedia(undefined, "lonely"); // no pack given: lands in the default pack
});

afterEach(async () => {
  await env.cleanup();
});

describe("search and packs", () => {
  it("leaves NSFW packs out unless asked for", async () => {
    const found = await search("q=cat");
    expect(found.results.map((r) => r.pack)).toEqual(["memes"]);
    expect(found.total).toBe(1);
  });

  it("includes NSFW packs with include_nsfw", async () => {
    const found = await search("q=cat&include_nsfw=true");
    expect(found.results.map((r) => r.pack).sort()).toEqual(["memes", "spicy"]);
    expect(found.total).toBe(2);
  });

  it("does not let naming an NSFW pack in packs= bypass the gate", async () => {
    expect((await search("q=cat&packs=spicy")).total).toBe(0);
    expect((await search("q=cat&packs=spicy&include_nsfw=1")).results.map((r) => r.pack)).toEqual(["spicy"]);
  });

  it("limits results to the packs listed in packs=, repeated or comma separated", async () => {
    const include = "&include_nsfw=true";
    expect((await search(`q=cat${include}&packs=memes`)).results.map((r) => r.pack)).toEqual(["memes"]);
    expect((await search(`q=cat${include}&packs=memes,default`)).results.map((r) => r.pack)).toEqual(["memes"]);
    expect((await search(`q=cat${include}&packs=memes&packs=spicy`)).total).toBe(2);
  });

  it("removes the packs listed in exclude_packs", async () => {
    const all = await search("include_nsfw=true");
    expect(all.total).toBe(3);
    const found = await search("include_nsfw=true&exclude_packs=memes");
    expect(found.results.map((r) => r.pack).sort()).toEqual(["default", "spicy"]);
    expect((await search("include_nsfw=true&exclude_packs=memes,default")).results.map((r) => r.pack)).toEqual(["spicy"]);
  });

  it("matches nothing for a pack id that does not exist", async () => {
    expect((await search("packs=nope")).total).toBe(0);
  });

  it("counts total and next over what is visible, not over what is stored", async () => {
    const sfw = await search("limit=1");
    expect(sfw.total).toBe(2);
    expect(sfw.next).toBe("1");
    const everything = await search("limit=1&include_nsfw=true");
    expect(everything.total).toBe(3);
    expect(everything.next).toBe("1");
  });

  it("rejects an include_nsfw value it does not understand", async () => {
    await api().get("/api/v1/search?include_nsfw=yes").set(auth(user)).expect(400);
  });

  it("includes the pack on every item", async () => {
    const found = await search("q=lonely");
    expect(found.results[0]).toMatchObject({ pack: "default" });
  });
});

describe("pack management", () => {
  it("lists packs with their counts and NSFW flag to any user", async () => {
    const res = await api().get("/api/v1/packs").set(auth(user)).expect(200);
    const byId = Object.fromEntries(res.body.packs.map((p: { id: string }) => [p.id, p]));
    expect(byId.spicy).toMatchObject({ nsfw: true, count: 1 });
    expect(byId.memes).toMatchObject({ nsfw: false, count: 1 });
    expect(byId.default).toMatchObject({ count: 1 });
  });

  it("only admins create, edit and delete packs", async () => {
    await api().post("/api/v1/packs").set(auth(user)).send({ id: "x", name: "X" }).expect(403);
    await api().patch("/api/v1/packs/memes").set(auth(user)).send({ name: "X" }).expect(403);
    await api().delete("/api/v1/packs/memes").set(auth(user)).expect(403);
  });

  it("refuses a duplicate pack id", async () => {
    await api().post("/api/v1/packs").set(auth(admin)).send({ id: "memes", name: "Again" }).expect(409);
  });

  it("takes effect on the next search when a pack becomes NSFW", async () => {
    expect((await search("q=cat")).total).toBe(1);
    await api().patch("/api/v1/packs/memes").set(auth(admin)).send({ nsfw: true }).expect(200);
    expect((await search("q=cat")).total).toBe(0);
  });

  it("deletes only empty packs, and never the default pack", async () => {
    await api().delete("/api/v1/packs/memes").set(auth(admin)).expect(409);
    await api().delete("/api/v1/packs/default").set(auth(admin)).expect(409);
    await api().post("/api/v1/packs").set(auth(admin)).send({ id: "empty", name: "Empty" }).expect(201);
    await api().delete("/api/v1/packs/empty").set(auth(admin)).expect(204);
    await api()
      .get("/api/v1/packs")
      .set(auth(user))
      .expect(200)
      .expect((r) => {
        expect(r.body.packs.map((p: { id: string }) => p.id)).not.toContain("empty");
      });
  });

  it("answers 404 for a pack that does not exist", async () => {
    await api().patch("/api/v1/packs/nope").set(auth(admin)).send({ name: "x" }).expect(404);
  });

  it("keeps packs and their NSFW flags across a restart", async () => {
    const again = await createEnv({ dir: env.dir, env: { SUBMISSIONS_PER_HOUR: "100" } });
    try {
      const res = await request(again.app)
        .get("/api/v1/packs")
        .set(auth(await again.token("user")))
        .expect(200);
      expect(res.body.packs.find((p: { id: string }) => p.id === "spicy")).toMatchObject({ nsfw: true, count: 1 });
    } finally {
      again.redis.disconnect();
    }
  });
});

describe("media in packs", () => {
  it("puts uploads in the named pack, and the default pack when none is named", async () => {
    expect((await addMedia("memes", "second")).pack).toBe("memes");
    expect((await addMedia(undefined, "third")).pack).toBe("default");
  });

  it("refuses an upload into a pack that does not exist", async () => {
    await api()
      .post("/api/v1/media")
      .set(auth(admin))
      .field("name", "x")
      .field("pack", "nope")
      .attach("file", await makeGif(), "x.gif")
      .expect(404);
  });

  it("allows a name in several packs but not twice in one", async () => {
    await api()
      .post("/api/v1/media")
      .set(auth(admin))
      .field("name", "cat-typing")
      .field("pack", "memes")
      .attach("file", await makeGif(), "x.gif")
      .expect(409);
  });

  it("serves files from the pack directory, and keeps the old flat URL working for the default pack", async () => {
    const item = await addMedia("memes", "fresh");
    expect(item.media.url).toBe("http://test.local/media-files/memes/fresh.webp");
    await api().get("/media-files/memes/fresh.webp").expect(200);
    await api().get("/media-files/memes/fresh.thumb.webp").expect(200);
    await api().get("/media-files/memes/nope.webp").expect(404);
    await api().get("/media-files/default/lonely.webp").expect(200);
    await api().get("/media-files/lonely.webp").expect(200);
    await api().get("/media-files/memes/..%2Fdefault%2Flonely.webp").expect(404);
  });

  it("moves an item to another pack and keeps its guid and image", async () => {
    const { guid } = await addMedia(undefined, "roamer");
    const moved = await api().patch(`/api/v1/media/${guid}`).set(auth(admin)).send({ pack: "memes" }).expect(200);
    expect(moved.body).toMatchObject({ guid, pack: "memes", media: { url: "http://test.local/media-files/memes/roamer.webp" } });
    await api().get("/media-files/memes/roamer.webp").expect(200);
    await api().get("/media-files/default/roamer.webp").expect(404);
    expect(await env.store.mediaExists("default", "roamer")).toBe(false);
    expect((await api().get(`/api/v1/media/${guid}`).set(auth(user)).expect(200)).body.pack).toBe("memes");
  });

  it("refuses a move that would clash with a name in the target pack, or targets a missing pack", async () => {
    const { guid } = await addMedia(undefined, "cat-typing");
    await api().patch(`/api/v1/media/${guid}`).set(auth(admin)).send({ pack: "memes" }).expect(409);
    await api().patch(`/api/v1/media/${guid}`).set(auth(admin)).send({ pack: "nope" }).expect(404);
  });
});

describe("submissions with packs", () => {
  async function submit(fields: Record<string, string>, status = 201) {
    const req = api()
      .post("/api/v1/submissions")
      .attach("file", await makeGif(), "upload.gif");
    for (const [k, v] of Object.entries(fields)) req.field(k, v);
    return req.expect(status);
  }

  it("lists only sfw packs to the submit form", async () => {
    const res = await api().get("/api/v1/submissions/info").expect(200);
    expect(res.body.packs.map((p: { id: string }) => p.id).sort()).toEqual(["default", "memes"]);
  });

  it("keeps a suggested pack until approval, which can change it", async () => {
    await submit({ name: "pending-one", pack: "memes" }, 201);
    const queue = await api().get("/api/v1/submissions").set(auth(admin)).expect(200);
    const guid = queue.body.submissions[0].guid as string;
    expect(queue.body.submissions[0].suggestedPack).toBe("memes");

    const approved = await api().post(`/api/v1/submissions/${guid}/approve`).set(auth(admin)).send({ name: "pending-one" }).expect(200);
    expect(approved.body).toMatchObject({ guid, pack: "memes" });

    await submit({ name: "pending-two", pack: "memes" }, 201);
    const second = (await api().get("/api/v1/submissions").set(auth(admin))).body.submissions.find(
      (s: { suggestedName: string }) => s.suggestedName === "pending-two",
    );
    const moved = await api()
      .post(`/api/v1/submissions/${second.guid}/approve`)
      .set(auth(admin))
      .send({ name: "pending-two", pack: "default" })
      .expect(200);
    expect(moved.body.pack).toBe("default");
  });

  it("refuses NSFW and unknown packs the same way, so the form cannot reveal which NSFW packs exist", async () => {
    const nsfw = await submit({ name: "a", pack: "spicy" }, 400);
    const missing = await submit({ name: "a", pack: "nope" }, 400);
    expect(nsfw.body.error.code).toBe(missing.body.error.code);
    expect(nsfw.body.error.message).toMatch(/is not open to submissions$/);
    expect(missing.body.error.message).toMatch(/is not open to submissions$/);
  });

  it("does not put anything into the library before approval, even with a pack suggested", async () => {
    await submit({ name: "quiet", pack: "memes" }, 201);
    expect((await search("q=quiet&include_nsfw=true")).total).toBe(0);
  });
});

describe("export and import of packs", () => {
  it("exports only the requested packs, and re-imports them with their NSFW flag", async () => {
    const zip = await exportZip("?pack=spicy");
    const other = await createEnv({ env: { SUBMISSIONS_PER_HOUR: "100" } });
    try {
      const adminOther = await other.token("admin");
      const res = await request(other.app)
        .post("/api/v1/library/import")
        .set(auth(adminOther))
        .attach("file", zip, "spicy.zip")
        .expect(201);
      expect(res.body).toMatchObject({ imported: 1, packsCreated: 1 });
      const packs = (await request(other.app).get("/api/v1/packs").set(auth(adminOther)).expect(200)).body.packs;
      const ids = packs.map((p: { id: string }) => p.id);
      expect(ids).toContain("spicy");
      expect(ids).not.toContain("memes");
      expect(packs.find((p: { id: string }) => p.id === "spicy")).toMatchObject({ nsfw: true, count: 1 });
    } finally {
      await other.cleanup();
    }
  });

  it("round-trips a pack that holds no items", async () => {
    await api().post("/api/v1/packs").set(auth(admin)).send({ id: "empty", name: "Empty", nsfw: true }).expect(201);
    const zip = await exportZip();
    const other = await createEnv({ env: { SUBMISSIONS_PER_HOUR: "100" } });
    try {
      await request(other.app)
        .post("/api/v1/library/import")
        .set(auth(await other.token("admin")))
        .attach("file", zip, "all.zip")
        .expect(201);
      const packs = (
        await request(other.app)
          .get("/api/v1/packs")
          .set(auth(await other.token("user")))
          .expect(200)
      ).body.packs;
      expect(packs.find((p: { id: string }) => p.id === "empty")).toMatchObject({ name: "Empty", nsfw: true, count: 0 });
    } finally {
      await other.cleanup();
    }
  });
});

describe("load from disk", () => {
  it("skips loose files sitting directly in media/ and reports them", async () => {
    await writeFile(join(env.store.mediaDir, "loose.json"), "{}");
    const report = await env.catalog.load();
    expect(report.skipped).toBeGreaterThan(0);
    expect(report.media).toBe(3);
  });

  it("gives a pack directory without pack.json one with defaults", async () => {
    await rm(join(env.store.mediaDir, "memes", "pack.json"));
    await env.catalog.load();
    const info = JSON.parse(await readFile(join(env.store.mediaDir, "memes", "pack.json"), "utf8"));
    expect(info).toMatchObject({ id: "memes", name: "memes", nsfw: false });
  });

  it("leaves an unreadable pack.json alone, and does not load its items", async () => {
    await writeFile(join(env.store.mediaDir, "memes", "pack.json"), "{ broken");
    await env.catalog.load();
    expect(await readFile(join(env.store.mediaDir, "memes", "pack.json"), "utf8")).toBe("{ broken");
    expect((await search("q=cat&include_nsfw=true")).results.map((r) => r.pack)).toEqual(["spicy"]);
  });

  it('refuses an item named "pack", which is reserved for pack.json', async () => {
    await api()
      .post("/api/v1/media")
      .set(auth(admin))
      .field("name", "pack")
      .attach("file", await makeGif(), "x.gif")
      .expect(400);
  });
});
