#!/usr/bin/env node
// Launcher for the admin CLI. Runs the TypeScript source when it is present
// (local dev, via tsx) and the compiled output otherwise (production image).
import { existsSync } from "node:fs";

const src = new URL("../src/cli/index.ts", import.meta.url);
const dist = new URL("../dist/cli/index.js", import.meta.url);

if (existsSync(src)) {
  const { register } = await import("tsx/esm/api");
  register();
  await import(src.href);
} else {
  await import(dist.href);
}
