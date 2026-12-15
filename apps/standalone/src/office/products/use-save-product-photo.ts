import { useQueryClient } from "@tanstack/react-query";

import type { OfficeProduct } from "../../host/protocol.js";
import { officeKeys, useOfficeMutation } from "../office-query.js";
import type { EncodedPhoto } from "./photo-encode.js";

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
