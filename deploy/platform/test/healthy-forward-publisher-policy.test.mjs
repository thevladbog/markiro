import assert from "node:assert/strict";
import test from "node:test";
import { createPlatformManifest } from "../release-manifest.mjs";
import { validateHealthyForwardPublisherDelta } from "../host/healthy-forward-publisher-policy.mjs";

const repository = "thevladbog/markiro";
const identity = { repository, repositoryId: "1", ownerId: "2" };
const legacy = {
  product: "handheld",
  environment: "handheld-release",
  workflowRef: `${repository}/.github/workflows/handheld-release.yml@refs/heads/main`,
  workflowSha: "a".repeat(40),
  subject: `repo:${repository}:environment:handheld-release`,
};

function fixtures(products = ["handheld", "standalone"]) {
  const approved = {
    ...identity,
    workflows: products.map((product) => {
      const environment = `${product}-stable-publisher`;
      const workflowRef = `${repository}/.github/workflows/${product}-stable-release.yml@refs/tags/${product}-publisher-v1`;
      return {
        product,
        mode: "pinned-tag",
        environment,
        workflowRef,
        jobWorkflowRef: workflowRef,
        workflowSha: "b".repeat(40),
        jobWorkflowSha: "b".repeat(40),
        subject: `repo:${repository}:environment:${environment}`,
      };
    }),
  };
  const manifest = createPlatformManifest({
    sourceSha: "c".repeat(40),
    toolingSha: "c".repeat(40),
    apiDigest: `sha256:${"c".repeat(64)}`,
    edgeDigest: `sha256:${"d".repeat(64)}`,
    createdAt: "2026-11-12T16:00:00.000Z",
    workflowRunId: "123",
  });
  const before = {
    MARKIRO_SOURCE_SHA: "a".repeat(40),
    MARKIRO_TOOLING_SHA: "a".repeat(40),
    MARKIRO_API_IMAGE_DIGEST: `sha256:${"a".repeat(64)}`,
    MARKIRO_PLATFORM_EDGE_IMAGE_DIGEST: `sha256:${"b".repeat(64)}`,
    MARKIRO_RELEASES_BUCKET: "markiro-releases",
    DATABASE_URL: "postgres://synthetic-password@postgres/platform",
    RELEASE_CATALOG_S3_ENDPOINT: "https://s3.twcstorage.ru",
    RELEASE_CATALOG_S3_REGION: "ru-1",
    RELEASE_CATALOG_S3_BUCKET: "markiro-releases",
    RELEASE_CATALOG_S3_ACCESS_KEY_ID: "fixture",
    RELEASE_CATALOG_S3_SECRET_ACCESS_KEY: "private-fixture",
    RELEASE_CATALOG_CACHE_DIR: "/opt/markiro-platform/release-catalog/cache",
    RELEASE_CATALOG_JOURNAL_DIR: "/opt/markiro-platform/release-catalog/journal",
    RELEASE_CATALOG_CACHE_BYTES: "1048576",
    RELEASE_CATALOG_OBJECT_BYTES: "524288",
    RELEASE_CATALOG_DISK_RESERVE_BYTES: "1048576",
    RELEASE_CATALOG_DOWNLOADS: "2",
    RELEASE_CATALOG_TIMEOUT_MS: "30000",
    RELEASE_CATALOG_WRITERS_ENABLED: "true",
    RELEASE_CATALOG_PUBLISHERS_JSON: JSON.stringify({ ...identity, workflows: [legacy] }),
  };
  const after = {
    ...before,
    MARKIRO_SOURCE_SHA: manifest.sourceSha,
    MARKIRO_TOOLING_SHA: manifest.toolingSha,
    MARKIRO_API_IMAGE_DIGEST: manifest.api.split("@")[1],
    MARKIRO_PLATFORM_EDGE_IMAGE_DIGEST: manifest.edge.split("@")[1],
    RELEASE_CATALOG_PUBLISHERS_JSON: JSON.stringify({
      ...identity,
      workflows: [legacy, ...approved.workflows],
    }),
  };
  return { before, after, manifest, approved };
}

