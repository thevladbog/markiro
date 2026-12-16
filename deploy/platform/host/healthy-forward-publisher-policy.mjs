import { canonical, ensure, keys, plain } from "../backup/schemas.mjs";
import { validateCatalogConfig } from "../catalog-config.mjs";
import { parsePlatformManifest } from "../release-manifest.mjs";

const publisherKey = "RELEASE_CATALOG_PUBLISHERS_JSON";
const products = ["handheld", "standalone"];
const pinFields = [
  "mode",
  "product",
  "environment",
  "subject",
  "workflowRef",
  "workflowSha",
  "jobWorkflowRef",
  "jobWorkflowSha",
];
const repositoryFields = ["repository", "repositoryId", "ownerId"];

function readEnvironment(input) {
  const value = plain(input);
  ensure(value && typeof value === "object" && !Array.isArray(value));
  for (const [name, entry] of Object.entries(value)) {
    ensure(/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name));
    ensure(typeof entry === "string" && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(entry));
  }
  ensure(validateCatalogConfig(value));
  return value;
}

// Both protected v1 tags point at the same reviewed publisher code. This is
// independent of the platform images and of the Windows product being signed.
const publisherV1 = "b67e31fe3de45d727b502d8db6ebd6d8287f9afe";

function verifyStandaloneAddition(previous, additions) {
  ensure(additions.length === 1 && !previous.workflows.some((w) => w.product === "standalone"));
  const ref = (product) =>
    `${previous.repository}/.github/workflows/${product}-stable-release.yml@refs/tags/${product}-publisher-v1`;
  const handheld = previous.workflows.find(
    (w) => w.mode === "pinned-tag" && w.workflowRef === ref("handheld"),
  );
  const [pin] = additions;
  // validateCatalogConfig already checks the environment, job ref/SHA and
  // subject syntax. Keep the same repository identity format as the live pin.
  ensure(
    handheld?.workflowSha === publisherV1 &&
      pin.product === "standalone" &&
      pin.workflowRef === ref("standalone") &&
      pin.workflowSha === publisherV1 &&
      pin.subject ===
        handheld.subject.replace(/:handheld-stable-publisher$/u, ":standalone-stable-publisher"),
  );
}

/** Bind a prepared runtime to the released images and the reviewed catalog pins. */
export function validateHealthyForwardPublisherDelta(
  before,
  after,
  manifest,
  pinnedPublisherConfig,
  { allowUnchanged = false } = {},
) {
  try {
    const current = readEnvironment(before);
    const candidate = readEnvironment(after);
    const approved = plain(pinnedPublisherConfig);
    keys(approved, [...repositoryFields, "workflows"]);
    ensure(approved.repository === "thevladbog/markiro");
    ensure(typeof allowUnchanged === "boolean" && Array.isArray(approved.workflows));

    const previousPolicy = JSON.parse(current[publisherKey]);
    keys(previousPolicy, [...repositoryFields, "workflows"]);
    for (const name of repositoryFields) ensure(previousPolicy[name] === approved[name]);
    if (allowUnchanged && approved.workflows.length === 0) {
      ensure(candidate[publisherKey] === current[publisherKey]);
    } else {
      if (allowUnchanged) verifyStandaloneAddition(previousPolicy, approved.workflows);
      ensure(approved.workflows.length > 0 && approved.workflows.length <= products.length);
      const approvedProducts = new Set();
      for (const pin of approved.workflows) {
        keys(pin, pinFields);
        ensure(
          pin.mode === "pinned-tag" &&
            products.includes(pin.product) &&
            !approvedProducts.has(pin.product),
        );
        approvedProducts.add(pin.product);
      }

      const nextPolicy = {
        ...previousPolicy,
        workflows: [...previousPolicy.workflows, ...approved.workflows],
      };
      ensure(canonical(JSON.parse(candidate[publisherKey])) === canonical(nextPolicy));
    }

    const admittedManifest = plain(manifest);
    const release = parsePlatformManifest(
      JSON.stringify(admittedManifest),
      admittedManifest.workflowRunId,
    );
    const expected = {
      ...current,
      MARKIRO_SOURCE_SHA: release.sourceSha,
      MARKIRO_TOOLING_SHA: release.toolingSha,
      MARKIRO_API_IMAGE_DIGEST: release.api.split("@")[1],
      MARKIRO_PLATFORM_EDGE_IMAGE_DIGEST: release.edge.split("@")[1],
      [publisherKey]: candidate[publisherKey],
    };
    ensure(canonical(candidate) === canonical(expected));
  } catch {
    const error = new Error("Protected application rollout rejected the publisher configuration.");
    error.code = "ERR_HEALTHY_FORWARD_PUBLISHER_DELTA";
    throw error;
  }
}
