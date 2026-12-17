import { describe, it, expect, vi } from "vitest";
import { noteRestoreEpoch } from "../src/local/restore-reconcile.js";
import { buildSscc } from "@markiro/domain";
import { openLocalDb } from "./support/local-db.js";
import {
  nextPoolStep,
  claimPoolLabel,
  activeGrant,
  unresolvedLabel,
  earlyLevels,
  finishEarly,
  consumeGrant,
  cacheStock,
} from "../src/floor/work/pool.js";
import type { SsccPool } from "../src/host/protocol.js";

describe("Preprinted rolls", () => {
  const orders: SsccPool["order"][] = ["PBM", "PMB", "BPM", "BMP", "MPB", "MBP", "BM", "MB"];
  for (const order of orders)
    it(order + " only requests one pallet per two boxes", () => {
      let box = false,
        pallet = false,
        marks = false,
        boxes = 0;
      let seen = "";
      for (let n = 0; n < 9; n++) {
        const step = nextPoolStep(order, { box, pallet, marks, fullPallet: boxes === 2 });
        if (step === "close") {
          box = marks = false;
          boxes++;
          if (boxes === 2 && (!order.includes("P") || pallet)) break;
          continue;
        }
        if (step === "P") {
          pallet = true;
          if (boxes === 2) {
            seen += step;
            break;
          }
        }
        if (step === "B") box = true;
        if (step === "M") marks = true;
        seen += step;
      }
      const pair = order.replace("P", "");
      expect(seen).toBe(order.endsWith("P") ? pair + pair + "P" : order + pair);
    });
  it("drops the pallet prompt when the draft loses a box", async () => {
    const { executor: local, db } = openLocalDb();
    const scope = { local, pairing: { hostId: "host", deviceId: "device" }, shiftId: "warehouse" };
    await local.transaction([finishEarly(scope, "pallet", 3)]);
    expect((await earlyLevels(scope, { pallet: 3 })).has("pallet")).toBe(true);
    expect((await earlyLevels(scope, { pallet: 2 })).has("pallet")).toBe(false);
    expect((await earlyLevels(scope, { pallet: 3 })).has("pallet")).toBe(false);
    db.close();
  });
  it.each([null, "initial"])(
    "retries open claims and drops offline grants on restore from %s",
    async (initial) => {
      const { executor: local, db } = openLocalDb();
      const scope = { local, pairing: { hostId: "host", deviceId: "device" }, shiftId: "shift" };
      const grant = {
        sscc: buildSscc(2, "4601234", 18),
        kind: "box" as const,
        counterpartyId: null,
        block: {
          id: crypto.randomUUID(),
          issuerPrefix: "4601234",
          extension: 2,
          fromSerial: 18,
          toSerial: 18,
        },
      };
      if (initial) await noteRestoreEpoch(local, scope.pairing, initial, new Date());
      const claim = vi.fn().mockRejectedValueOnce(new Error("lost")).mockResolvedValue(grant);
      await expect(claimPoolLabel(scope, "box", grant.sscc, claim)).rejects.toThrow("lost");
      expect(await unresolvedLabel(scope)).toEqual({ sscc: grant.sscc, state: "pending" });
      await claimPoolLabel(scope, "box", grant.sscc, claim);
      expect(await unresolvedLabel(scope)).toEqual({ sscc: grant.sscc, state: "active" });
      const spare = {
        ...grant,
        sscc: buildSscc(2, "4601234", 19),
        block: { ...grant.block, id: crypto.randomUUID(), fromSerial: 19, toSerial: 19 },
      };
      await cacheStock(scope, { boxes: 1, pallets: 0, assigned: [spare] });
      if (initial) {
        expect(await noteRestoreEpoch(local, scope.pairing, initial, new Date())).toBe(false);
        expect(await activeGrant(scope, "box")).toEqual(grant);
      }
      await noteRestoreEpoch(local, scope.pairing, "restore", new Date());
      expect(await activeGrant(scope, "box")).toBeNull();
      await claimPoolLabel(scope, "box", grant.sscc, claim);
      expect(claim.mock.calls[0]).toEqual(claim.mock.calls[2]);
      expect(claim.mock.calls[0]).toEqual(claim.mock.calls[1]);
      expect(await activeGrant(scope, "box")).toEqual(grant);
      await local.transaction([consumeGrant(grant.block.id)]);
      expect(await unresolvedLabel(scope)).toBeNull();
      await expect(claimPoolLabel(scope, "box", spare.sscc, null)).rejects.toThrow("pool.offline");
      await noteRestoreEpoch(local, scope.pairing, "again", new Date());
      const otherScope = { ...scope, shiftId: "new-shift" };
      await expect(claimPoolLabel(otherScope, "box", grant.sscc, claim)).rejects.toThrow(
        "pool.taken",
      );
      expect(claim).toHaveBeenCalledTimes(3);
      expect((await cacheStock(scope, { boxes: 1, pallets: 0, assigned: [grant] })).boxes).toBe(0);
      await expect(claimPoolLabel(scope, "box", grant.sscc, null)).rejects.toThrow();
      expect(await activeGrant(scope, "box")).toBeNull();
      db.close();
    },
  );
});
