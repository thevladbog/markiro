import { describe, expect, it } from "vitest";

import printFixture from "../proto/fixtures/chz-order-print.json";
import fixture from "../proto/fixtures/chz-orders.json";
import {
  chzDocumentsPath,
  chzOrderDeadline,
  chzOrderOptionsSchema,
  chzOrderParameters,
  chzOrderSchema,
} from "../src/host/chz-documents.js";

import {
  confirmPrintSchema,
  printConfirmationSchema,
  printEventSchema,
  printHistorySchema,
} from "../src/host/chz-order-print.js";

it("matches the shared Rust printing lifecycle contract", () => {
  expect(printEventSchema.parse(printFixture.begin)).toEqual(printFixture.begin);
  expect(printEventSchema.parse(printFixture.finish)).toEqual(printFixture.finish);
  expect(confirmPrintSchema.parse(printFixture.confirmation)).toEqual(printFixture.confirmation);
  expect(printConfirmationSchema.parse(printFixture.transition)).toEqual(printFixture.transition);
  expect(printHistorySchema.parse(printFixture.history)).toEqual(printFixture.history);
});

describe("СУЗ wire contract", () => {
  it("parses the same options, reservation and order snapshots as the Rust host", () => {
    expect(chzOrderOptionsSchema.parse(fixture.options)).toEqual(fixture.options);
    expect(chzOrderParameters.parse(fixture.reserve)).toEqual(fixture.reserve);
    expect(chzOrderSchema.parse(fixture.order)).toEqual(fixture.order);
    expect(chzOrderSchema.parse(fixture.transition.order)).toEqual(fixture.order);
  });

  it("quotes search values safely for the native host bridge", () => {
    const path = chzDocumentsPath({ type: "order", query: "ЗК-12 .." });
    expect(path).toBe("/v1/office/chz-documents?type=order&query=%D0%97%D0%9A-12%20%2E%2E");
    expect(new URL(path, "https://local.invalid").searchParams.get("query")).toBe("ЗК-12 ..");
  });

  it("encodes a literal asterisk for the native query grammar", () => {
    expect(chzDocumentsPath({ query: "*" })).toBe("/v1/office/chz-documents?query=%2A");
  });

  it("sends the browser calendar period as an inclusive start and exclusive end", () => {
    const path = chzDocumentsPath({ from: "2026-12-08", to: "2026-12-08" });
    const dates = new URL(path, "https://local.invalid").searchParams;
    expect(dates.get("from")).toBe(new Date(2026, 11, 8).toISOString());
    expect(dates.get("to")).toBe(new Date(2026, 11, 9).toISOString());
  });

  it("distinguishes paid beer codes from missing application deadlines", () => {
    const beer = chzOrderSchema.parse({
      ...fixture.order,
      productGroup: "beer",
      templateId: 18,
      paymentType: 1,
      receivedCount: fixture.order.quantity,
      reportDueAt: null,
      status: "complete",
    });
    expect(chzOrderDeadline(beer)).toEqual({ kind: "none", expiresAt: null });
    expect(chzOrderDeadline({ ...beer, productGroup: "sweets", templateId: 66 })).toEqual({
      kind: "none",
      expiresAt: null,
    });
    expect(
      chzOrderDeadline({ ...beer, productGroup: "frozen", templateId: 83, paymentType: null }),
    ).toEqual({
      kind: "unknown",
      expiresAt: null,
    });
    expect(chzOrderDeadline({ ...beer, paymentType: 2 })).toEqual({
      kind: "unknown",
      expiresAt: null,
    });
  });

  it("reports the earliest relevant deadline while only part of the order is stored", () => {
    expect(chzOrderDeadline(chzOrderSchema.parse(fixture.order))).toEqual({
      kind: "application",
      expiresAt: fixture.order.reportDueAt,
    });
  });
});
