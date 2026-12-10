import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import request from "supertest";
import yauzl from "yauzl";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildZip, createEnv, makeGif, makePng, type TestEnv, type ZipEntry } from "./helpers.js";

let a: TestEnv; // the instance the library is exported from
let b: TestEnv; // the instance it is imported into
let adminA: string;
let adminB: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function addTo(env: TestEnv, name: string, terms: string[], description: string, frames = 4) {
  return env.catalog.addMedia({ name, terms, description }, await env.scratch(`${name}.gif`, await makeGif({ frames })));
}

beforeEach(async () => {
  a = await createEnv();
  b = await createEnv();
  adminA = await a.token("admin");
  adminB = await b.token("admin");
  await addTo(a, "facepalm", ["disappointed", "picard"], "Captain face palm");
  await addTo(a, "happy-dance", ["celebrate"], "Dancing");
});
afterEach(async () => {
  await a.cleanup();
  await b.cleanup();
});

const exportZip = async () => {
  const res = await request(a.app)
    .get("/api/v1/library/export")
    .set(auth(adminA))
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    })
    .expect(200);
  return { body: res.body as Buffer, headers: res.headers };
};

const importZip = (env: TestEnv, token: string, zip: Buffer, query = "") =>
  request(env.app).post(`/api/v1/library/import${query}`).set(auth(token)).attach("file", zip, "library.zip");

function listZip(buf: Buffer): Promise<{ name: string; method: number }[]> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const out: { name: string; method: number }[] = [];
      zip.on("entry", (e) => {
        out.push({ name: e.fileName, method: e.compressionMethod });
        zip.readEntry();
      });
      zip.on("end", () => resolve(out));
      zip.readEntry();
    });
  });
}

function readZipEntry(buf: Buffer, name: string): Promise<string> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      zip.on("entry", (e) => {
        if (e.fileName !== name) return zip.readEntry();
        zip.openReadStream(e, (err2, stream) => {
          if (err2) return reject(err2);
          const chunks: Buffer[] = [];
          stream.on("data", (c) => chunks.push(c));
          stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        });
      });
      zip.on("end", () => reject(new Error(`no entry ${name}`)));
      zip.readEntry();
    });
  });
}

/** Everything an import could leave behind. */
async function leftovers(env: TestEnv) {
  return {
    media: await listTree(env.store.mediaDir),
    stage: (await readdir(env.store.tmpDir)).filter((f) => f.startsWith("stage-")),
    uploads: await readdir(env.store.uploadsDir),
  };
}
const EMPTY = { media: [], stage: [], uploads: [] };

/** Every file under a directory, relative and sorted. Each pack's pack.json is always there, so it's left out. */
async function listTree(dir: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
    const p = join(rel, e.name);
    if (e.isDirectory()) out.push(...(await listTree(dir, p)));
    else if (e.name !== "pack.json") out.push(p);
  }
  return out.sort();
}

const names = async (env: TestEnv) => (await env.catalog.search({ q: "", limit: 50, pos: 0 })).results.map((r) => r.name).sort();
const guids = async (env: TestEnv) =>
  Object.fromEntries((await env.catalog.search({ q: "", limit: 50, pos: 0 })).results.map((r) => [r.name, r.guid]));

describe("library export", () => {
  it("produces a zip with the portable layout at the archive root and no guids", async () => {
    const { body, headers } = await exportZip();
    expect(headers["content-type"]).toBe("application/zip");
    expect(headers["content-disposition"]).toMatch(/gifgooder-library-\d{4}-\d{2}-\d{2}\.zip/);

    const entries = await listZip(body);
    expect(entries.map((e) => e.name).sort()).toEqual([
      "library.json",
      "media/default/facepalm.json",
      "media/default/facepalm.thumb.webp",
      "media/default/facepalm.webp",
      "media/default/happy-dance.json",
      "media/default/happy-dance.thumb.webp",
      "media/default/happy-dance.webp",
      "media/default/pack.json",
    ]);
    expect(entries.find((e) => e.name === "media/default/facepalm.webp")!.method).toBe(0); // stored, not recompressed

    expect(JSON.parse(await readZipEntry(body, "library.json"))).toMatchObject({ schema: 2, count: 2 });
    const sidecar = JSON.parse(await readZipEntry(body, "media/default/facepalm.json"));
    expect(sidecar).toMatchObject({ name: "facepalm", terms: ["disappointed", "picard"], frames: 4, width: 64, height: 48 });
    expect(sidecar).not.toHaveProperty("guid");
  });

  it("leaves out anything still awaiting review", async () => {
    await a.catalog.addSubmission({ name: "pending-one", terms: [], description: "" }, await a.scratch("p.gif", await makeGif()));
    const { body } = await exportZip();
    expect((await listZip(body)).some((e) => e.name.includes("pending"))).toBe(false);
    expect(JSON.parse(await readZipEntry(body, "library.json")).count).toBe(2);
  });

  it("exports an empty library as a valid zip", async () => {
    const res = await request(b.app)
      .get("/api/v1/library/export")
      .set(auth(adminB))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((await listZip(res.body as Buffer)).map((e) => e.name)).toEqual(["library.json", "media/default/pack.json"]);
  });
});

