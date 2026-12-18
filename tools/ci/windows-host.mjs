import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const shards = 3;
export function hostCommands(targets, shard) {
  assert.ok(Number.isInteger(shard) && shard >= 1 && shard <= shards);
  const names = [];
  for (const {
    kind: [kind],
    name,
  } of targets) {
    if (kind === "test") names.push(name);
    else assert.ok(["lib", "bin", "custom-build"].includes(kind), "Unhandled host target: " + kind);
  }
  names.sort();
  assert.ok(names.length >= shards && new Set(names).size === names.length);
  const tests = names.filter((_, index) => index % shards === shard - 1);
  const commands = [
    [...(shard === 1 ? ["--lib", "--bins"] : []), ...tests.flatMap((name) => ["--test", name])],
  ];
  // Cargo does not combine --doc with any other target selector.
  if (shard === 2) commands.push(["--doc"]);
  return commands;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = ["--locked", "--manifest-path", "apps/standalone/Cargo.toml"];
  const { packages } = JSON.parse(
    execFileSync("cargo", ["metadata", ...manifest, "--no-deps", "--format-version", "1"], {
      encoding: "utf8",
    }),
  );
  const host = packages.find((pkg) => pkg.name === "markiro-host");
  for (const args of hostCommands(host.targets, Number(process.argv[2]))) {
    console.log("Windows host targets:", args.join(" "));
    const result = spawnSync(
      "cargo",
      ["test", ...manifest, "-p", host.name, "--no-fail-fast", ...args],
      { stdio: "inherit" },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = 1;
  }
}
