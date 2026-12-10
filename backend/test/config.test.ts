import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backendDir, defaultEnvFile, loadConfig, loadConfigFromEnvFile, repoRoot } from "../src/config.js";

const good = { JWT_SECRET: "a".repeat(40) };

describe("loadConfig", () => {
  it("applies defaults and resolves DATA_DIR to an absolute path", () => {
    const c = loadConfig(good);
    expect(c).toMatchObject({
      port: 3000,
      mediaMaxWidth: 480,
      thumbWidth: 200,
      webpQuality: 75,
      corsOrigins: [],
      trustProxy: { enabled: false, ips: [], header: "X-Forwarded-For" },
      publicSubmissions: true,
      maxPendingSubmissions: 200,
      submissionsPerHour: 10,
      redisUrl: "redis://localhost:6390", // the dev compose port, not the standard 6379
    });
    expect(isAbsolute(c.dataDir)).toBe(true);
    expect(c.maxUploadBytes).toBe(25 * 1024 * 1024);
    expect(c.maxSubmissionBytes).toBe(10 * 1024 * 1024);
    expect(c.maxImportBytes).toBe(1024 * 1024 * 1024);
  });

  it('names the default pack "default", and accepts only a pack id for DEFAULT_PACK', () => {
    expect(loadConfig(good).defaultPack).toBe("default");
    expect(loadConfig({ ...good, DEFAULT_PACK: "misc" }).defaultPack).toBe("misc");
    expect(() => loadConfig({ ...good, DEFAULT_PACK: "../etc" })).toThrow(/DEFAULT_PACK/);
  });

  it("parses overrides and strips a trailing slash from PUBLIC_BASE_URL", () => {
    const c = loadConfig({
      ...good,
      PORT: "8080",
      PUBLIC_BASE_URL: "https://gifs.example.com/",
      CORS_ORIGINS: "https://a.example, https://b.example ,",
      DATA_DIR: "/srv/gifs",
      TRUST_PROXY: "true",
      TRUST_PROXY_IPS: "172.20.0.0/16, loopback",
      TRUST_PROXY_HEADER: "CF-Connecting-IP",
      PUBLIC_SUBMISSIONS: "false",
      MAX_SUBMISSION_MB: "2",
      SUBMISSIONS_PER_HOUR: "3",
    });
    expect(c).toMatchObject({
      port: 8080,
      publicBaseUrl: "https://gifs.example.com",
      corsOrigins: ["https://a.example", "https://b.example"],
      dataDir: "/srv/gifs",
      trustProxy: { enabled: true, ips: ["172.20.0.0/16", "loopback"], header: "CF-Connecting-IP" },
      publicSubmissions: false,
      maxSubmissionBytes: 2 * 1024 * 1024,
      submissionsPerHour: 3,
    });
  });

  it("requires a real JWT_SECRET", () => {
    expect(() => loadConfig({})).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ JWT_SECRET: "short" })).toThrow(/at least 32/);
    expect(() => loadConfig({ JWT_SECRET: "change-me-change-me-change-me-change-me" })).toThrow(/placeholder/);
  });

  describe("trusting a proxy", () => {
    const on = { ...good, TRUST_PROXY: "true" };

    it("is off unless TRUST_PROXY=true, and the IP list alone does not turn it on", () => {
      expect(loadConfig({ ...good, TRUST_PROXY_IPS: "172.20.0.0/16" }).trustProxy.enabled).toBe(false);
      expect(loadConfig({ ...good, TRUST_PROXY: "false" }).trustProxy.enabled).toBe(false);
    });

    it('refuses to trust "a proxy" without saying which: the IP list is required', () => {
      expect(() => loadConfig(on)).toThrow(/TRUST_PROXY_IPS.*required when TRUST_PROXY=true/);
      expect(() => loadConfig({ ...on, TRUST_PROXY_IPS: " , " })).toThrow(/TRUST_PROXY_IPS/);
    });

    it("accepts addresses, CIDRs and the loopback/linklocal/uniquelocal keywords", () => {
      const c = loadConfig({ ...on, TRUST_PROXY_IPS: "10.0.0.5,172.20.0.0/16,fd00::/8,uniquelocal" });
      expect(c.trustProxy.ips).toEqual(["10.0.0.5", "172.20.0.0/16", "fd00::/8", "uniquelocal"]);
    });

    it("rejects an unparseable address at startup instead of silently trusting nothing", () => {
      expect(() => loadConfig({ ...on, TRUST_PROXY_IPS: "172.20.0.0/99" })).toThrow(/TRUST_PROXY_IPS/);
      expect(() => loadConfig({ ...on, TRUST_PROXY_IPS: "my-proxy.example.com" })).toThrow(/TRUST_PROXY_IPS/);
    });

    it("rejects the old hop-count form and a bad header name", () => {
      expect(() => loadConfig({ ...good, TRUST_PROXY: "1" })).toThrow(/TRUST_PROXY/);
      expect(() => loadConfig({ ...on, TRUST_PROXY_IPS: "loopback", TRUST_PROXY_HEADER: "X Forwarded: For" })).toThrow(
        /TRUST_PROXY_HEADER/,
      );
    });
  });

  it("rejects nonsense values with a readable message", () => {
    expect(() => loadConfig({ ...good, PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadConfig({ ...good, WEBP_QUALITY: "500" })).toThrow(/WEBP_QUALITY/);
    expect(() => loadConfig({ ...good, PUBLIC_SUBMISSIONS: "yes" })).toThrow(/PUBLIC_SUBMISSIONS/);
  });
});

