import { expect, it } from "vitest";
import type { ChzDirectPreview } from "../src/host/chz-direct.js";
import { productionSteps } from "../src/office/chz/documents/ChzProductionSteps.js";
import {
  productionDraft,
  productionParameters,
} from "../src/office/chz/documents/ProductionFields.js";

const preview: ChzDirectPreview = {
  group: "milk",
  flow: "separate",
  inn: "7707083893",
  count: 5,
  sscc: null,
  digest: "b".repeat(64),
  productionDate: "2026-12-17",
  certificate: { kind: "CONFORMITY_CERTIFICATE", number: "C-10", date: "2024-02-29" },
};
const report = {
  id: "88888888-8888-4888-8888-888888888888",
  environment: "sandbox",
  documentKind: "UTILISATION",
  status: "SUCCESS",
  matchesSource: true,
} as const;

it("only advances on a matching success and prevents resubmission after introduction", () => {
  const process = { ...preview, documents: [report] };
  expect(productionSteps(process, "sandbox", "application").selected).toBe("introduction");
  expect(productionSteps(process, "production").selected).toBe("application");
  expect(productionSteps({ ...process, flow: "automatic" }, "sandbox").selected).toBeUndefined();
  expect(
    productionSteps({ ...process, documents: [{ ...report, matchesSource: false }] }, "sandbox")
      .selected,
  ).toBeUndefined();
  expect(
    productionSteps({ ...process, documents: [{ ...report, status: "FAILED" }] }, "sandbox")
      .selected,
  ).toBe("application");
  expect(
    productionSteps(
      { ...process, documents: [report, { ...report, documentKind: "LP_INTRODUCE_GOODS" }] },
      "sandbox",
    ).selected,
  ).toBeUndefined();
});

it("serializes the reviewed certificate only in a permitted introduction", () => {
  const draft = {
    ...productionDraft(preview),
    tnved: "1234567890",
    expirationDate: "2026-12-27",
    alcoholVolume: "2",
    certificate: { kind: "CONFORMITY_DECLARATION", date: "2025-01-01", number: "D-123" },
  };
  expect(productionParameters(preview, false, draft)).toEqual({
    productionDate: preview.productionDate,
    tnved: draft.tnved,
    certificate: draft.certificate,
  });
  expect(
    productionParameters(preview, false, {
      ...draft,
      certificate: { ...draft.certificate, kind: "" },
    }),
  ).toEqual({ productionDate: preview.productionDate, tnved: draft.tnved });
  expect(productionParameters({ ...preview, group: "bio" }, false, draft)).toEqual({
    productionDate: preview.productionDate,
    tnved: draft.tnved,
  });
  expect(productionParameters(preview, true, draft)).toEqual({
    productionDate: preview.productionDate,
    expirationDate: draft.expirationDate,
  });
  expect(
    productionParameters({ ...preview, group: "beer", flow: "automatic" }, false, draft),
  ).toBeNull();
  expect(preview.certificate?.number).toBe("C-10");
});

it("distinguishes kpp from FIAS and excludes alcohol and primary document for soft drinks", () => {
  const draft = {
    ...productionDraft(preview),
    expirationDate: "2027-01-01",
    kpp: "123456789",
    alcoholVolume: "4,5",
    documentNumber: "P-1",
    documentDate: "2025-12-17",
  };
  const beer = { ...preview, group: "beer", flow: "automatic" as const };
  expect(productionParameters(beer, true, { ...draft, documentNumber: "" })).toBeNull();
  expect(productionParameters(beer, true, draft)).toEqual({
    productionDate: preview.productionDate,
    expirationDate: draft.expirationDate,
    kpp: draft.kpp,
    alcoholVolume: "4.5",
    documentNumber: "P-1",
    documentDate: draft.documentDate,
  });
  const soft = { ...preview, group: "softdrinks", inn: "123456789012" };
  expect(productionParameters(soft, true, draft)).toBeNull();
  expect(productionParameters(soft, true, { ...draft, fiasId: report.id })).toEqual({
    productionDate: preview.productionDate,
    expirationDate: draft.expirationDate,
    fiasId: report.id,
  });
});

it("prefills only the product defaults and calculates the last usable day inclusively", () => {
  const product = {
    ...preview,
    productionDate: "2024-02-28",
    shelfLifeDays: 2,
    defaults: { tnved: "0401201100" },
  };
  const draft = productionDraft(product);
  expect(draft).toMatchObject({
    tnved: "0401201100",
    expirationDate: "2024-02-29",
    batchNumber: "",
    documentNumber: "",
    vsdNumber: "",
  });
  expect(productionDraft({ ...product, shelfLifeDays: 1 }).expirationDate).toBe("2024-02-28");
  expect(productionParameters(product, false, { ...draft, tnved: "0401209900" })?.tnved).toBe(
    "0401209900",
  );
  expect(product.defaults.tnved).toBe("0401201100");
});
it("allows yesterday on next-day submission, future dates only on separate introduction", () => {
  const product = { ...preview, productionDate: "2026-12-16", group: "chemistry" };
  const params = {
    ...productionDraft(product),
    expirationDate: "2027-01-03",
    alcoholVolume: "0",
    tnved: "3303001000",
  };
  const today = "2026-12-17";
  for (const group of ["chemistry", "beer", "milk", "softdrinks", "nabeer", "water"]) {
    const data = { ...product, group };
    const fields = { ...params, documentNumber: "1", documentDate: "2024-02-29", kpp: "123456789" };
    expect(productionParameters(data, true, fields, today)?.productionDate).toBe("2026-12-16");
    expect(
      productionParameters(data, true, { ...fields, productionDate: "2026-12-18" }, today),
    ).toBeNull();
  }
  for (const date of ["2006-12-17", "2026-12-18"])
    expect(
      productionParameters(product, false, { ...params, productionDate: date }, today)
        ?.productionDate,
    ).toBe(date);
  for (const date of ["", "2026-02-29", "2006-12-16", "2026-12-19"])
    expect(
      productionParameters(product, false, { ...params, productionDate: date }, today),
    ).toBeNull();
  expect(
    productionParameters(product, true, { ...params, expirationDate: today }, today),
  ).toBeNull();
});
