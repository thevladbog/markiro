import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { OfficeProduct } from "../../host/protocol.js";
import { officeKeys, useOfficeMutation } from "../office-query.js";
import type { EncodedPhoto } from "./photo-encode.js";

// A manual upload belongs to the form. A catalogue photo belongs to the
// exact normalized GTIN. Drop it permanently even if the user later types
// the previous GTIN back into the same drawer.
export function useStagedProductPhoto(gtin14: string | null) {
  const [staged, setStaged] = useState<{ photo: EncodedPhoto; fromGtin: string | null } | null>(
    null,
  );
  if (staged?.fromGtin && staged.fromGtin !== gtin14) setStaged(null);
  function setStagedPhoto(photo: EncodedPhoto | null, fromGtin: string | null = null) {
    setStaged(photo && { photo, fromGtin });
  }
  return { stagedPhoto: staged?.photo ?? null, setStagedPhoto };
}

// Import is staged until the product save (including its revision check)
// succeeds. A photo failure must never retry the product write.
export function useSaveProductPhoto() {
  const cache = useQueryClient();
  const write = useOfficeMutation(
    (api, token, { id, photo }: { id: string; photo: EncodedPhoto }) =>
      api.putProductPhoto(token, id, photo),
  );
  return async (product: OfficeProduct, photo: EncodedPhoto) => {
    const state = await write.mutateAsync({ id: product.id, photo });
    cache.setQueryData(officeKeys.productPhoto(product.id), state);
    return { ...product, photoChecksum: state.photo?.checksum ?? null };
  };
}
