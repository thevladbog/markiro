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
import { poolApi, type PoolGrant } from "../src/host/pools.js";
import { createTauriHostClient, HostError } from "../src/host/client.js";
import type { LocalExecutor } from "../src/local/executor.js";

function label(serial: number, kind: PoolGrant["kind"] = "box"): PoolGrant {
  const extension = kind === "box" ? 2 : 1;
  return {
    sscc: buildSscc(extension, "4601234", serial),
    kind,
    counterpartyId: null,
    block: {
      id: crypto.randomUUID(),
      issuerPrefix: "4601234",
      extension,
      fromSerial: serial,
      toSerial: serial,
    },
  };
}

describe("offline label stock", () => {
  const pairing = { hostId: "host", deviceId: "device" };

  it("accepts legacy full stock and only skips a matching conditional response", async () => {
    const stock = { boxes: 1, pallets: 0, assigned: [label(1)] };
    const version = "a".repeat(64);
    const call = vi
      .fn()
      .mockResolvedValueOnce({ status: 200, body: stock })
      .mockResolvedValueOnce({ status: 200, body: { ...stock, version } })
      .mockResolvedValueOnce({ status: 200, body: { unchanged: version } })
      .mockResolvedValueOnce({ status: 200, body: { unchanged: "b".repeat(64) } })
      .mockResolvedValueOnce({ status: 200, body: { unchanged: version } });
    const api = poolApi(createTauriHostClient(call));
    const path = "/v1/device/sscc/stock/shift?ifVersion=";
    await expect(api.pollLabelStock("shift")).resolves.toEqual(stock);
    expect(call.mock.calls[0]?.[1]).toMatchObject({ method: "GET", path });
    await expect(api.pollLabelStock("shift")).resolves.toEqual({ ...stock, version });
    await expect(api.pollLabelStock("shift", version)).resolves.toBeNull();
    expect(call.mock.calls[2]?.[1]).toMatchObject({ method: "GET", path: path + version });
    await expect(api.pollLabelStock("shift", version)).rejects.toMatchObject({
      code: "invalid_response",
    });
    await expect(api.pollLabelStock("shift")).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects a stale stock write when the local restore epoch changed in flight", async () => {
    const { executor: local, db } = openLocalDb();
    const scope = { local, pairing, shiftId: "shift" };
    const fresh = label(2);
    await noteRestoreEpoch(local, pairing, "restored", new Date());
    await cacheStock(scope, { boxes: 1, pallets: 0, assigned: [fresh] }, "restored");
    await expect(
      cacheStock(scope, { boxes: 1, pallets: 0, assigned: [label(1)] }, null),
    ).rejects.toThrow("pool.retry");
    expect(db.prepare("SELECT sscc FROM floor_pool_labels").all()).toEqual([{ sscc: fresh.sscc }]);
    db.close();
  });

  it("only writes the difference, including changed grants, within this pairing and shift", async () => {
    const { executor: local, db } = openLocalDb();
    const scope = { local, pairing, shiftId: "shift" };
    const changes = () => Number(db.prepare("SELECT total_changes() AS n").get()?.["n"]);
    const box = label(18);
    const pallet = label(19, "pallet");
    const stock = { boxes: 3, pallets: 2, assigned: [box, pallet] };
    const elsewhere = [
      { ...scope, shiftId: "other" },
      { ...scope, pairing: { ...pairing, deviceId: "other" } },
      { ...scope, pairing: { ...pairing, hostId: "other" } },
    ];
    for (const other of elsewhere)
      await cacheStock(other, { boxes: 1, pallets: 0, assigned: [label(18)] });
    const before = changes();
    expect(await cacheStock(scope, stock)).toEqual(stock);
    expect(changes() - before).toBe(2);
    await cacheStock(scope, stock);
    await cacheStock(scope, { ...stock, assigned: [pallet, box] });
    expect(changes() - before).toBe(2);

    const extra = label(20);
    await cacheStock(scope, { ...stock, assigned: [box, pallet, extra] });
    expect(changes() - before).toBe(3);
    await cacheStock(scope, { ...stock, assigned: [box, extra] });
    expect(changes() - before).toBe(4);
    await expect(claimPoolLabel(scope, "pallet", pallet.sscc, null)).rejects.toThrow(
      "pool.offline",
    );
    const replacement = label(18);
    const reassigned = { ...extra, counterpartyId: crypto.randomUUID() };
    await cacheStock(scope, { ...stock, assigned: [replacement, reassigned] });
    expect(await claimPoolLabel(scope, "box", box.sscc, null)).toEqual(replacement);
    await local.transaction([consumeGrant(replacement.block.id)]);
    expect(await claimPoolLabel(scope, "box", extra.sscc, null, reassigned.counterpartyId)).toEqual(
      reassigned,
    );
    expect(
      db.prepare("SELECT count(*) AS n FROM floor_pool_labels WHERE state='assigned'").get(),
    ).toEqual({ n: 3 });
    db.close();
  });

  it("preserves pending, active and consumed rows when a refresh commits after a claim", async () => {
    const { executor: local, db } = openLocalDb();
    const scope = { local, pairing, shiftId: "shift" };
    const used = label(1);
    const active = label(2);
    const pending = label(3, "pallet");
    const stock = { boxes: 5, pallets: 3, assigned: [active, used, pending] };
    await cacheStock(scope, { ...stock, assigned: [used, active] });
    await claimPoolLabel(scope, "box", used.sscc, null);
    await local.transaction([consumeGrant(used.block.id)]);
    const claim = vi.fn().mockRejectedValueOnce(new Error("lost")).mockResolvedValue(pending);
    await expect(claimPoolLabel(scope, "pallet", pending.sscc, claim)).rejects.toThrow("lost");
    const racing: LocalExecutor = {
      ...local,
      async transaction(statements) {
        await claimPoolLabel(scope, "box", active.sscc, null);
        return local.transaction(statements);
      },
    };
    expect(await cacheStock({ ...scope, local: racing }, stock)).toEqual({
      ...stock,
      boxes: 3,
      pallets: 2,
    });
    await cacheStock(scope, { boxes: 0, pallets: 0, assigned: [] });
    expect(await activeGrant(scope, "box")).toEqual(active);
    await expect(
      claimPoolLabel({ ...scope, shiftId: "other" }, "box", active.sscc, null),
    ).rejects.toThrow("pool.taken");
    await expect(
      claimPoolLabel({ ...scope, shiftId: "other" }, "box", used.sscc, null),
    ).rejects.toThrow("pool.taken");
    expect(await claimPoolLabel(scope, "pallet", pending.sscc, claim)).toEqual(pending);
    expect(claim.mock.calls[0]).toEqual(claim.mock.calls[1]);
    db.close();
  });

  it("does not activate an obsolete offline grant if the assignment changed during the scan", async () => {
    const { executor: local, db } = openLocalDb();
    const scope = { local, pairing, shiftId: "shift" };
    const first = label(8);
    const next = label(8);
    await cacheStock(scope, { boxes: 1, pallets: 0, assigned: [first] });
    const racing: LocalExecutor = {
      ...local,
      async transaction(statements) {
        await cacheStock(scope, { boxes: 1, pallets: 0, assigned: [next] });
        return local.transaction(statements);
      },
    };
    await expect(
      claimPoolLabel({ ...scope, local: racing }, "box", first.sscc, null),
    ).rejects.toMatchObject({ code: "changes_mismatch" });
    expect(await activeGrant(scope, "box")).toBeNull();
    expect(await claimPoolLabel(scope, "box", first.sscc, null)).toEqual(next);
    db.close();
  });

  it("rechecks the SSCC on the writer if another shift claimed it during the scan", async () => {
    const { executor: local, db } = openLocalDb();
    const scope = { local, pairing, shiftId: "shift" };
    const other = { ...scope, shiftId: "other" };
    const first = label(8);
    const next = label(8);
    await cacheStock(scope, { boxes: 1, pallets: 0, assigned: [first] });
    await cacheStock(other, { boxes: 1, pallets: 0, assigned: [next] });
    const racing: LocalExecutor = {
      ...local,
      async transaction(statements) {
        await claimPoolLabel(other, "box", next.sscc, null);
        return local.transaction(statements);
      },
    };
    await expect(
      claimPoolLabel({ ...scope, local: racing }, "box", first.sscc, null),
    ).rejects.toMatchObject({ code: "changes_mismatch" });
    expect(await activeGrant(scope, "box")).toBeNull();
    expect(await activeGrant(other, "box")).toEqual(next);
    db.close();
  });

  it.each(["granted", "refused"])(
    "a late %s response cannot take over a newer pending request",
    async (response) => {
      const { executor: local, db } = openLocalDb();
      const scope = { local, pairing, shiftId: "shift" };
      const grant = label(11);
      const next = crypto.randomUUID();
      const late = async () => {
        db.prepare("UPDATE floor_pool_labels SET request_id=? WHERE state='pending'").run(next);
        if (response === "refused")
          throw new HostError({
            kind: "api",
            status: 409,
            code: "sscc_pool_taken",
            message: "claimed",
          });
        return grant;
      };
      await expect(claimPoolLabel(scope, "box", grant.sscc, late)).rejects.toMatchObject({
        code: response === "refused" ? "sscc_pool_taken" : "changes_mismatch",
      });
      expect(db.prepare("SELECT state,request_id FROM floor_pool_labels").all()).toEqual([
        { state: "pending", request_id: next },
      ]);
      db.close();
    },
  );
});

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
      const grant = label(18);
      if (initial) await noteRestoreEpoch(local, scope.pairing, initial, new Date());
      const claim = vi.fn().mockRejectedValueOnce(new Error("lost")).mockResolvedValue(grant);
      await expect(claimPoolLabel(scope, "box", grant.sscc, claim)).rejects.toThrow("lost");
      expect(await unresolvedLabel(scope)).toEqual({ sscc: grant.sscc, state: "pending" });
      await claimPoolLabel(scope, "box", grant.sscc, claim);
      expect(await unresolvedLabel(scope)).toEqual({ sscc: grant.sscc, state: "active" });
      const spare = label(19);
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
