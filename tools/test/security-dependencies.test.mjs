import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

const lock = load(readFileSync(new URL("../../pnpm-lock.yaml", import.meta.url), "utf8"));

// Patched floors from the 2026 GitHub Security triages.
// Check every resolved copy: a direct upgrade alone can leave an unsafe
// transitive copy.
const patched = {
  "better-auth": "1.7.7", // GHSA-965c-763c-88jm, GHSA-r4xp-prcw-77qf, GHSA-q84f-53jg-9ppm
  "@better-auth/drizzle-adapter": "1.7.7", // GHSA-44jh-23m7-hpcf
  "@better-auth/kysely-adapter": "1.7.0", // GHSA-44jh-23m7-hpcf
  // 7.3.2 also covers GHSA-98hj-9722-w3j8
  // GHSA-26w7-cxv4-gfx2, GHSA-376h-93r7-7g6f, GHSA-mpr7-6m5w-76rw
  astro: "7.4.7", // GHSA-r3h5-4585-7x3w, GHSA-mh32-jxcr-mh9f
  sharp: "0.35.5", // GHSA-rgj7-g3m4-5g8c, GHSA-wq5f-xc86-pv6w
  // 16.3.6: GHSA-2xp9-vwfh-vxw4, p293-qw3h-jr36, vcvr-r3jv-pc5j; 16.3.8: cjq9-62q9-8jv4,
  // mcj8-r9mp-w47p, f87g-xv8r-7p7x, 39w2-rjm5-chcv, 4jqv-mc3x-m676, 3w37-wq28-93x7, h694-7cp9-m8p3
  // GHSA-2464-fhr4-w9xw, GHSA-673q-mjm6-r5xr, GHSA-p3m5-59mp-jv5r
  next: "16.4.5", // GHSA-rhh4-g77r-r9qj
  // 10.0.9 also covers GHSA-prgh-xp8r-p3m5, v53p-9fqp-m79j, 8vvx-rff5-p5rq, 6vj9-mwq6-2f5v
  // 10.0.10 also covers GHSA-8m3c-c648-2xjj, GHSA-g57g-f23g-4646, GHSA-39m8-27wv-hr27
  nodemailer: "10.1.4", // GHSA-85x2-q946-cp5h, GHSA-m943-m63m-w62w, GHSA-8c8m-p3m8-cjg8
  // 2.4.0 also covers GHSA-wc9g-mqfw-jrwm, qvfw-j98x-7q72, 535w-7cp7-47q4, qfvm-cv95-jqjf
  // 2.4.0 also covers GHSA-3pph-fpjx-jg34
  multer: "2.5.0", // GHSA-q7qp-rjg7-q26m
  // 6.16.0 also covers GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g
  qs: "6.16.1", // GHSA-6pq8-jhm2-2vcw
  svgo: "4.1.0", // GHSA-4vpr-x523-8j87, GHSA-w27v-7q3p-w38r
  "proxy-addr": "2.0.8", // GHSA-jqcg-44mw-7w3h
  "@vue/server-renderer": "3.5.42", // GHSA-g2v6-rqmx-r4w6
  // 5.9.3 also covers GHSA-mcm9-63f2-9j32, wf3x-273g-mvxv, x5rw-q4pp-hg5g, 4q55-j62x-fr9h, 9rgm-9g3h-6x36
  devalue: "5.9.3", // GHSA-j22f-vq7h-c4qm, GHSA-hx4r-w6wj-j8fg
  // 3.1.8 also covers GHSA-58mr-gqgx-xq4g, GHSA-qw65-cvwx-89v3, GHSA-hrr3-gc8f-f4qj
  "fast-uri": "3.1.9", // GHSA-333x-w4r6-6crp, wjr9-j795-jxcr, xhq7-xmqj-769h, w74x-v6f9-j3xg
  // 10.7.1 also covers GHSA-j6r3-76f7-8jcv, h3mg-xc3c-68pw, rpw4-54j3-4h4q, 2vr4-cq9g-pvrc
  "ip-address": "10.7.4", // GHSA-rxp7-6hxx-x8q5
  "brace-expansion": "5.0.12", // GHSA-q2hr-2g5m-vwhr
  "engine.io": "6.6.13", // GHSA-c8pq-854x-25q2, GHSA-v775-f652-7rv6
  "react-router": "8.5.1", // GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj
  "fast-xml-parser": "5.12.1", // GHSA-7cfw-w2rf-f3jc
  "cross-spawn": "7.1.1", // GHSA-ghv9-86vm-4v8m, GHSA-w3gc-668g-rf8f
  "css-what": "8.1.0", // GHSA-2xp8-p559-r942, GHSA-4x64-245j-54h4, GHSA-9j36-46c5-8qff
  glob: "14.0.6", // GHSA-c6wh-w8c3-cv3g
  minimatch: "11.0.8", // GHSA-c859-jr93-m5j4
  terser: "5.51.3", // GHSA-6jpm-p5cq-9q44
  ws: "8.23.0", // GHSA-37g9-w4hg-h9qr
  semver: "7.8.6", // GHSA-rfgr-cjwv-66j6
  // 7.29.1 also covers GHSA-rfgv-xxqx-mfg5, GHSA-w293-vg96-wgc3 and seven lower advisories
  undici: "7.30.1", // GHSA-xjj6-f33q-929c, GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472
  "js-yaml": "5.4.1", // GHSA-r3ph-w7gj-g6xm
  // 15.0.1 also covers GHSA-253c-mchw-3w2r, 15.0.2 GHSA-r7fv-28h4-cvq7
  "markdown-it": "15.0.3", // GHSA-vfgh-jcmw-g37q, GHSA-gfr2-rv44-r23c
  "smol-toml": "1.9.0", // GHSA-r4xh-jqrq-34v2
  zod: "4.6.6", // GHSA-mrhx-c7xc-m3w5
  "body-parser": "2.4.0", // GHSA-27r3-jxmh-p828
  "serialize-javascript": "7.1.3", // GHSA-m5mm-p8h7-m29v
  // 2.18.0 also covers GHSA-x3q4-9hxx-gx8m, GHSA-cv27-6wvh-8x7j
  "sanitize-html": "2.18.0", // GHSA-374f-7chj-9948
  // 8.2.4 also covers GHSA-587h-7wmj-h5pm, r825-w8mm-5pxw (bundled launch-editor), rq7h-c2jc-7f22, 9jrq-w75r-8gcw
  // GHSA-p4f5-76q4-ffq7 also affects Vite 8.3.0–8.3.6. The fix is in
  // Rolldown, so check the resolved bundler as well as the Vite version.
  vite: "8.3.7", // GHSA-698v-4r3x-3vcv, GHSA-vfpm-58rq-9qcg
  rolldown: "1.2.17", // GHSA-p4f5-76q4-ffq7
  "@vitest/mocker": "4.1.12", // GHSA-xp26-3454-mjgp, GHSA-qxg6-89mg-rqv8
  "source-map-js": "1.2.2", // GHSA-68fv-2mgg-jv7q
  // No release is named as patched; 4.3.0 is the first outside the <=4.2.0 range.
  "http-cache-semantics": "4.3.0", // GHSA-ch52-4w7c-c8xp
};

