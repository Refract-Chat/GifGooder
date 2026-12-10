import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppError, ConflictError, NotFoundError } from "../src/errors.js";
import { createEnv, makeGif, makePng, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeEach(async () => {
  env = await createEnv();
});
afterEach(() => env.cleanup());

async function add(name: string, terms: string[] = [], description = "") {
  const path = await env.scratch(`${name}.gif`, await makeGif());
  return env.catalog.addMedia({ name, terms, description }, path);
}

const searchNames = async (q: string, extra: { limit?: number; pos?: number } = {}) =>
  (await env.catalog.search({ q, limit: 25, pos: 0, ...extra })).results.map((r) => r.name);

describe("Catalog media", () => {
  it("adds media: writes webp + thumb + sidecar, assigns a guid, caches and indexes it", async () => {
    const rec = await add("facepalm", ["Disappointed", " picard "], "Captain face palm");
    expect(rec.guid).toMatch(/^[0-9a-f-]{36}$/);
    expect(rec.terms).toEqual(["disappointed", "picard"]);
    expect(rec).toMatchObject({ frames: 3, width: 64, height: 48 });

    expect((await readdir(env.store.packDir("default"))).sort()).toEqual([
      "facepalm.json",
      "facepalm.thumb.webp",
      "facepalm.webp",
      "pack.json",
    ]);
    const sidecar = JSON.parse(await readFile(env.store.mediaPath("default", "facepalm.json"), "utf8"));
    expect(sidecar).toMatchObject({ guid: rec.guid, width: 64, height: 48, thumbWidth: 64, thumbHeight: 48 });

    expect(await env.catalog.getMedia(rec.guid)).toEqual(rec);
    expect(await searchNames("facepalm")).toEqual(["facepalm"]);
  });

  it("stores the dimensions needed to lay the image out: frame height, not the stacked height", async () => {
    const path = await env.scratch("tall.gif", await makeGif({ width: 100, height: 150, frames: 4 }));
    const rec = await env.catalog.addMedia({ name: "tall", terms: [], description: "" }, path);
    expect(rec).toMatchObject({ width: 100, height: 150, frames: 4, thumbWidth: 100, thumbHeight: 150 });
  });

  it("names are unique across the whole library", async () => {
    await add("wow");
    await expect(add("wow")).rejects.toBeInstanceOf(ConflictError);
  });

  it("updates metadata without touching the image or guid", async () => {
    const rec = await add("wow", ["old"]);
    const updated = await env.catalog.updateMedia(rec.guid, { terms: ["New", "shiny"], description: "amazed" });
    expect(updated).toMatchObject({ guid: rec.guid, terms: ["new", "shiny"], description: "amazed", sha256: rec.sha256 });
    expect(updated.updatedAt >= rec.updatedAt).toBe(true);
    expect(await searchNames("shiny")).toEqual(["wow"]);
    expect(await searchNames("old")).toEqual([]);
  });

  it("replaces the image while keeping guid and metadata", async () => {
    const rec = await add("wow", ["amazed"], "desc");
    const png = await env.scratch("new.png", await makePng(20, 20));
    const replaced = await env.catalog.replaceMediaFile(rec.guid, png);
    expect(replaced).toMatchObject({ guid: rec.guid, terms: ["amazed"], description: "desc", frames: 1, width: 20, height: 20 });
    expect(replaced.sha256).not.toBe(rec.sha256);
    expect((await env.store.readMeta("default", "wow")).sha256).toBe(replaced.sha256);
  });

  it("deletes media from disk, cache and index", async () => {
    const rec = await add("wow", ["amazed"]);
    await env.catalog.deleteMedia(rec.guid);
    await expect(env.catalog.getMedia(rec.guid)).rejects.toBeInstanceOf(NotFoundError);
    expect(await searchNames("amazed")).toEqual([]);
    expect(await readdir(env.store.packDir("default"))).toEqual(["pack.json"]);
  });
});

describe("Catalog search", () => {
  beforeEach(async () => {
    await add("facepalm", ["disappointed", "picard"]);
    await add("happy-dance", ["celebrate", "party"]);
    await add("sad-cat", ["unhappy"], "a cat that is facepalming at the situation");
  });

  it("ranks a name match above a description match", async () => {
    expect(await searchNames("facepalm")).toEqual(["facepalm", "sad-cat"]);
  });

  it("matches on search terms", async () => {
    expect(await searchNames("celebrate")).toEqual(["happy-dance"]);
  });

  it("supports prefixes and small typos", async () => {
    expect(await searchNames("dan")).toEqual(["happy-dance"]);
    expect(await searchNames("facepam")).toContain("facepalm");
  });

  it("lists newest first for an empty query and paginates", async () => {
    expect(await searchNames("")).toEqual(["sad-cat", "happy-dance", "facepalm"]);
    const page = await env.catalog.search({ q: "", limit: 2, pos: 0 });
    expect(page).toMatchObject({ total: 3, next: "2" });
    const rest = await env.catalog.search({ q: "", limit: 2, pos: 2 });
    expect(rest.results.map((r) => r.name)).toEqual(["facepalm"]);
    expect(rest.next).toBeNull();
  });
});

describe("Catalog load()", () => {
  it("rebuilds cache and index from disk, keeping guids stable across restarts", async () => {
    const rec = await add("facepalm", ["disappointed"]);
    const env2 = await createEnv({ dir: env.dir });
    expect(await env2.catalog.getMedia(rec.guid)).toEqual(rec);
    expect((await env2.catalog.search({ q: "disappointed", limit: 5, pos: 0 })).results.map((r) => r.guid)).toEqual([rec.guid]);
    await env2.cleanup();
  });

  it("assigns a guid to sidecars that lack one and persists it", async () => {
    const rec = await add("wow");
    const path = env.store.mediaPath("default", "wow.json");
    const { guid: _drop, ...bare } = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify(bare));

    const env2 = await createEnv({ dir: env.dir });
    const [loaded] = (await env2.catalog.search({ q: "", limit: 5, pos: 0 })).results;
    expect(loaded!.guid).toMatch(/^[0-9a-f-]{36}$/);
    expect(loaded!.guid).not.toBe(rec.guid);
    expect(JSON.parse(await readFile(path, "utf8")).guid).toBe(loaded!.guid);
  });

  it("gives a fresh guid to the second item when two share one", async () => {
    const a = await add("one");
    await add("two");
    const twoPath = env.store.mediaPath("default", "two.json");
    await writeFile(twoPath, JSON.stringify({ ...JSON.parse(await readFile(twoPath, "utf8")), guid: a.guid }));

    const env2 = await createEnv({ dir: env.dir });
    const guids = (await env2.catalog.search({ q: "", limit: 5, pos: 0 })).results.map((r) => r.guid);
    expect(new Set(guids).size).toBe(2);
  });

  it("skips broken items instead of failing", async () => {
    await add("good");
    await add("broken");
    await writeFile(env.store.mediaPath("default", "broken.json"), "{ not json");
    await add("orphan");
    await rm(env.store.mediaPath("default", "orphan.webp"));

    const env2 = await createEnv({ dir: env.dir });
    expect((await env2.catalog.search({ q: "", limit: 10, pos: 0 })).results.map((r) => r.name)).toEqual(["good"]);
  });
});

