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
  it("can show the figures without bypassing the required box or accepting a product instead", async () => {
    const at = await printStation();
    at.shift.snapshot.ssccPool = { source: "general", order: "BM" };
    const work = renderWork(at);
    await work.scanner.listening();
    await work.settled();
    await work.press("Показатели смены");
    expect(work.view.container.querySelector(".label-panel--verify")).toBeNull();
    await work.scan(km("Z1"));
    await work.settled();
    await work.press("Сканируйте SSCC короба");
    expect(work.view.container.querySelector(".label-panel--verify")?.textContent).toContain(
      "Отсканируйте этикетку короба",
    );
    expect(rows(at.db, "SELECT sscc FROM floor_boxes")).toHaveLength(0);
  });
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
  it.each(["BMP", "MBP"] as const)(
    "retries the %s pallet close before taking the next box or mark",
    async (order) => {
      const early = order === "MBP";
      const at = await palletStation({ capacity: early ? 3 : 1, boxCapacity: 1 });
      at.shift.snapshot.ssccPool = { source: "general", order };
      const claimLabel = vi.fn(async ({ sscc, kind }: PoolClaim) => {
        const serial = kind === "pallet" ? 50 : 101;
        return {
          sscc,
          kind,
          counterpartyId: null,
          block: {
            id: crypto.randomUUID(),
            issuerPrefix: PREFIX,
            fromSerial: serial,
            toSerial: serial,
            extension: kind === "pallet" ? 1 : 0,
          },
        };
      });
      const work = renderWork(at, {
        overrides: {
          online: true,
          poolApi: {
            claimLabel,
            labelStock: async () => ({ boxes: 3, pallets: 2, assigned: [] }),
          },
        },
      });
      await work.scanner.listening();
      await work.settled();
      for (const step of order.slice(0, 2))
        await work.scan(step === "M" ? km("Z1") : buildSscc(0, PREFIX, 101));
      if (early) {
        await work.press("Закрыть палету досрочно");
        await work.press("Закрыть палету");
      }
      const label = buildSscc(1, PREFIX, 50);
      at.db.exec(
        "CREATE TRIGGER reject_pallet BEFORE UPDATE OF closed_at ON floor_pallets BEGIN SELECT RAISE(ABORT,'write failed'); END",
      );
      await work.scan(label);
      expect(rows(at.db, "SELECT state FROM floor_pool_labels WHERE kind='pallet'")).toEqual([
        { state: "active" },
      ]);
      await work.scan(early ? km("Z2") : buildSscc(0, PREFIX, 102));
      expect(rows(at.db, "SELECT count(*) AS n FROM floor_scans")).toEqual([{ n: 1 }]);
      expect(claimLabel).toHaveBeenCalledTimes(2);
      at.db.exec("DROP TRIGGER reject_pallet");
      await work.scan(label);
      expect(rows(at.db, "SELECT sscc FROM floor_pallets WHERE closed_at IS NOT NULL")).toEqual([
        { sscc: label },
      ]);
      expect(rows(at.db, "SELECT state FROM floor_pool_labels WHERE kind='pallet'")).toEqual([
        { state: "used" },
      ]);
      expect(claimLabel).toHaveBeenCalledTimes(2);
    },
  );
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
        await work.settled();
        const prompt = work.view.container.querySelector<HTMLElement>(".label-panel--verify");
        if (step === "M") expect(prompt).toBeNull();
        else {
          if (!prompt) throw new Error("Missing scan prompt");
          const stage = within(prompt);
          expect(
            stage.getByRole("heading", {
              name: step === "P" ? "Отсканируйте этикетку палеты" : "Отсканируйте этикетку короба",
            }),
          ).toBeTruthy();
          expect(stage.getByText(/штрихкод.*\(00\)/)).toBeTruthy();
          const steps = stage.getAllByRole("listitem");
          expect(steps).toHaveLength(order.length);
          const current = steps.filter((s) => s.getAttribute("aria-current") === "step");
          expect(current).toHaveLength(1);
          expect(current[0]?.textContent).toContain(step === "P" ? "Палета" : "Короб");
          expect(current[0]?.textContent).toContain("Сейчас");
          if (step === "B" && order.startsWith("P"))
            expect(steps[0]?.textContent).toContain("Принята");
          if (!pallets) expect(prompt.textContent).not.toMatch(/палет/i);
        }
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
