import { fireEvent, within } from "@testing-library/react";
import { buildSscc } from "@markiro/domain";
import { describe, it, expect, vi } from "vitest";
import type { SsccPool } from "../src/host/protocol.js";
import type { PoolClaim } from "../src/host/pools.js";
import { renderWork } from "./support/work-screen.js";
import { palletStation } from "./support/pallets.js";
import { printStation } from "./support/printing.js";
import { km, PREFIX, rows } from "./support/floor-work.js";

describe("WorkScreen · labels scanned in packing order", () => {
  it("resumes the scanner when shift close needs a label for a partial box", async () => {
    const at = await printStation();
    at.shift.snapshot.ssccPool = { source: "general", order: "MB" };
    const work = renderWork(at);
    const sscc = buildSscc(0, PREFIX, 5);
    const claimLabel = vi.fn(async () => ({
      kind: "box" as const,
      sscc,
      counterpartyId: null,
      block: {
        id: crypto.randomUUID(),
        issuerPrefix: PREFIX,
        fromSerial: 5,
        toSerial: 5,
        extension: 0,
      },
    }));
    work.rerender({
      online: true,
      poolApi: { claimLabel, labelStock: async () => ({ boxes: 1, pallets: 0, assigned: [] }) },
    });
    await work.scanner.listening();
    await work.settled();
    await work.scan(km("Z1"));
    await work.press("Закрыть смену");
    await work.settled();
    work.pause();
    const actions = work.view.container.querySelector<HTMLElement>(".shift-close__actions");
    if (!actions) throw Error("missing close prompt");
    fireEvent.click(within(actions).getByRole("button", { name: "Закрыть короб" }));
    await work.settled();
    await work.scan("]C100" + sscc);
    await work.settled();
    expect(claimLabel).toHaveBeenCalledTimes(1);
    expect(rows(at.db, "SELECT sscc FROM floor_boxes WHERE closed_at IS NOT NULL")).toEqual([
      { sscc },
    ]);
  });
  const orders: SsccPool["order"][] = ["BM", "MB", "PBM", "PMB", "BPM", "BMP", "MPB", "MBP"];
  for (const order of orders)
    it(order + " commits exactly the scanned packages and no print jobs", async () => {
      const pallets = order.includes("P");
      const at = pallets
        ? await palletStation({ capacity: 2, boxCapacity: 1 })
        : await printStation();
      at.shift.snapshot.ssccPool = { source: "general", order };
      const work = renderWork(at);
      let box = 100;
      const claimLabel = vi.fn(async ({ sscc, kind }: PoolClaim) => {
        const serial = kind === "pallet" ? 50 : box;
        const extension = kind === "pallet" ? 1 : 0;
        return {
          sscc,
          kind,
          counterpartyId: null,
          block: {
            id: crypto.randomUUID(),
            issuerPrefix: PREFIX,
            fromSerial: serial,
            toSerial: serial,
            extension,
          },
        };
      });
      work.rerender({
        online: true,
        poolApi: { claimLabel, labelStock: async () => ({ boxes: 4, pallets: 1, assigned: [] }) },
      });
      await work.scanner.listening();
      await work.settled();
      const pair = order.replace("P", "");
      let i = 0;
      for (const step of order.endsWith("P") ? pair + pair + "P" : order + pair) {
        if (step === "P") await work.scan("]C100" + buildSscc(1, PREFIX, 50));
        else if (step === "B") {
          box++;
          await work.scan("(00)" + buildSscc(0, PREFIX, box));
        } else
          for (let j = 0; j < at.shift.copy.boxCapacity; j++)
            await work.scan(km("X" + String(++i)));
      }
      await work.settled();
      expect(rows(at.db, "SELECT sscc FROM floor_boxes ORDER BY sscc")).toEqual([
        { sscc: buildSscc(0, PREFIX, 101) },
        { sscc: buildSscc(0, PREFIX, 102) },
      ]);
      expect(rows(at.db, "SELECT sscc FROM floor_pallets")).toEqual(
        pallets ? [{ sscc: buildSscc(1, PREFIX, 50) }] : [],
      );
      expect(rows(at.db, "SELECT * FROM floor_print_jobs")).toHaveLength(0);
      expect(work.props.requestBlock).not.toHaveBeenCalled();
      expect(claimLabel).toHaveBeenCalledTimes(pallets ? 3 : 2);
    });
});