describe("library import", () => {
  it("round-trips into a fresh instance: same data, new guids", async () => {
    const { body: zip } = await exportZip();
    const res = await importZip(b, adminB, zip).expect(201);
    expect(res.body).toEqual({ imported: 2, replaced: 0, skipped: [], packsCreated: 0 });

    const original = (await a.catalog.search({ q: "", limit: 10, pos: 0 })).results;
    const imported = (await b.catalog.search({ q: "", limit: 10, pos: 0 })).results;
    expect(imported).toHaveLength(2);

    const strip = ({ guid: _g, ...rest }: Record<string, unknown>) => rest;
    const byName = (rs: typeof original) => Object.fromEntries(rs.map((r) => [r.name, strip(r)]));
    expect(byName(imported)).toEqual(byName(original));

    const oldGuids = new Set(original.map((r) => r.guid));
    for (const r of imported) expect(oldGuids.has(r.guid)).toBe(false);

    for (const n of ["facepalm", "happy-dance"]) {
      for (const ext of ["webp", "thumb.webp"]) {
        expect(await readFile(b.store.mediaPath("default", `${n}.${ext}`))).toEqual(
          await readFile(a.store.mediaPath("default", `${n}.${ext}`)),
        );
      }
    }
    expect((await b.catalog.search({ q: "celebrate", limit: 5, pos: 0 })).results.map((r) => r.name)).toEqual(["happy-dance"]);
    const leftover = await leftovers(b);
    expect(leftover.stage).toEqual([]);
    expect(leftover.uploads).toEqual([]);
  });

  it("keeps the dimensions the layout depends on", async () => {
    await importZip(b, adminB, (await exportZip()).body).expect(201);
    const [rec] = (await b.catalog.search({ q: "facepalm", limit: 1, pos: 0 })).results;
    expect(rec).toMatchObject({ width: 64, height: 48, frames: 4, thumbWidth: 64, thumbHeight: 48 });
  });

  it("ignores guids present in an incoming zip", async () => {
    const { body: zip } = await exportZip();
    const smuggled = "3b241101-e2bb-4255-8caf-4136c566a962";
    const sidecar = JSON.parse(await readZipEntry(zip, "media/default/facepalm.json"));
    await importZip(
      b,
      adminB,
      buildZip([
        { name: "library.json", data: await readZipEntry(zip, "library.json") },
        { name: "media/facepalm.json", data: JSON.stringify({ ...sidecar, guid: smuggled }) },
        { name: "media/facepalm.webp", data: await readFile(a.store.mediaPath("default", "facepalm.webp")) },
      ]),
    ).expect(201);
    const [rec] = (await b.catalog.search({ q: "", limit: 5, pos: 0 })).results;
    expect(rec!.guid).not.toBe(smuggled);
  });

  it("generates a thumbnail when the zip has none", async () => {
    const { body: zip } = await exportZip();
    await importZip(
      b,
      adminB,
      buildZip([
        { name: "library.json", data: await readZipEntry(zip, "library.json") },
        { name: "media/facepalm.json", data: await readZipEntry(zip, "media/default/facepalm.json") },
        { name: "media/facepalm.webp", data: await readFile(a.store.mediaPath("default", "facepalm.webp")) },
      ]),
    ).expect(201);
    expect((await readFile(b.store.mediaPath("default", "facepalm.thumb.webp"))).length).toBeGreaterThan(0);
  });

  it("accepts a zip wrapped in a single folder and ignores OS junk", async () => {
    const { body: zip } = await exportZip();
    const res = await importZip(
      b,
      adminB,
      buildZip([
        { name: "my-lib/library.json", data: await readZipEntry(zip, "library.json") },
        { name: "my-lib/media/facepalm.json", data: await readZipEntry(zip, "media/default/facepalm.json") },
        { name: "my-lib/media/facepalm.webp", data: await readFile(a.store.mediaPath("default", "facepalm.webp")) },
        { name: "my-lib/media/facepalm.thumb.webp", data: await readFile(a.store.mediaPath("default", "facepalm.thumb.webp")) },
        { name: "__MACOSX/my-lib/._library.json", data: "junk" },
        { name: "my-lib/.DS_Store", data: "junk" },
      ]),
    ).expect(201);
    expect(res.body.imported).toBe(1);
  });

  it("merges: names that already exist are skipped, everything else is added", async () => {
    const zip = (await exportZip()).body;
    await addTo(b, "facepalm", ["mine"], "my own facepalm", 2);
    const before = (await guids(b)).facepalm;

    const res = await importZip(b, adminB, zip).expect(201);
    expect(res.body).toEqual({ imported: 1, replaced: 0, skipped: ["default/facepalm"], packsCreated: 0 });
    expect(await names(b)).toEqual(["facepalm", "happy-dance"]);

    const mine = (await b.catalog.search({ q: "mine", limit: 5, pos: 0 })).results;
    expect(mine.map((r) => [r.name, r.frames, r.guid])).toEqual([["facepalm", 2, before]]); // untouched
  });

  it("with ?overwrite=true replaces same-named items and keeps their guids", async () => {
    const zip = (await exportZip()).body;
    await importZip(b, adminB, zip).expect(201);
    const before = await guids(b);

    // The source changes: facepalm is edited, happy-dance is removed, a new item appears.
    const fp = (await a.catalog.search({ q: "facepalm", limit: 1, pos: 0 })).results[0]!;
    await a.catalog.updateMedia(fp.guid, { description: "edited upstream", terms: ["new-term"] });
    await a.catalog.deleteMedia((await a.catalog.search({ q: "happy-dance", limit: 1, pos: 0 })).results[0]!.guid);
    await addTo(a, "brand-new", [], "");

    const res = await importZip(b, adminB, (await exportZip()).body, "?overwrite=true").expect(201);
    expect(res.body).toEqual({ imported: 1, replaced: 1, skipped: [], packsCreated: 0 });

    const after = await guids(b);
    expect(after.facepalm).toBe(before.facepalm);
    expect(after["brand-new"]).toBeDefined();
    expect(after["happy-dance"]).toBe(before["happy-dance"]); // merge never deletes what the zip doesn't mention
    const [updated] = (await b.catalog.search({ q: "new-term", limit: 5, pos: 0 })).results;
    expect(updated).toMatchObject({ name: "facepalm", description: "edited upstream", guid: before.facepalm });
    expect((await leftovers(b)).stage).toEqual([]);
  });

  it("requires admin", async () => {
    await importZip(b, await b.token("user"), (await exportZip()).body).expect(403);
  });
});

