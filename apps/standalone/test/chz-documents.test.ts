import { describe, expect, it } from "vitest";
import { z } from "zod";

import directFixture from "../proto/fixtures/chz-direct.json";
import remoteDetailsFixture from "../proto/fixtures/chz-remote-details.json";
import { chzEnvironmentSchema } from "../src/host/chz-aggregation.js";
import {
  chzDirectAttempt,
  chzDirectPreview,
  chzDirectRestoreReview,
} from "../src/host/chz-direct.js";
import { chzRemoteDetails } from "../src/host/chz-documents.js";

import {
  codeDeadline,
  orderFormat,
  registryFilters,
  serialNumbers,
} from "../src/office/chz/documents/model.js";

const milk = [{ templateId: 20 }];
const chemistry = [{ templateId: 46 }, { templateId: 47 }];

describe("code order formats", () => {
  it("uses the only available format and ignores a selection from the previous product", () => {
    expect(orderFormat(milk, 47)).toBe(20);
  });

  it("requires a fresh selection when several formats apply", () => {
    expect(orderFormat(chemistry, 20)).toBeUndefined();
    expect(orderFormat(chemistry, 47)).toBe(47);
  });

  it("requires a documented rule even if the form holds a previous choice", () => {
    expect(orderFormat([], 20)).toBeUndefined();
  });
});

describe("own serial numbers", () => {
  it("keeps numbers as entered after removing whitespace around lines", () => {
    expect(serialNumbers(" 123456 \r\n012ABC\n", 2, 6)).toEqual({
      numbers: ["123456", "012ABC"],
    });
  });

  it("allows GS1 punctuation in custom serial numbers", () => {
    expect(serialNumbers('A!x-?"\n%+_.<A', 2, 6)).toEqual({ numbers: ['A!x-?"', "%+_.<A"] });
  });

  it.each([
    ["ABC123", "count"],
    ["ABC123\nABC123", "duplicate"],
    ["ABC123\nABC 12", "format"],
    ["ABC123\nABC12", "format"],
  ])("rejects invalid own serials when the host requires six characters (%s)", (input, error) => {
    expect(serialNumbers(input, 2, 6)).toEqual({ error });
  });
});

describe("code deadlines", () => {
  const now = new Date("2026-12-08T10:00:00Z");
  const zone = "Europe/Moscow";

  it("uses the expiry date from СУЗ without interpreting a closed buffer as expired", () => {
    expect(codeDeadline("ready", "receive", "2026-12-08T09:00:00Z", "ACTIVE", now, zone)).toEqual({
      kind: "expired",
      date: "2026-12-08",
    });
    expect(codeDeadline("ready", "receive", "2026-12-10", "CLOSED", now, zone)).toEqual({
      kind: "receive",
      date: "2026-12-10",
      remainingDays: 2,
    });
  });

  it("warns about the remaining time without changing the saved calendar date", () => {
    expect(codeDeadline("registered", "application", "2026-12-10", null, now, zone)).toEqual({
      kind: "application",
      date: "2026-12-10",
      remainingDays: 2,
    });
  });

  it("shows the last Moscow day before the exclusive application cutoff", () => {
    const nearMidnight = new Date("2026-12-10T20:45:00Z");
    expect(
      codeDeadline(
        "registered",
        "application",
        "2026-12-10T21:00:00Z",
        null,
        nearMidnight,
        "Asia/Tokyo",
      ),
    ).toEqual({
      kind: "application",
      date: "2026-12-10",
      remainingDays: 0,
    });
  });

  it("reserves no-deadline language for confirmed rules", () => {
    expect(codeDeadline("registered", "none", null, null, now, zone)).toEqual({ kind: "none" });
    expect(codeDeadline("registered", "unknown", null, null, now, zone)).toEqual({
      kind: "unknown",
    });
    expect(codeDeadline("rejected", null, null, null, now, zone)).toEqual({ kind: "notIssued" });
  });
});

