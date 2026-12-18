import { createHash } from "node:crypto";
import {
  standaloneInstallerFileName,
  standaloneManifestFileName,
} from "@markiro/platform-contracts";
import { reviewedRecovery } from "./standalone-recovery-approval";
import { CatalogFault, type PinnedObject } from "./catalog-types";
import { deriveUploadKey } from "./catalog-policy";

export function assertReviewedVersions(objects: PinnedObject[]) {
  const grant = reviewedRecovery();
  const matches = (name: string, hash: string) =>
    objects.some(
      (o) =>
        o.key === deriveUploadKey("standalone", grant.intentId, name) &&
        createHash("sha256").update(o.versionId).digest("hex") === hash,
    );
  if (
    objects.length !== 2 ||
    !matches(standaloneInstallerFileName(grant.version), grant.installerVersionHash) ||
    !matches(standaloneManifestFileName(grant.version), grant.manifestVersionHash)
  )
    throw new CatalogFault("conflict");
}