describe("hostile or broken zips are rejected cleanly", () => {
  let manifest: string;
  let sidecar: string;
  let webp: Buffer;
  beforeEach(async () => {
    const { body } = await exportZip();
    manifest = await readZipEntry(body, "library.json");
    sidecar = await readZipEntry(body, "media/default/facepalm.json");
    webp = await readFile(a.store.mediaPath("default", "facepalm.webp"));
  });

  const good = (): ZipEntry[] => [
    { name: "library.json", data: manifest },
    { name: "media/facepalm.json", data: sidecar },
    { name: "media/facepalm.webp", data: webp },
  ];

  async function expectRejected(entries: ZipEntry[], status: number, message?: RegExp, env = b, token = adminB) {
    const res = await importZip(env, token, buildZip(entries));
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    if (message) expect(res.body.error.message).toMatch(message);
    expect(await leftovers(env)).toEqual(EMPTY);
  }

  it("path traversal entry names (zip-slip)", async () => {
    await expectRejected([...good(), { name: "../../evil.txt", data: "x" }], 400);
    await expectRejected([...good(), { name: "/etc/cron.d/evil", data: "x" }], 400);
    await expectRejected([...good(), { name: "media/../../evil.webp", data: "x" }], 400);
    await expectRejected([...good(), { name: "media\\..\\evil.webp", data: "x" }], 400);
  });

  it("entries outside the whitelisted layout", async () => {
    await expectRejected([...good(), { name: "media/evil.sh", data: "#!/bin/sh" }], 400, /Unexpected entry/);
    await expectRejected([...good(), { name: "extra/readme.txt", data: "hi" }], 400, /Unexpected entry/);
    await expectRejected([...good(), { name: "media/Bad Name.json", data: "{}" }], 400, /Unexpected entry/);
  });

  it("a file that is not a zip", async () => {
    const res = await request(b.app).post("/api/v1/library/import").set(auth(adminB)).attach("file", Buffer.from("not a zip"), "x.zip");
    expect(res.status).toBe(400);
    expect(await leftovers(b)).toEqual(EMPTY);
  });

  it("a missing library.json, such as an old per-pack export", async () => {
    await expectRejected(good().slice(1), 400, /exactly one library\.json/);
    await expectRejected([{ name: "pack.json", data: "{}" }, ...good().slice(1)], 400, /exactly one library\.json|Unexpected entry/);
  });

  it("invalid library.json or sidecar content", async () => {
    await expectRejected([{ name: "library.json", data: "{nope" }], 400, /library\.json is not valid JSON/);
    await expectRejected([{ name: "library.json", data: JSON.stringify({ schema: 3 }) }], 400, /library\.json is invalid/);
    await expectRejected([good()[0]!, { name: "media/facepalm.json", data: "{}" }, good()[2]!], 400, /facepalm\.json is invalid/);
    await expectRejected(
      [good()[0]!, { name: "media/other.json", data: sidecar }, { name: "media/other.webp", data: webp }],
      400,
      /has name "facepalm"/,
    );
  });

  it("an image without a sidecar", async () => {
    await expectRejected([good()[0]!, good()[2]!], 400, /no matching facepalm\.json/);
  });

  it("a sidecar whose image is not a real WebP", async () => {
    await expectRejected(
      [good()[0]!, good()[1]!, { name: "media/facepalm.webp", data: "GIF89a nope" }],
      400,
      /not a readable image|not a WebP/,
    );
    await expectRejected([good()[0]!, good()[1]!, { name: "media/facepalm.webp", data: await makePng() }], 400, /not a WebP/);
  });

  it("is all-or-nothing: one bad item means none are imported", async () => {
    await expectRejected(
      [
        ...good(),
        { name: "media/second.json", data: sidecar.replace('"facepalm"', '"second"') },
        { name: "media/second.webp", data: "broken" },
      ],
      400,
      /second\.webp/,
    );
  });

  it("an entry that is too large uncompressed", async () => {
    // 300 KiB of zeros deflates to well under 1 KiB, so only the per-entry size check can catch it.
    const small = await createEnv({ env: { MAX_UPLOAD_MB: "0.1" } });
    try {
      const big: ZipEntry = { name: "media/facepalm.thumb.webp", data: Buffer.alloc(300 * 1024), deflate: true };
      await expectRejected([...good(), big], 413, /too large/, small, await small.token("admin"));
    } finally {
      await small.cleanup();
    }
  });

  it("a zip bomb: a tiny entry that inflates past the ratio limit", async () => {
    const bomb = Buffer.alloc(4 * 1024 * 1024); // 4 MiB of zeros deflates to a few KiB
    await expectRejected([...good(), { name: "media/facepalm.thumb.webp", data: bomb, deflate: true }], 400, /compression ratio/);
  });

  it("a zip whose total uncompressed size exceeds the import limit", async () => {
    // The zip file itself is a few KB (under the limit); inflated it is ~200 KiB (over 100 KiB).
    const small = await createEnv({ env: { MAX_IMPORT_MB: "0.1" } });
    try {
      const filler: ZipEntry = { name: "media/facepalm.thumb.webp", data: Buffer.alloc(200 * 1024), deflate: true };
      await expectRejected([...good(), filler], 413, /too large when uncompressed/, small, await small.token("admin"));
    } finally {
      await small.cleanup();
    }
  });

  it("does not touch the existing library when an overwrite import fails", async () => {
    await importZip(b, adminB, (await exportZip()).body).expect(201);
    const before = await readFile(b.store.mediaPath("default", "facepalm.json"), "utf8");

    const res = await importZip(b, adminB, buildZip([...good(), { name: "media/evil.sh", data: "x" }]), "?overwrite=true");
    expect(res.status).toBe(400);
    expect(await readFile(b.store.mediaPath("default", "facepalm.json"), "utf8")).toBe(before);
    expect(await names(b)).toEqual(["facepalm", "happy-dance"]);
  });
});
