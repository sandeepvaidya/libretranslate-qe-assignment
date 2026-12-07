import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const TENANT_KEY_LIMIT = 1000;
const RATE_LIMITED_KEY_LIMIT = 3;

function addKey(reqLimit) {
  const key = randomUUID();
  execFileSync(
    "docker",
    ["compose", "exec", "-T", "libretranslate", "./venv/bin/ltmanage", "keys", "add", "--key", key, String(reqLimit)],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  return key;
}

const values = existsSync(".env")
  ? Object.fromEntries(
      readFileSync(".env", "utf-8")
        .split(/\r?\n/)
        .filter((line) => line.includes("=") && !line.startsWith("#"))
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    )
  : {};

values.LT_BASE_URL ||= "http://localhost:5000";
values.LT_API_KEY = addKey(TENANT_KEY_LIMIT);
values.LT_RATE_LIMITED_API_KEY = addKey(RATE_LIMITED_KEY_LIMIT);
values.LT_RATE_LIMITED_KEY_LIMIT = String(RATE_LIMITED_KEY_LIMIT);
values.LT_BATCH_LIMIT ||= "5";
values.LT_STARTUP_TIMEOUT_MS ||= "900000";

writeFileSync(
  ".env",
  `${Object.entries(values)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n")}\n`,
);
console.log(`Created two API keys (limits ${TENANT_KEY_LIMIT}/min and ${RATE_LIMITED_KEY_LIMIT}/min) and wrote them to .env`);
