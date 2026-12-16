import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { release } from "../landing-transport.mjs";

const archive = Buffer.from("site");
const digest = createHash("sha256").update(archive).digest("hex");
const id = "a".repeat(40) + "-123";
const other = "b".repeat(40) + "-124";
function setup() {
  let live = "bundled";
  const calls = [];
  return {
    mode: "publish",
    archive,
    digest,
    id,
    calls,
    current: () => live,
    remote(args, bytes) {
      const [action, old] = args;
      calls.push(action);
      if (action === "status") return live + "\n";
      assert.equal(old, live);
      if (action === "publish") {
        assert.equal(bytes, archive);
        live = id;
      } else if (action === "rollback") live = "bundled";
      else assert.fail(action);
    },
    advance() {
      live = other;
    },
    verify: async (value) => {
      assert.equal(value, live);
    },
  };
}
test("checks archive before writes and supports explicit rollback", async () => {
  const state = setup();
  await assert.rejects(release({ ...state, digest: "c".repeat(64) }));
  assert.equal(state.current(), "bundled");
  await release(state);
  assert.equal(state.current(), id);
  await release({ ...state, mode: "rollback" });
  assert.equal(state.current(), "bundled");
});
test("public mismatch reverts only this publication and checks the restored site", async () => {
  const state = setup();
  const checked = [];
  await assert.rejects(
    release({
      ...state,
      verify: async (value) => {
        checked.push(value);
        if (value === id) throw Error("bad PDF");
      },
    }),
    /bad PDF/,
  );
  assert.deepEqual(checked, [id, "bundled"]);
  assert.equal(state.current(), "bundled");
});
test("never rolls back a newer release on failure", async () => {
  const state = setup();
  await assert.rejects(
    release({
      ...state,
      verify: async () => {
        state.advance();
        throw Error("stale");
      },
    }),
    /stale/,
  );
  assert.equal(state.current(), other);
  assert.ok(!state.calls.includes("rollback"));
});