test("binds the image pair and adds only the two approved publisher pins", () => {
  const { before, after, manifest, approved } = fixtures();
  assert.doesNotThrow(() =>
    validateHealthyForwardPublisherDelta(before, after, manifest, approved),
  );
  const wrongImage = { ...after, MARKIRO_API_IMAGE_DIGEST: before.MARKIRO_API_IMAGE_DIGEST };
  assert.throws(() => validateHealthyForwardPublisherDelta(before, wrongImage, manifest, approved));
});

test("admits either reviewed stable publisher separately", () => {
  for (const product of ["handheld", "standalone"]) {
    const { before, after, manifest, approved } = fixtures([product]);
    assert.doesNotThrow(() =>
      validateHealthyForwardPublisherDelta(before, after, manifest, approved),
    );
  }
});

test("rejects empty approval and multiple approved tags for one product", () => {
  const empty = fixtures([]);
  assert.throws(() =>
    validateHealthyForwardPublisherDelta(empty.before, empty.after, empty.manifest, empty.approved),
  );

  const { before, after, manifest, approved } = fixtures(["handheld", "handheld"]);
  const duplicate = approved.workflows[1];
  duplicate.workflowRef = duplicate.jobWorkflowRef = duplicate.workflowRef.replace(/-v1$/u, "-v2");
  after.RELEASE_CATALOG_PUBLISHERS_JSON = JSON.stringify({
    ...identity,
    workflows: [legacy, ...approved.workflows],
  });
  assert.throws(() => validateHealthyForwardPublisherDelta(before, after, manifest, approved));
});

test("refuses changes to the database, storage credentials, or writer switch without exposing values", () => {
  const { before, after, manifest, approved } = fixtures();
  for (const patch of [
    { DATABASE_URL: "postgres://replacement-private-value@postgres/platform" },
    { RELEASE_CATALOG_S3_SECRET_ACCESS_KEY: "replacement-private-value" },
    { RELEASE_CATALOG_WRITERS_ENABLED: "false" },
  ]) {
    assert.throws(
      () =>
        validateHealthyForwardPublisherDelta(before, { ...after, ...patch }, manifest, approved),
      (error) =>
        error.code === "ERR_HEALTHY_FORWARD_PUBLISHER_DELTA" && !error.message.includes("private"),
    );
  }
});

test("refuses to replace a legacy publisher or admit an unapproved stable tag", () => {
  const { before, after, manifest, approved } = fixtures();
  for (const edit of [
    (config) => {
      config.workflows[0].workflowSha = "e".repeat(40);
    },
    (config) => {
      config.workflows[1].workflowSha = config.workflows[1].jobWorkflowSha = "e".repeat(40);
    },
    (config) => {
      config.workflows.pop();
    },
  ]) {
    const config = JSON.parse(after.RELEASE_CATALOG_PUBLISHERS_JSON);
    edit(config);
    assert.throws(() =>
      validateHealthyForwardPublisherDelta(
        before,
        {
          ...after,
          RELEASE_CATALOG_PUBLISHERS_JSON: JSON.stringify(config),
        },
        manifest,
        approved,
      ),
    );
  }
});

test("a verified successor may retain the complete publisher configuration unchanged", () => {
  const { after, manifest, approved, before } = fixtures();
  const retainedPolicy = after.RELEASE_CATALOG_PUBLISHERS_JSON;
  const live = { ...before, RELEASE_CATALOG_PUBLISHERS_JSON: retainedPolicy };
  const noNewPins = { ...approved, workflows: [] };
  const refusal = { code: "ERR_HEALTHY_FORWARD_PUBLISHER_DELTA" };

  assert.throws(
    () => validateHealthyForwardPublisherDelta(live, after, manifest, noNewPins),
    refusal,
  );
  assert.doesNotThrow(() =>
    validateHealthyForwardPublisherDelta(live, after, manifest, noNewPins, {
      allowUnchanged: true,
    }),
  );

  for (const [candidate, approval] of [
    [after, approved],
    [after, { ...noNewPins, ownerId: "3" }],
    [
      { ...after, RELEASE_CATALOG_PUBLISHERS_JSON: before.RELEASE_CATALOG_PUBLISHERS_JSON },
      noNewPins,
    ],
    [{ ...after, RELEASE_CATALOG_PUBLISHERS_JSON: retainedPolicy + " " }, noNewPins],
    [{ ...after, MARKIRO_API_IMAGE_DIGEST: before.MARKIRO_API_IMAGE_DIGEST }, noNewPins],
    [{ ...after, RELEASE_CATALOG_WRITERS_ENABLED: "false" }, noNewPins],
  ]) {
    assert.throws(
      () =>
        validateHealthyForwardPublisherDelta(live, candidate, manifest, approval, {
          allowUnchanged: true,
        }),
      refusal,
    );
  }

  assert.throws(
    () =>
      validateHealthyForwardPublisherDelta(before, after, manifest, approved, {
        allowUnchanged: true,
      }),
    refusal,
  );
});