describe("registry URL state", () => {
  it("recovers precise filters and page after leaving a record", () => {
    const params = new URLSearchParams(
      "tab=order&state=ready&environment=sandbox&from=2026-12-01&to=2026-12-08&q=04600682000013&page=3",
    );
    expect(registryFilters(params)).toEqual({
      type: "order",
      state: "ready",
      environment: "sandbox",
      from: "2026-12-01",
      to: "2026-12-08",
      query: "04600682000013",
      page: 3,
    });
  });

  it("ignores invalid URL enums, page and non-calendar dates", () => {
    expect(
      registryFilters(
        new URLSearchParams(
          "tab=unsupported&state=fake&environment=dev&from=2026-02-31&page=-3&q=++",
        ),
      ),
    ).toEqual({ page: 1 });
  });
});

it("ignores future fields in the product defaults of a production preview", () => {
  const certificate = { kind: "CONFORMITY_DECLARATION", number: "D-1", date: "2024-02-29" };
  const defaults = { tnved: "0401201100" };
  expect(
    chzDirectPreview.parse({
      ...directFixture.preview,
      certificate: { ...certificate, futureField: 1 },
      defaults: { ...defaults, futureField: true },
    }),
  ).toEqual({ ...directFixture.preview, certificate, defaults });
});

it("shares preview and production document shapes with the Rust protocol", () => {
  expect(chzDirectPreview.parse(directFixture.preview)).toEqual(directFixture.preview);
  expect(chzDirectAttempt.parse(directFixture.attempt)).toEqual(directFixture.attempt);
  expect(chzDirectRestoreReview.parse(directFixture.restoreReview)).toEqual(
    directFixture.restoreReview,
  );
});

it("parses the exact synced document details returned by the host", () => {
  expect(chzRemoteDetails.parse(remoteDetailsFixture)).toEqual(remoteDetailsFixture);
});

// Source and updates travel directly between native code and the host.
it("pins the native direct-document wire contract in the shared fixture", () => {
  const sha256 = z.string().regex(/^[0-9a-f]{64}$/u);
  const errors = z.array(z.string());
  const source = z.strictObject({
    inn: z.string(),
    group: z.string(),
    gtin: z.string(),
    productionDate: z.iso.date(),
    shiftId: z.uuid(),
    sscc: z.string().nullable(),
    disassembled: z.boolean(),
    codes: z.array(z.strictObject({ cis: z.string(), full: z.string().optional() })),
    epoch: z.string(),
  });
  const reserve = z.strictObject({
    id: z.uuid(),
    environment: chzEnvironmentSchema,
    sourceKind: z.enum(["shift", "box", "pallet"]),
    sourceId: z.uuid(),
    kind: z.enum([
      "application",
      "introduction",
      "disaggregation",
      "add_members",
      "remove_members",
    ]),
    digest: sha256,
    omsId: z.uuid().nullable(),
    count: z.number().int().positive(),
    payloadDigest: sha256,
    productionDate: z.iso.date().optional(),
    reviewedApplicationId: z.uuid().optional(),
    confirmedRestoredDate: z.iso.date().optional(),
  });
  const update = z.discriminatedUnion("state", [
    z.strictObject({
      state: z.enum(["begin_post", "abort_unsent", "interrupted", "unknown", "confirmed_absent"]),
    }),
    z.strictObject({ state: z.literal("submitted"), number: z.string() }),
    z.strictObject({
      state: z.literal("sender_stopped"),
      stopped: z.boolean(),
      absent: z.boolean(),
    }),
    z.strictObject({
      state: z.literal("recovered"),
      number: z.string(),
      digest: sha256,
      status: z.string(),
      errors,
    }),
    z.strictObject({ state: z.literal("rejected"), reason: z.string() }),
    z.strictObject({ state: z.literal("observed"), status: z.string(), errors }),
  ]);
  expect(source.parse(directFixture.source)).toEqual(directFixture.source);
  expect(reserve.parse(directFixture.reserve)).toEqual(directFixture.reserve);
  expect(z.array(update).parse(directFixture.updates)).toEqual(directFixture.updates);
});
