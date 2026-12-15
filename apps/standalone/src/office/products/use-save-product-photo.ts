import { useState } from "react";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";

import type { OfficeProduct } from "../../host/protocol.js";
import { officeKeys } from "../office-query.js";
import { useOfficeSession } from "../office-session.js";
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

// Both the immediate picker and the deferred catalogue save share the
// existing product's queue, even if a drawer closes and reopens mid-write.
export function usePhotoWritePending(productId?: string) {
  const count = useIsMutating({
    mutationKey: officeKeys.productPhoto(productId ?? ""),
    exact: true,
  });
  return !!productId && count > 0;
}

export function useProductPhotoMutation(productId?: string) {
  const { api, call } = useOfficeSession();
  return useMutation({
    ...(productId && {
      mutationKey: officeKeys.productPhoto(productId),
      scope: { id: "product-photo:" + productId },
    }),
    mutationFn: ({ id, photo }: { id: string; photo: EncodedPhoto | null }) =>
      call((token) =>
        photo ? api.putProductPhoto(token, id, photo) : api.deleteProductPhoto(token, id),
      ),
  });
}

// Import is staged until the product save (including its revision check)
// succeeds. A photo failure must never retry the product write.
export function useSaveProductPhoto(productId?: string) {
  const cache = useQueryClient();
  const write = useProductPhotoMutation(productId);
  return async (product: OfficeProduct, photo: EncodedPhoto) => {
    const state = await write.mutateAsync({ id: product.id, photo });
    cache.setQueryData(officeKeys.productPhoto(product.id), state);
    return { ...product, photoChecksum: state.photo?.checksum ?? null };
  };
}
