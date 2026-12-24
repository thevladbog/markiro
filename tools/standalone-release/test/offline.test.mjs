import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Release downloads, Yandex backups and office True API operations use
// direct, guarded provider calls. Fail on every new network crate until
// its use has been reviewed and named here.

const text = async (path) => (await readFile(path, "utf8")).replaceAll("\r\n", "\n");

/** Every package name in the standalone workspace's Cargo.lock, once each, sorted. */
function lockedCrates(lock) {
  return [...new Set([...lock.matchAll(/^name = "([^"]+)"$/gmu)].map((match) => match[1]))].sort();
}

/** Crates that speak a network protocol, resolve names or wrap sockets and TLS. */
const NETWORK =
  /^(?:reqwest|ureq|curl.*|isahc|surf|attohttpc|hyper.*|h2|h3.*|quinn.*|tungstenite|tokio-tungstenite|async-tungstenite|.*websocket.*|native-tls|openssl.*|hickory.*|trust-dns.*|axum.*|tower-http|tokio-rustls|rustls.*|webpki.*|socket2|mio|if-addrs|url|cookie(?!-factory$).*|ipnet|tauri-plugin-.*|tokio-native-tls|async-native-tls|sentry.*|opentelemetry.*|tonic.*|lettre|minreq|tiny_http|actix.*|warp|ssh2|git2|ws|wiremock)$/u;

// What the workspace links today: the host's own HTTPS server (axum, hyper,
// tokio-rustls), the shell's client pinned to that host (reqwest with
// rustls; quinn and the platform verifier come with reqwest and are never
// used: the client speaks HTTP/1.1 and HTTP/2 over a pinned certificate),
// optional Yandex backup and office True API requests (the same reqwest stack),
// the host's listing of its own addresses (if-addrs) and the single-instance
// plugin (a local pipe, no network). Wiremock is test-only and enables h2.
// Cargo.lock includes both the release and test dependencies.
const KNOWN = [
  "axum",
  "axum-core",
  "cookie",
  "h2",
  "hyper",
  "hyper-rustls",
  "hyper-util",
  "if-addrs",
  "ipnet",
  "mio",
  "openssl-probe",
  "quinn",
  "quinn-proto",
  "quinn-udp",
  "reqwest",
  "rustls",
  "rustls-native-certs",
  "rustls-pki-types",
  "rustls-platform-verifier",
  "rustls-platform-verifier-android",
  "rustls-webpki",
  "socket2",
  "tauri-plugin-single-instance",
  "tokio-rustls",
  "tower-http",
  "url",
  "webpki-root-certs",
  "wiremock",
];

test("cookie-factory is a binary serializer, not an HTTP cookie crate", () => {
  assert.equal(NETWORK.test("cookie-factory"), false);
  assert.equal(NETWORK.test("cookie"), true);
  assert.equal(NETWORK.test("cookie_store"), true);
  assert.equal(NETWORK.test("cookie-factory-network"), true);
});

test("the standalone workspace links no network crate beyond the ones it has", async () => {
  const crates = lockedCrates(await text("apps/standalone/Cargo.lock"));
  assert.deepEqual(
    crates.filter((name) => NETWORK.test(name)),
    KNOWN,
  );
});

test("no updater and no HTTP plugin in the shell, the host or the webview", async () => {
  for (const path of ["apps/standalone/src-tauri/Cargo.toml", "apps/standalone/host/Cargo.toml"]) {
    assert.doesNotMatch(await text(path), /tauri-plugin-(?:updater|http|upload|websocket)/u, path);
  }
  const webview = JSON.parse(await text("apps/standalone/package.json"));
  const dependencies = Object.keys({ ...webview.dependencies, ...webview.devDependencies });
  assert.deepEqual(
    dependencies.filter((name) => /^@tauri-apps\/plugin-/u.test(name)),
    [],
  );
  for (const path of [
    "apps/standalone/src-tauri/tauri.conf.json",
    "apps/standalone/src-tauri/tauri.installer.conf.json",
  ]) {
    const config = JSON.parse(await text(path));
    assert.equal(config.plugins?.updater, undefined, path);
    assert.equal(config.bundle?.createUpdaterArtifacts, undefined, path);
  }
});

test("a per-machine installation can supply WebView2 without network access", async () => {
  const base = JSON.parse(await text("apps/standalone/src-tauri/tauri.conf.json"));
  const installer = JSON.parse(await text("apps/standalone/src-tauri/tauri.installer.conf.json"));
  const offline = JSON.parse(await text("apps/standalone/src-tauri/tauri.offline.conf.json"));
  const windows = { ...base.bundle.windows, ...installer.bundle.windows };
  assert.equal(windows.nsis.installMode, "perMachine");
  assert.equal(windows.webviewInstallMode?.type ?? "downloadBootstrapper", "downloadBootstrapper");
  // Only runtime delivery may differ. Roles, downgrade policy and the host stay identical.
  assert.deepEqual(offline, {
    bundle: { windows: { webviewInstallMode: { type: "offlineInstaller", silent: true } } },
  });
});

test("the guide for IT documents the opt-in outbound paths", async () => {
  const guide = await text("docs/runbooks/standalone-install.md");
  assert.match(
    guide,
    /Исходящих соединений в интернет нет без подключения копий на Яндекс Диск, явной проверки или скачивания обновлений, либо действий пользователя в офисе, требующих обращения к «Честному знаку»/u,
  );
  for (const origin of ["https://markirovka.crpt.ru", "https://markirovka.sandbox.crptech.ru"]) {
    assert.ok(guide.includes(origin), origin);
  }
});
