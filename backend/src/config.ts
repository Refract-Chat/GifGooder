import { parse as parseDotenv } from "dotenv";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { validateTrustedIps, type TrustProxyConfig } from "./clientIp.js";
import { SLUG_RE } from "./catalog/schema.js";

/** The backend/ directory (parent of src/ and dist/): home of the dev `.env` and the default DATA_DIR. */
export const backendDir = resolve(import.meta.dirname, "..");
/** Parent of backend/ and frontend/. Only used to find the built frontend to serve. */
export const repoRoot = resolve(backendDir, "..");
/** The development env file. Production sets real environment variables instead (docker/.env). */
export const defaultEnvFile = resolve(backendDir, ".env");

const MB = 1024 * 1024;

const bool = (fallback: "true" | "false") =>
  z
    .enum(["true", "false"])
    .default(fallback)
    .transform((v) => v === "true");

const list = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    CORS_ORIGINS: z.string().default(""),
    JWT_SECRET: z
      .string()
      .min(32, "JWT_SECRET must be at least 32 characters")
      .refine((s) => !s.startsWith("change-me"), "JWT_SECRET is still the placeholder from an .env.example file; generate a real one"),
    // Matches backend/docker-compose.yaml. Anywhere else REDIS_URL is set explicitly.
    REDIS_URL: z.string().default("redis://localhost:6390"),
    DATA_DIR: z.string().default("./data"),
    /** Holds every item that isn't put in a pack explicitly. Created on startup if missing. */
    DEFAULT_PACK: z.string().regex(SLUG_RE, 'must be a pack id: lowercase letters, digits, "-" or "_"').default("default"),
    TRUST_PROXY: bool("false"),
    TRUST_PROXY_IPS: z.string().default(""),
    TRUST_PROXY_HEADER: z.string().default("X-Forwarded-For"),
    PUBLIC_SUBMISSIONS: bool("true"),
    MAX_SUBMISSION_MB: z.coerce.number().positive().default(10),
    MAX_PENDING_SUBMISSIONS: z.coerce.number().int().min(1).default(200),
    SUBMISSIONS_PER_HOUR: z.coerce.number().int().min(1).default(10),
    MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
    MAX_IMPORT_MB: z.coerce.number().positive().default(1024),
    MEDIA_MAX_WIDTH: z.coerce.number().int().min(16).default(480),
    THUMB_WIDTH: z.coerce.number().int().min(16).default(200),
    WEBP_QUALITY: z.coerce.number().int().min(1).max(100).default(75),
    FRONTEND_DIR: z.string().optional(),
  })
  .superRefine((e, ctx) => {
    if (!/^[A-Za-z0-9-]+$/.test(e.TRUST_PROXY_HEADER)) {
      ctx.addIssue({ code: "custom", path: ["TRUST_PROXY_HEADER"], message: "must be a header name such as X-Forwarded-For" });
    }
    const ips = list(e.TRUST_PROXY_IPS);
    if (e.TRUST_PROXY && ips.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUST_PROXY_IPS"],
        message: "required when TRUST_PROXY=true: the proxy address(es) to trust, e.g. 172.20.0.0/16",
      });
    }
    try {
      validateTrustedIps(ips);
    } catch (err) {
      ctx.addIssue({ code: "custom", path: ["TRUST_PROXY_IPS"], message: (err as Error).message });
    }
  });

export interface Config {
  port: number;
  publicBaseUrl: string;
  logLevel: z.infer<typeof envSchema>["LOG_LEVEL"];
  corsOrigins: string[];
  trustProxy: TrustProxyConfig;
  jwtSecret: string;
  redisUrl: string;
  dataDir: string;
  defaultPack: string;
  maxUploadBytes: number;
  publicSubmissions: boolean;
  maxSubmissionBytes: number;
  maxPendingSubmissions: number;
  submissionsPerHour: number;
  maxImportBytes: number;
  mediaMaxWidth: number;
  thumbWidth: number;
  webpQuality: number;
  frontendDir: string;
}

/** Parse and validate configuration. Throws with a readable message on bad input. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  const e = parsed.data;
  const fromBackend = (p: string) => (isAbsolute(p) ? p : resolve(backendDir, p));
  const fromRoot = (p: string) => (isAbsolute(p) ? p : resolve(repoRoot, p));
  return {
    port: e.PORT,
    publicBaseUrl: e.PUBLIC_BASE_URL.replace(/\/+$/, ""),
    logLevel: e.LOG_LEVEL,
    corsOrigins: e.CORS_ORIGINS.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxy: { enabled: e.TRUST_PROXY, ips: list(e.TRUST_PROXY_IPS), header: e.TRUST_PROXY_HEADER },
    jwtSecret: e.JWT_SECRET,
    redisUrl: e.REDIS_URL,
    dataDir: fromBackend(e.DATA_DIR),
    defaultPack: e.DEFAULT_PACK,
    maxUploadBytes: Math.round(e.MAX_UPLOAD_MB * MB),
    publicSubmissions: e.PUBLIC_SUBMISSIONS,
    maxSubmissionBytes: Math.round(e.MAX_SUBMISSION_MB * MB),
    maxPendingSubmissions: e.MAX_PENDING_SUBMISSIONS,
    submissionsPerHour: e.SUBMISSIONS_PER_HOUR,
    maxImportBytes: Math.round(e.MAX_IMPORT_MB * MB),
    mediaMaxWidth: e.MEDIA_MAX_WIDTH,
    thumbWidth: e.THUMB_WIDTH,
    webpQuality: e.WEBP_QUALITY,
    frontendDir: fromRoot(e.FRONTEND_DIR ?? "frontend/dist"),
  };
}

/**
 * Configuration from `backend/.env` (when present) overlaid with the real environment, which always
 * wins. Nothing is written to `process.env`. In Docker there is no file and everything comes from the
 * container's environment.
 */
export function loadConfigFromEnvFile(envFile = defaultEnvFile, env: NodeJS.ProcessEnv = process.env): Config {
  let fromFile: Record<string, string> = {};
  try {
    fromFile = parseDotenv(readFileSync(envFile));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  return loadConfig({ ...fromFile, ...env });
}
