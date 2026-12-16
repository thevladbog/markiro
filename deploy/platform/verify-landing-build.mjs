import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyPublic } from "./landing-transport.mjs";

const manifest = await readFile("apps/landing/public/legal/artifacts.json");
await verifyPublic("preview", manifest, async (path) => {
  if (path === "/landing-version.txt") return Buffer.from("preview\n");
  return readFile(join(process.argv[2], path, path.endsWith("/") ? "index.html" : ""));
});