const pairedSha = "b67e31fe3de45d727b502d8db6ebd6d8287f9afe";

function pendingStandalone() {
  const { before, after, manifest, approved } = fixtures();
  for (const pin of approved.workflows) pin.workflowSha = pin.jobWorkflowSha = pairedSha;
  const [handheld, standalone] = approved.workflows;
  const policy = (workflows) => JSON.stringify({ ...identity, workflows });
  before.RELEASE_CATALOG_PUBLISHERS_JSON = policy([legacy, handheld]);
  after.RELEASE_CATALOG_PUBLISHERS_JSON = policy([legacy, handheld, standalone]);
  approved.workflows = [standalone];
  return { before, after, manifest, approved, handheld, standalone, policy };
}

test("a successor can add just the missing standalone v1 publisher alongside handheld v1", () => {
  const { before, after, manifest, approved } = pendingStandalone();
  assert.doesNotThrow(() =>
    validateHealthyForwardPublisherDelta(before, after, manifest, approved, {
      allowUnchanged: true,
    }),
  );
});

test("successor admission is explicit, append-only and bound to the reviewed pair", () => {
  const { before, after, manifest, approved, handheld, standalone, policy } = pendingStandalone();
  const refused = (current, candidate, pins) =>
    assert.throws(
      () =>
        validateHealthyForwardPublisherDelta(
          { ...before, RELEASE_CATALOG_PUBLISHERS_JSON: policy(current) },
          { ...after, RELEASE_CATALOG_PUBLISHERS_JSON: policy(candidate) },
          manifest,
          { ...approved, workflows: pins },
          { allowUnchanged: true },
        ),
      { code: "ERR_HEALTHY_FORWARD_PUBLISHER_DELTA" },
    );
  const live = [legacy, handheld];
  const next = [...live, standalone];
  refused(live, next, []);
  refused(live, live, [standalone]);
  refused(live, [legacy, standalone], [standalone]);
  refused(live, [handheld, legacy, standalone], [standalone]);
  refused([legacy], [legacy, standalone], [standalone]);
  refused([legacy, standalone], [legacy, standalone, handheld], [handheld]);
  refused(next, next, [standalone]);
  const v2 = standalone.workflowRef.replace(/-v1$/u, "-v2");
  const otherTag = { ...standalone, workflowRef: v2, jobWorkflowRef: v2 };
  refused([...live, otherTag], [...live, otherTag, standalone], [standalone]);
  for (const pin of [
    otherTag,
    { ...standalone, workflowSha: "e".repeat(40), jobWorkflowSha: "e".repeat(40) },
    { ...standalone, jobWorkflowSha: "e".repeat(40) },
    {
      ...standalone,
      subject: "repo:thevladbog@2/markiro@1:environment:standalone-stable-publisher",
    },
    { ...standalone, extra: true },
  ])
    refused(live, [...live, pin], [pin]);
  const other = { ...handheld, workflowSha: "e".repeat(40), jobWorkflowSha: "e".repeat(40) };
  refused([legacy, other], [legacy, other, standalone], [standalone]);
  assert.throws(
    () =>
      validateHealthyForwardPublisherDelta(
        before,
        { ...after, RELEASE_CATALOG_WRITERS_ENABLED: "false" },
        manifest,
        approved,
        { allowUnchanged: true },
      ),
    { code: "ERR_HEALTHY_FORWARD_PUBLISHER_DELTA" },
  );
});
