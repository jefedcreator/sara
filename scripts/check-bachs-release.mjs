import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const BACHS_KEYS = [
  "BACHS_API_KEY",
  "BACHS_WEBHOOK_SECRET",
  "BACHS_ENV",
  "BACHS_PLATFORM_FEE_BPS",
  "BACHS_CHECKOUT_MODE",
];

const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
for (const key of BACHS_KEYS) {
  assert.ok(
    workflow.includes("process.env." + key),
    `deploy.yml missing generated runtime env mapping: process.env.${key}`,
  );
  assert.ok(
    workflow.includes(`${key}:`),
    `deploy.yml missing workflow env binding: ${key}`,
  );
}
assert.ok(
  !workflow.includes("NEXT_PUBLIC_BACHS"),
  "deploy.yml must not reference NEXT_PUBLIC_BACHS",
);
assert.ok(
  workflow.includes("DB_SYNC_CMD: npx prisma migrate deploy"),
  "deploy.yml must run prisma migrate deploy",
);

const deployScript = readFileSync("deploy/deploy.sh", "utf8");
const migrateIdx = deployScript.indexOf('eval "$DB_SYNC_CMD"');
const startIdx = deployScript.indexOf("start_app || rollback");
assert.ok(migrateIdx !== -1, "deploy/deploy.sh must execute DB_SYNC_CMD");
assert.ok(startIdx !== -1, "deploy/deploy.sh must start the app");
assert.ok(
  migrateIdx < startIdx,
  "deploy/deploy.sh must run PostgreSQL migrations before starting the app",
);

const composeProd = readFileSync("compose.production.yaml", "utf8");
assert.ok(
  composeProd.includes("./node_modules/.bin/prisma") &&
    composeProd.includes("service_completed_successfully"),
  "compose.production.yaml must run pinned Prisma migrations via a one-shot migrate service before app startup",
);

for (const file of [
  "src/env.js",
  ".env.example",
  "Dockerfile",
  "compose.yaml",
  "compose.production.yaml",
]) {
  const contents = readFileSync(file, "utf8");
  assert.ok(
    !contents.includes("NEXT_PUBLIC_BACHS"),
    `${file} must not expose NEXT_PUBLIC_BACHS`,
  );
}

assert.ok(
  existsSync("docs/bachs-operations.md"),
  "docs/bachs-operations.md must exist",
);

console.log("Bachs release checks passed.");