describe("Catalog submissions", () => {
  async function submit(name = "", terms: string[] = [], description = "", file = "upload.gif") {
    return env.catalog.addSubmission({ name, terms, description }, await env.scratch(file, await makeGif({ frames: 2 })), file);
  }

  it("keeps a submission out of the library, the cache and the search index", async () => {
    const sub = await submit("Pikachu Face", ["shocked"], "surprised pikachu");
    expect(sub).toMatchObject({ name: "pikachu-face", terms: ["shocked"], frames: 2, width: 64, height: 48 });

    expect(await searchNames("pikachu")).toEqual([]);
    expect(await searchNames("")).toEqual([]);
    expect(await readdir(env.store.packDir("default"))).toEqual(["pack.json"]);
    expect((await readdir(join(env.store.submissionsDir, sub.guid))).sort()).toEqual(["media.webp", "submission.json", "thumb.webp"]);
    await expect(env.catalog.getMedia(sub.guid)).rejects.toBeInstanceOf(NotFoundError);
    expect(env.catalog.listSubmissions().map((s) => s.guid)).toEqual([sub.guid]);
  });

  it("is not part of an export", async () => {
    await add("real");
    await submit("pending-one");
    const { snapshotLibrary } = await import("../src/library/exportLibrary.js");
    expect((await snapshotLibrary(env.store)).items.map((i) => i.name)).toEqual(["real"]);
  });

  it("suggests a name from the supplied title, else the file name, else nothing", async () => {
    expect((await submit("Surprised Pikachu!", [], "", "x.gif")).name).toBe("surprised-pikachu");
    expect((await submit("", [], "", "My Cool GIF (2).gif")).name).toBe("my-cool-gif-2");
    expect((await submit("", [], "", "!!!.gif")).name).toBe("");
  });

  it("lists oldest first", async () => {
    const a = await submit("a");
    const b = await submit("b");
    expect(env.catalog.listSubmissions().map((s) => s.guid)).toEqual([a.guid, b.guid]);
  });

  it("approving publishes it with the reviewer's metadata and keeps its guid", async () => {
    const sub = await submit("junk-name", ["rubbish"], "meh");
    const rec = await env.catalog.approveSubmission(sub.guid, {
      name: "pikachu",
      terms: ["Shocked", "surprise"],
      description: "Surprised Pikachu",
    });

    expect(rec).toMatchObject({ guid: sub.guid, name: "pikachu", terms: ["shocked", "surprise"], description: "Surprised Pikachu" });
    expect(rec).toMatchObject({ width: sub.width, height: sub.height, sha256: sub.sha256, frames: 2 });
    expect(await searchNames("shocked")).toEqual(["pikachu"]);
    expect(await searchNames("rubbish")).toEqual([]);
    expect((await env.catalog.getMedia(sub.guid)).name).toBe("pikachu");
    expect((await readdir(env.store.packDir("default"))).sort()).toEqual([
      "pack.json",
      "pikachu.json",
      "pikachu.thumb.webp",
      "pikachu.webp",
    ]);
    expect(env.catalog.listSubmissions()).toEqual([]);
    await expect(readdir(join(env.store.submissionsDir, sub.guid))).rejects.toThrow();
    expect((await env.store.readMeta("default", "pikachu")).guid).toBe(sub.guid);
  });

  it("refuses to approve onto a name that is taken, and leaves the submission to be fixed", async () => {
    await add("taken");
    const sub = await submit("x");
    await expect(env.catalog.approveSubmission(sub.guid, { name: "taken", terms: [], description: "" })).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(env.catalog.listSubmissions()).toHaveLength(1);
    await expect(env.catalog.approveSubmission(sub.guid, { name: "free", terms: [], description: "" })).resolves.toMatchObject({
      name: "free",
    });
  });

  it("rejecting deletes it everywhere", async () => {
    const sub = await submit("x");
    await env.catalog.rejectSubmission(sub.guid);
    expect(env.catalog.listSubmissions()).toEqual([]);
    await expect(readdir(join(env.store.submissionsDir, sub.guid))).rejects.toThrow();
    await expect(env.catalog.rejectSubmission(sub.guid)).rejects.toBeInstanceOf(NotFoundError);
    await expect(env.catalog.approveSubmission(sub.guid, { name: "n", terms: [], description: "" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("stops accepting submissions once the pending cap is reached", async () => {
    const small = await createEnv({ env: { MAX_PENDING_SUBMISSIONS: "2" } });
    try {
      const go = async () =>
        small.catalog.addSubmission({ name: "", terms: [], description: "" }, await small.scratch("u.gif", await makeGif()));
      await go();
      await go();
      const err = await go().catch((e) => e);
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({ status: 503, code: "submissions_full" });
      // reviewing one frees a slot
      await small.catalog.rejectSubmission(small.catalog.listSubmissions()[0]!.guid);
      await expect(go()).resolves.toBeDefined();
    } finally {
      await small.cleanup();
    }
  });

  it("survives a restart: pending items come back, partial writes do not", async () => {
    const sub = await submit("keep-me", ["x"]);
    const { mkdir } = await import("node:fs/promises");
    const partial = join(env.store.submissionsDir, "3b241101-e2bb-4255-8caf-4136c566a962");
    await mkdir(partial); // a crash before the sidecar was written
    await writeFile(join(partial, "media.webp"), "half");

    const env2 = await createEnv({ dir: env.dir });
    expect(env2.catalog.listSubmissions().map((s) => s.guid)).toEqual([sub.guid]);
    await expect(readdir(partial)).rejects.toThrow();
    await env2.cleanup();
  });
});
