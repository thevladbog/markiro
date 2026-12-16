import type { GrantEvidenceReceipt } from "@markiro/platform-contracts";

// Native rejections can include exception text. Escape only on the wire so
// persisted receipts and their replays decode to the exact same values.
export function evidenceJson(receipt: GrantEvidenceReceipt): string {
  return JSON.stringify(receipt)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}
