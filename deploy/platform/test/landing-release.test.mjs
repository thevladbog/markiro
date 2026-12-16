import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "js-yaml";

test("landing workflow isolates static build from a pinned, protected deployment", () => {
  const { jobs, permissions, concurrency } = load(
    readFileSync(".github/workflows/release-landing.yml", "utf8"),
  );
  assert.deepEqual(permissions, { contents: "read" });
  assert.equal(concurrency.group, "timeweb-platform-production");
  assert.equal(concurrency["cancel-in-progress"], false);
  assert.equal(jobs.build.environment, undefined);
  assert.doesNotMatch(JSON.stringify(jobs.build), /secrets\.|TIMEWEB_/);
  assert.match(JSON.stringify(jobs.build), /--target landing-export/);
  assert.equal(jobs.deploy.environment, "production-deploy");
  assert.match(jobs.deploy.if, /refs\/heads\/main/);
  assert.match(jobs.deploy.if, /run_attempt == 1/);
  assert.match(JSON.stringify(jobs.deploy), /needs.build.outputs.id/);
  assert.match(JSON.stringify(jobs.deploy), /needs.build.outputs.digest/);
  assert.doesNotMatch(JSON.stringify(jobs.deploy), /pnpm|docker build|compose|upgrade-platform/);
  const edge = readFileSync("deploy/platform/Caddyfile", "utf8");
  const root = "/config/markiro-landing/current";
  assert.ok(edge.includes("root @publishedLanding " + root));
  assert.equal(edge.slice(0, edge.indexOf("(landing_routes)")).includes(root), false);
  assert.ok(edge.includes("root * /srv/landing"));
});
test("SSH destination is pinned and remote input is strictly typed", async () => {
  const { command } = await import("../landing-transport.mjs");
  const a = "a".repeat(40) + "-1",
    hash = "b".repeat(64);
  assert.match(
    command(["publish", "bundled", a, hash]),
    /exec -i --user 10001:10001 markiro-platform-edge-1 \/usr\/bin\/markiro-landing publish bundled/,
  );
  for (const args of [
    ["status", ";id"],
    ["publish", "bundled", a + ";id", hash],
    ["publish", "bundled", a, "abc"],
    ["rollback", a + "\n"],
    ["rollback", "bundled"],
    ["exec"],
  ])
    assert.throws(() => command(args));
});
