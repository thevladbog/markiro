import { describe, expect, it } from "vitest";
import { homeLocale } from "../content/home-locale";
import { quote } from "./landing-quote";
import { findTariff } from "../content/pricing";

describe("annual licence and one-off setup", () => {
  it("uses the same totals in the English estimate and invoice draft", () => {
    const { findTariff } = homeLocale("en");
    const start = quote(findTariff("start"), true, 2, 0, false, false, "en");
    expect(start).toMatchObject({ annual: 78000, first: 168000, form: "" });
    expect(start.neutral).toContain("168 000 RUB + travel");
    expect(start.body).toContain("78 000 RUB");
    expect(start.neutral + start.subject + start.body).not.toMatch(/[а-яё]/iu);
  });
  it("adds direct exchange only to Start, never as a standalone licence", () => {
    const start = findTariff("start");
    expect(quote(start, false, 0).annual).toBe(60_000);
    const total = quote(start, true, 1);
    expect(total).toMatchObject({ annual: 78_000, first: 108_000, form: "" });
    expect(total.neutral).toContain("78 000 ₽");
    expect(total.neutral).not.toContain("ИНН");
    expect(total.body).toContain("78 000 ₽");
    expect(() => quote(findTariff("line"), true, 0)).toThrow();
  });
  it("charges for a bundled seat just once, separates travel, and keeps base form links", () => {
    expect(quote(findTariff("line"), false, 0).form).toBe("/stoimost/?tarif=line#schet");
    expect(quote(findTariff("line"), false, 2, 2, true, true)).toMatchObject({
      quantity: 4,
      seatCost: 30_000,
      annual: 225_000,
      first: 315_000,
      travel: " + дорога",
      form: "",
    });
    expect(quote(findTariff("workshop"), false, 0, 1, true).annual).toBe(300_000);
  });
  it("rejects unpriced, invalid and incompatible options", () => {
    for (const n of [-1, 0.5, Number.MAX_SAFE_INTEGER])
      expect(() => quote(findTariff("line"), false, 0, n)).toThrow();
    expect(() => quote(findTariff("plant"), false, 0)).toThrow();
    expect(() => quote(findTariff("start"), false, 0, 1)).toThrow();
    expect(() => quote(findTariff("workshop"), false, 0, 0, false, true)).toThrow();
    expect(() => quote(findTariff("line"), false, 0, 0, true)).toThrow();
    expect(() => quote(findTariff("line"), false, 3)).toThrow();
  });
});