for (const [name, minimum] of Object.entries(patched)) {
  test(`all resolved ${name} copies meet the reviewed security floor ${minimum}`, () => {
    const versions = Object.keys(lock.packages)
      .filter((key) => key.startsWith(`${name}@`))
      .map((key) => key.slice(name.length + 1));
    for (const version of versions) {
      assert.match(version, /^\d+\.\d+\.\d+$/, `review non-stable ${name}@${version}`);
      // fork-ts-checker requires the separately patched minimatch 3 API.
      if (name === "minimatch" && version === "3.1.5") {
        assert.ok(
          lock.patchedDependencies["minimatch@3.1.5"],
          "minimatch 3 needs the named expand export",
        );
        continue;
      }
      const floor = name === "semver" && version.startsWith("6.") ? "6.3.2" : minimum;
      assert.ok(
        version.localeCompare(floor, "en", { numeric: true }) >= 0,
        `${name}@${version} is below patched ${floor}`,
      );
    }
  });
}

test("production browser tooling uses patched ws on both major lines", () => {
  const browser = load(
    readFileSync(new URL("../production-browser/pnpm-lock.yaml", import.meta.url), "utf8"),
  );
  for (const key of Object.keys(browser.packages)) {
    if (!key.startsWith("ws@")) continue;
    const version = key.slice(3);
    const floor = version.startsWith("7.") ? "7.5.14" : patched.ws;
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.ok(version.localeCompare(floor, "en", { numeric: true }) >= 0, key);
  }
});