describe("loadConfigFromEnvFile", () => {
  let dir: string;
  let envFile: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gifgooder-env-"));
    envFile = join(dir, ".env");
    await writeFile(
      envFile,
      [
        "# a comment",
        `JWT_SECRET=${"f".repeat(40)}`,
        "PORT=4321",
        'PUBLIC_BASE_URL="https://gifs.example.com"',
        "DATA_DIR=./mydata",
        "",
      ].join("\n"),
    );
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("reads the dev env file from backend/, not from the repo root", () => {
    expect(defaultEnvFile).toBe(resolve(backendDir, ".env"));
    expect(backendDir.endsWith("backend")).toBe(true);
    expect(resolve(backendDir, "..")).toBe(repoRoot);
  });

  it("takes values from the file, quotes and comments included", () => {
    expect(loadConfigFromEnvFile(envFile, {})).toMatchObject({
      port: 4321,
      publicBaseUrl: "https://gifs.example.com",
      jwtSecret: "f".repeat(40),
    });
  });

  it("lets real environment variables win over the file, and leaves process.env alone", () => {
    const env: NodeJS.ProcessEnv = { PORT: "9999" };
    expect(loadConfigFromEnvFile(envFile, env).port).toBe(9999);
    expect(env).toEqual({ PORT: "9999" });
    expect(process.env.PUBLIC_BASE_URL).not.toBe("https://gifs.example.com");
  });

  it("is fine with no file at all, as in Docker where everything comes from the environment", () => {
    expect(loadConfigFromEnvFile(join(dir, "nope.env"), { JWT_SECRET: "e".repeat(40) }).port).toBe(3000);
    expect(() => loadConfigFromEnvFile(join(dir, "nope.env"), {})).toThrow(/JWT_SECRET/);
  });

  it("resolves a relative DATA_DIR from backend/, so dev data lives beside the dev .env", () => {
    expect(loadConfigFromEnvFile(envFile, {}).dataDir).toBe(resolve(backendDir, "mydata"));
    expect(loadConfig({ JWT_SECRET: "e".repeat(40) }).dataDir).toBe(resolve(backendDir, "data"));
    expect(loadConfig({ JWT_SECRET: "e".repeat(40), DATA_DIR: "/data" }).dataDir).toBe("/data");
  });

  it("serves the built frontend from the sibling frontend/ folder by default", () => {
    expect(loadConfig({ JWT_SECRET: "e".repeat(40) }).frontendDir).toBe(resolve(repoRoot, "frontend/dist"));
  });
});
