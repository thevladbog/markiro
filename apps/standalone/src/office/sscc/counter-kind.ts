import type { SsccCounter, SsccExtensions } from "../../host/protocol.js";

/**
 * Whether a counter has no serial left: the host moves it past its last
 * serial when it issues the last block (`nextSerial` = `maxSerial` + 1), and
 * then answers `sscc_exhausted`. Nothing can move it on.
 */
export function isExhausted(counter: Pick<SsccCounter, "nextSerial" | "maxSerial">): boolean {
  return counter.nextSerial > counter.maxSerial;
}

/** Inactive digits keep their counters for future use. */
export function counterKindKey(
  counter: Pick<SsccCounter, "extension" | "counterpartyKind">,
  digits: SsccExtensions = { box: 0, pallet: 1 },
): string {
  if (counter.counterpartyKind === "box") return "office.sscc.kinds.box";
  if (counter.counterpartyKind === "pallet") return "office.sscc.kinds.pallet";
  if (counter.extension === digits.box) return "office.sscc.kinds.box";
  if (counter.extension === digits.pallet) return "office.sscc.kinds.pallet";
  return "office.sscc.kinds.other";
}