// Pin the independently upgradeable journal export to the patched major.
test("signer journal meets the reviewed zip security floor 9.0.5", () => {
  const manifest = readFileSync(
    new URL("../../apps/signer/signer-core/Cargo.toml", import.meta.url),
    "utf8",
  );
  const version = /^zip = \{ version = "=(\d+\.\d+\.\d+)", default-features = false \}/m.exec(
    manifest,
  )?.[1];
  assert.ok(
    version?.localeCompare("9.0.5", "en", { numeric: true }) >= 0,
    `signer journal zip@${version} is below patched 9.0.5`,
  );
});

// RustSec finds advisories that are not always present in GitHub's alert set.
// Check every locked copy across the applications and the standalone printer harness.
const patchedCrates = {
  zip: "9.0.5", // GHSA-m665-v7pm-7grj, including the Tauri updater
  cookie: "0.18.3", // GHSA-8wcq-xq25-7fhm
  glib: "0.20.0", // GHSA-wrw7-89jp-8q8g
  rsa: "0.10.0", // GHSA-c38w-74pg-36hr, previously pulled in by the optional SQLx MySQL driver
  rustls: "0.23.46", // GHSA-c8m5-c952-6cm4 and related October TLS advisories
  "rustls-webpki": "0.103.16", // RUSTSEC-2026-0382
  "webpki-root-certs": "1.0.10", // RUSTSEC-2026-0383
  "quinn-proto": "0.11.19", // RUSTSEC-2026-0523, 0524
  "quinn-udp": "0.5.16", // RUSTSEC-2026-0538
  "crypto-bigint": "0.7.6", // RUSTSEC-2026-0387
  "curve25519-dalek": "5.1.0", // RUSTSEC-2026-0620
  "libsqlite3-sys": "0.39.0", // RUSTSEC-2026-0459
  rustix: "1.1.6", // RUSTSEC-2026-0486
  serde_json: "1.0.157", // RUSTSEC-2026-0649, 0650, 0659
  url: "2.5.9", // RUSTSEC-2026-0592
  "event-listener": "5.4.2", // RUSTSEC-2026-0221
  tokio: "1.53.3", // RUSTSEC-2026-0386
  rkyv: "0.8.17", // RUSTSEC-2026-0235; old copy removed via rust_decimal
};
for (const path of [
  "apps/signer/Cargo.lock",
  "apps/station/src-tauri/Cargo.lock",
  "apps/standalone/Cargo.lock",
  "tools/station-printer-tests/Cargo.lock",
]) {
  test(`${path} meets reviewed RustSec security floors`, () => {
    const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
    for (const block of source.split("[[package]]")) {
      const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
      const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
      const minimum =
        name === "quinn-udp" && version?.startsWith("0.6.") ? "0.6.3" : patchedCrates[name];
      if (!minimum) continue;
      assert.match(version ?? "", /^\d+\.\d+\.\d+$/, `review non-stable ${name}@${version}`);
      assert.ok(
        version?.localeCompare(minimum, "en", { numeric: true }) >= 0,
        `${name}@${version} is below patched ${minimum}`,
      );
    }
  });
}
