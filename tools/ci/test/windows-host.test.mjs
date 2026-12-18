import assert from "node:assert/strict";
import test from "node:test";
import { hostCommands } from "../windows-host.mjs";

test("split Cargo targets without dropping or duplicating integration, unit or doc tests", () => {
  const targets = ["z", "b", "a", "q", "x", "d", "y"].map((name) => ({ kind: ["test"], name }));
  const plans = [1, 2, 3].map((shard) => hostCommands(targets, shard));
  assert.deepEqual(
    plans,
    [1, 2, 3].map((shard) => hostCommands([...targets].reverse(), shard)),
  );
  const args = plans.flat(2);
  assert.deepEqual(
    args.flatMap((arg, i) => (arg === "--test" ? [args[i + 1]] : [])).sort(),
    targets.map((t) => t.name).sort(),
  );
  for (const flag of ["--lib", "--bins", "--doc"])
    assert.equal(args.filter((arg) => arg === flag).length, 1);
  assert.ok(plans.every((plan) => plan.some((command) => command.includes("--test"))));
  assert.throws(() => hostCommands([], 1));
  assert.throws(() => hostCommands(targets, 4));
  assert.throws(() => hostCommands([...targets, { kind: ["example"], name: "new" }], 1));
});
