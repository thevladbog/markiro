import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { privateFixture } from "./host-fixtures.mjs";
import { digest } from "../backup/schemas.mjs";
import {
  finalizeRetainedEdge,
  verifyEdgeInterruption,
  verifyTerminalRollout,
} from "../host/healthy-edge-reconciliation.mjs";

const failedId = "11111111-1111-4111-8111-111111111111";
const recoveryId = "22222222-2222-4222-8222-222222222222";
const oldId = "33333333-3333-4333-8333-333333333333";
const api = "1".repeat(64),
  edge = "2".repeat(64),
  postgres = "3".repeat(64);
const bytes = (value) => Buffer.from(JSON.stringify(value) + "\n");
async function setup(t) {
  const { root } = await privateFixture(t);
  const directory = join(root, "healthy-forward-rollouts", failedId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const index = bytes({ kind: "platform-healthy-forward-rollout-index", operationId: oldId });
  const state = {
    version: 1,
    kind: "platform-healthy-forward-rollout-state",
    operationId: failedId,
    operationSha256: "c".repeat(64),
    predecessorOperationId: oldId,
    predecessorIndexSha256: digest(index),
    phase: "edge-entered",
    sequence: 7,
    backupProofSha256: "4".repeat(64),
    api,
  };
  const lock = join(root, ".deploy.lock");
  const raw = bytes(state);
  const privateFile = async (path, data) => writeFile(path, data, { mode: 0o600 });
  await privateFile(lock, oldId + "\n");
  await privateFile(join(root, "upgrade-index.json"), index);
  await privateFile(join(directory, "predecessor-index.json"), index);
  await privateFile(join(directory, "state.json"), raw);
  const info = await lstat(lock, { bigint: true });
  const binding = {
    operationId: failedId,
    operationSha256: state.operationSha256,
    stateSha256: digest(raw),
    lockSha256: digest(await readFile(lock)),
    dev: String(info.dev),
    ino: String(info.ino),
    mtimeNs: String(info.mtimeNs),
  };
  const input = { root, binding, recoveryId, edge, postgres };
  return { root, lock, state, binding, directory, index, raw, input, privateFile };
}

test("complete only the verified edge handoff and preserve the original lock, index and interruption", async (t) => {
  const f = await setup(t);
  const order = [];
  await finalizeRetainedEdge(f.input, {
    verify: async () => order.push("checked"),
    authorize: async () => order.push("authorized"),
  });
  assert.deepEqual(order, ["checked", "authorized"]);
  const final = await readFile(join(f.directory, "state.json"));
  assert.deepEqual(JSON.parse(final), {
    ...f.state,
    phase: "healthy",
    sequence: 9,
    edge,
    postgres,
  });
  const index = JSON.parse(await readFile(join(f.root, "upgrade-index.json")));
  assert.equal(index.operationId, failedId);
  assert.equal(index.stateSha256, digest(final));
  assert.equal(index.predecessorIndexSha256, digest(f.index));
  const archive = join(f.directory, "reconciliation");
  assert.deepEqual(await readFile(join(archive, "edge-entered.json")), f.raw);
  assert.deepEqual(await readFile(join(f.directory, "predecessor-index.json")), f.index);
  assert.equal(String((await lstat(join(archive, "lock"))).ino), f.binding.ino);
  await assert.rejects(readFile(f.lock), { code: "ENOENT" });
  await assert.rejects(finalizeRetainedEdge(f.input, {}));
});

for (const entry of [
  "lock",
  "state",
  "archive",
  "index",
  "missing proof",
  "wrong phase",
  "drift during verification",
  "bad auth",
  "foreign owner",
  "replay",
])
  test("retain shared lock on " + entry, async (t) => {
    const f = await setup(t);
    const change = async (path) => f.privateFile(path, "changed");
    const verify = async () => {
      if (entry === "drift during verification") await change(join(f.directory, "state.json"));
    };
    const authorize = async () => {
      if (entry === "bad auth") throw Error("denied");
    };
    if (entry === "lock") await change(f.lock);
    if (entry === "archive") await change(join(f.directory, "predecessor-index.json"));
    if (entry === "state") await change(join(f.directory, "state.json"));
    if (entry === "index") await change(join(f.root, "upgrade-index.json"));
    if (entry === "missing proof" || entry === "wrong phase") {
      const bad = { ...f.state };
      if (entry === "missing proof") delete bad.backupProofSha256;
      else bad.phase = "api-started";
      const data = bytes(bad);
      f.binding.stateSha256 = digest(data);
      await f.privateFile(join(f.directory, "state.json"), data);
    }
    if (entry === "foreign owner") f.binding.ino = "1";
    if (entry === "replay") await mkdir(join(f.directory, "reconciliation"), { mode: 0o700 });
    const before = await readFile(join(f.root, "upgrade-index.json"));
    await assert.rejects(finalizeRetainedEdge(f.input, { verify, authorize }));
    assert.deepEqual(await readFile(join(f.root, "upgrade-index.json")), before);
    assert.ok((await lstat(f.lock)).isFile());
  });
test("reject a substituted interrupted operation even if the state still matches its digest", async (t) => {
  const f = await setup(t);
  f.binding.operationSha256 = "b".repeat(64);
  await assert.rejects(verifyEdgeInterruption(f.root, f.binding));
});

test("reconciliation requires the original terminal failed run on main", async () => {
  const previous = {
    dispatch: { runId: "19", toolingSha: "b".repeat(40) },
    authorization: { actorId: "23" },
  };
  const run = {
    id: 19,
    run_attempt: 1,
    status: "completed",
    conclusion: "failure",
    head_sha: previous.dispatch.toolingSha,
    head_branch: "main",
    path: ".github/workflows/upgrade-platform.yml",
    event: "workflow_dispatch",
    repository: { full_name: "thevladbog/markiro" },
    actor: { id: 23 },
  };
  const check = (patch) =>
    verifyTerminalRollout(previous, "fixture", async (url, options) => {
      assert.equal(url, "https://api.github.com/repos/thevladbog/markiro/actions/runs/19");
      assert.equal(options.redirect, "error");
      return { ok: true, json: async () => ({ ...run, ...patch }) };
    });
  await check({});
  for (const patch of [
    { status: "in_progress" },
    { id: 20 },
    { run_attempt: 2 },
    { conclusion: "success" },
    { actor: { id: 22 } },
    { path: ".github/workflows/other.yml" },
    { head_sha: "c".repeat(40) },
    { head_branch: "dev" },
  ])
    await assert.rejects(check(patch));
});
