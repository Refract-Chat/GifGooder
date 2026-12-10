import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DiskStore, inside } from "../src/catalog/diskStore.js";

// Only path building is tested here, so nothing touches the disk.
const dataDir = resolve("/srv/gifgooder-data");
const store = new DiskStore(dataDir);
const guid = "3b241101-e2bb-4255-8caf-4136c566a962";

describe("DiskStore paths", () => {
  it("builds paths inside DATA_DIR for valid ids", () => {
    expect(store.packDir("memes")).toBe(join(dataDir, "media", "memes"));
    for (const file of ["facepalm.webp", "facepalm.thumb.webp", "facepalm.json"]) {
      expect(store.mediaPath("memes", file)).toBe(join(dataDir, "media", "memes", file));
    }
    expect(store.submissionDir(guid)).toBe(join(dataDir, "submissions", guid));
    expect(store.submissionPath(guid, "media.webp")).toBe(join(dataDir, "submissions", guid, "media.webp"));
  });

  it("refuses pack ids that aren't a single slug", () => {
    for (const bad of ["", ".", "..", "../submissions", "a/b", "Memes", ".hidden", "/etc"]) {
      expect(() => store.packDir(bad), bad).toThrow(/invalid pack id/);
    }
  });

  it("refuses media file names that aren't a slug with one of an item's extensions", () => {
    for (const bad of ["../../etc/passwd", "../other/x.webp", "a/b.webp", "x.txt", "x", ".webp", "X.webp", "x.webp/..", "/x.webp"]) {
      expect(() => store.mediaPath("memes", bad), bad).toThrow(/invalid media file name/);
    }
  });

  it("refuses submission ids that aren't a uuid", () => {
    for (const bad of ["", "..", "../media", "not-a-guid", `${guid}/..`, guid.toUpperCase()]) {
      expect(() => store.submissionDir(bad), bad).toThrow(/invalid submission id/);
      expect(() => store.submissionPath(bad, "media.webp"), bad).toThrow(/invalid submission id/);
    }
  });
});

describe("inside", () => {
  it("allows a child of the directory", () => {
    expect(inside("/a/b", "c")).toBe(resolve("/a/b/c"));
    expect(inside("/a/b", "c/d.webp")).toBe(resolve("/a/b/c/d.webp"));
  });

  it("refuses anything that resolves outside it, or to the directory itself", () => {
    for (const bad of ["..", "../c", "c/../../d", "/etc/passwd", ".", "", "../b2/c"]) {
      expect(() => inside("/a/b", bad), bad).toThrow(/refusing a path outside/);
    }
  });
});
