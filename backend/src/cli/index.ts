import { parseArgs } from "node:util";
import { JwtService, type Role } from "../auth/jwt.js";
import { TokenStore } from "../auth/tokenStore.js";
import { loadConfigFromEnvFile } from "../config.js";
import { createRedis } from "../redis.js";
import { parseDurationSeconds } from "../util/duration.js";

const USAGE = `Usage:
  token issue --role user|admin --sub <name> [--ttl 30d] [--label <text>]
  token list
  token revoke <jti>`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  const [group, command, ...rest] = process.argv.slice(2);
  if (group !== "token" || !["issue", "list", "revoke"].includes(command ?? "")) fail(USAGE);

  const config = loadConfigFromEnvFile();
  const redis = createRedis(config.redisUrl);
  redis.on("error", () => undefined); // surfaced through the failed command below
  const tokens = new TokenStore(redis, new JwtService(config.jwtSecret));

  try {
    if (command === "issue") {
      const { values } = parseArgs({
        args: rest,
        options: {
          role: { type: "string" },
          sub: { type: "string" },
          ttl: { type: "string" },
          label: { type: "string" },
        },
      });
      if (values.role !== "user" && values.role !== "admin") fail('--role must be "user" or "admin"');
      if (!values.sub) fail("--sub is required (who or what this token is for)");
      const { token, record } = await tokens.issue({
        sub: values.sub,
        role: values.role as Role,
        label: values.label,
        ttlSeconds: values.ttl ? parseDurationSeconds(values.ttl) : undefined,
      });
      // Metadata to stderr, bare token to stdout so `TOKEN=$(yarn -s token:issue ...)` works.
      console.error(
        `Issued ${record.role} token for "${record.sub}" (jti ${record.jti}${
          record.exp ? `, expires ${new Date(record.exp * 1000).toISOString()}` : ", no expiry"
        })`,
      );
      console.log(token);
    } else if (command === "list") {
      const rows = await tokens.list();
      if (rows.length === 0) console.log("No tokens.");
      for (const r of rows) {
        console.log(
          [
            r.jti,
            r.role.padEnd(5),
            r.sub,
            `issued ${new Date(r.iat * 1000).toISOString()}`,
            r.exp ? `expires ${new Date(r.exp * 1000).toISOString()}` : "no expiry",
            r.label ?? "",
          ].join("  "),
        );
      }
    } else {
      const jti = rest[0];
      if (!jti) fail(USAGE);
      console.log((await tokens.revoke(jti)) ? `Revoked ${jti}` : `No such token: ${jti}`);
    }
  } catch (err) {
    fail(`Failed: ${(err as Error).message || "could not reach Redis"} (REDIS_URL=${config.redisUrl})`);
  } finally {
    redis.disconnect();
  }
}

await main();
