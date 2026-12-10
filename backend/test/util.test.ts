import { describe, expect, it } from "vitest";
import { UnavailableError } from "../src/errors.js";
import { parseDurationSeconds } from "../src/util/duration.js";
import { Gate } from "../src/util/semaphore.js";
import { slugify } from "../src/util/slug.js";

describe("Gate", () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };

  it("runs at most `limit` jobs at once and queues the rest in order", async () => {
    const gate = new Gate(2, 10);
    const gates = Array.from({ length: 4 }, deferred);
    const started: number[] = [];
    let running = 0;
    let peak = 0;
    const jobs = gates.map((g, i) =>
      gate.run(async () => {
        started.push(i);
        peak = Math.max(peak, ++running);
        await g.promise;
        running--;
      }),
    );
    await new Promise((r) => setImmediate(r));
    expect(started).toEqual([0, 1]);
    gates[0]!.resolve();
    await new Promise((r) => setImmediate(r));
    expect(started).toEqual([0, 1, 2]);
    gates.slice(1).forEach((g) => g.resolve());
    await Promise.all(jobs);
    expect(started).toEqual([0, 1, 2, 3]);
    expect(peak).toBe(2);
  });

  it("refuses work beyond the queue limit instead of piling up", async () => {
    const gate = new Gate(1, 1);
    const hold = deferred();
    const first = gate.run(() => hold.promise);
    const second = gate.run(async () => "queued");
    await expect(gate.run(async () => "too many")).rejects.toBeInstanceOf(UnavailableError);
    hold.resolve();
    await first;
    await expect(second).resolves.toBe("queued");
  });

  it("frees the slot when a job throws", async () => {
    const gate = new Gate(1, 0);
    await expect(gate.run(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(gate.run(async () => "ok")).resolves.toBe("ok");
  });
});

describe("slugify", () => {
  it("makes a valid slug from titles and file names", () => {
    expect(slugify("Surprised Pikachu!.gif")).toBe("surprised-pikachu");
    expect(slugify("  My Cool GIF (2).GIF")).toBe("my-cool-gif-2");
    expect(slugify("crème brûlée")).toBe("creme-brulee");
    expect(slugify("a".repeat(100)).length).toBe(64);
  });
  it("returns an empty string when nothing usable remains", () => {
    expect(slugify("")).toBe("");
    expect(slugify("!!!")).toBe("");
    expect(slugify("日本語")).toBe("");
  });
});

describe("parseDurationSeconds", () => {
  it("parses units and bare seconds, and rejects junk", () => {
    expect(parseDurationSeconds("90")).toBe(90);
    expect(parseDurationSeconds("45m")).toBe(2700);
    expect(parseDurationSeconds("30d")).toBe(2_592_000);
    expect(() => parseDurationSeconds("soon")).toThrow();
    expect(() => parseDurationSeconds("0s")).toThrow();
  });
});
