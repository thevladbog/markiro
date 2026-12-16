import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { writePrivateFile } from "./host/files.mjs";
import { pinnedSshArguments, verifyHostPin } from "./recovery-transport.mjs";

const version = /^[a-f0-9]{40}-[1-9][0-9]{0,18}$/u;
const isSite = (id) => id === "bundled" || version.test(id);
function check(ok, message = "Invalid landing release input") {
  if (!ok) throw new Error(message);
}
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export function command(args) {
  const [mode, old, id, digest] = args;
  check(args.every((s) => typeof s === "string" && !/[^a-z0-9-]/u.test(s)));
  check(
    (args.length === 1 && mode === "status") ||
      (args.length === 2 && mode === "rollback" && version.test(old)) ||
      (args.length === 4 &&
        mode === "publish" &&
        isSite(old) &&
        version.test(id) &&
        /^[a-f0-9]{64}$/u.test(digest)),
  );
  return (
    "exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent LANG=C /usr/bin/docker --host unix:///var/run/docker.sock exec -i --user 10001:10001 markiro-platform-edge-1 /usr/bin/markiro-landing " +
    args.join(" ")
  );
}

async function get(path) {
  const response = await fetch("https://markiro.app" + path, {
    redirect: "error",
    headers: { "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(20000),
  });
  check(response.status === 200, "Public check failed for " + path);
  return Buffer.from(await response.arrayBuffer());
}

export async function verifyPublic(id, expected, request = get) {
  const read = async (p) => (await request(p)).toString("utf8");
  check((await read("/landing-version.txt")) === id + "\n", "Public revision differs");
  const manifest = await request("/legal/artifacts.json");
  if (expected) check(manifest.equals(expected), "Public legal manifest differs");
  const files = JSON.parse(manifest);
  const sitemap = await read("/sitemap.xml");
  const routes = [
    ...sitemap.matchAll(
      /<loc>https:\/\/markiro\.app(\/(?:instruktsii|en\/instructions)\/[a-z0-9-]+\/)<\/loc>/gu,
    ),
  ].map((m) => m[1]);
  const hubs = [await read("/instruktsii/"), await read("/en/instructions/")];
  check(
    (await read("/")).includes("Markiro") &&
      routes.length > 0 &&
      Array.isArray(files) &&
      files.length > 0,
  );
  const pdfs = new Set();
  const tasks = files.map((file) => async () => {
    check(/^[A-Za-z0-9_.-]+\.(?:pdf|docx)$/u.test(file.fileName));
    const path = "/legal/files/" + file.fileName;
    const bytes = await request(path);
    check(
      bytes.length === file.bytes && sha256(bytes) === file.sha256,
      "Content mismatch for " + path,
    );
    if (file.code.startsWith("MKR-INS-") && file.kind === "pdfa-2b") pdfs.add(path);
  });
  const pages = [];
  for (const route of routes)
    tasks.push(async () => {
      check(
        hubs[Number(route.startsWith("/en/"))].includes('href="' + route + '"'),
        "Missing hub link " + route,
      );
      pages.push(await read(route));
    });
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (tasks.length) await tasks.shift()();
    }),
  );
  check(
    pdfs.size > 0 &&
      pages.every((page) => [...pdfs].some((pdf) => page.includes('href="' + pdf + '"'))),
    "Missing instruction PDF link",
  );
  check(
    (await read("/landing-version.txt")) === id + "\n",
    "Public revision changed during verification",
  );
  console.log("Verified", id, routes.length, "instructions and", files.length, "legal files");
}

export async function release({
  remote,
  mode,
  id,
  digest,
  archive,
  manifest,
  verify = verifyPublic,
}) {
  const status = () => {
    const text = remote(["status"]);
    const value = text.trim();
    check(isSite(value) && text === value + "\n", "Unexpected edge response");
    return value;
  };
  const before = status();
  console.log("Previous landing:", before);
  if (mode === "rollback") {
    remote(["rollback", before]);
    const restored = status();
    check(restored !== before);
    await verify(restored);
    return;
  }
  check(mode === "publish" && version.test(id) && id !== before && sha256(archive) === digest);
  try {
    remote(["publish", before, id, digest], archive);
    await verify(id, manifest);
  } catch (error) {
    if (status() === id) {
      remote(["rollback", id]);
      check(status() === before, "Unable to confirm rollback");
      console.log("Reverted landing to", before);
      await verify(before);
    }
    throw error;
  }
}

async function main() {
  const input = [];
  for await (const data of process.stdin) input.push(data);
  const values = Buffer.concat(input).toString().split("\0");
  check(values.length === 10 && values.pop() === "");
  const [host, port, user, privateKey, hosts, mode, id, digest, file] = values;
  check(version.test(id) && ["publish", "rollback"].includes(mode));
  let archive;
  if (mode === "publish") {
    check((await stat(file)).size <= 160 * 1024 * 1024);
    archive = await readFile(file);
    check(sha256(archive) === digest, "Artifact digest mismatch");
  }
  const manifest = await readFile("apps/landing/public/legal/artifacts.json");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "markiro-landing-")));
  try {
    const target = {
      host,
      port,
      user,
      identityFile: join(dir, "identity"),
      knownHostsFile: join(dir, "known-hosts"),
    };
    const args = pinnedSshArguments(target);
    await writePrivateFile(dir, "identity", Buffer.from(privateKey + "\n"));
    await writePrivateFile(dir, "known-hosts", Buffer.from(hosts + "\n"));
    await verifyHostPin(target);
    const remote = (op, bytes) => {
      const result = spawnSync("/usr/bin/ssh", [...args, command(op)], {
        input: bytes ?? Buffer.alloc(0),
        env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", LANG: "C" },
        timeout: 180000,
        maxBuffer: 16384,
      });
      check(!result.error && result.status === 0, "Edge command failed: " + op[0]);
      return result.stdout.toString();
    };
    await release({
      remote,
      mode,
      id,
      digest,
      archive,
      manifest,
      verify: async (...params) => {
        for (let i = 0; ; i++) {
          try {
            return await verifyPublic(...params);
          } catch (error) {
            if (i === 2) throw error;
            await delay(2500);
          }
        }
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(
      "Landing release failed.",
      /^(Public |Edge command |Artifact digest |Content mismatch |Missing (?:hub|instruction))/.test(
        error.message,
      )
        ? error.message
        : "Confirm the active revision before retrying.",
    );
    process.exitCode = 1;
  });
}
