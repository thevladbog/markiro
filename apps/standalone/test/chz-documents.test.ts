import directFixture from "../proto/fixtures/chz-direct.json";
import { chzDirectAttempt, chzDirectPreview } from "../src/host/chz-direct.js";
import { describe, expect, it } from "vitest";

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

it("shares preview and production document shapes with the Rust protocol", () => {
  expect(chzDirectPreview.parse(directFixture.preview)).toEqual(directFixture.preview);
  expect(chzDirectAttempt.parse(directFixture.attempt)).toEqual(directFixture.attempt);
});
