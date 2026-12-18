import { describe, expect, it } from "vitest";
import {
  CURRENT_DEMO_CONSENT_ID,
  LEGAL_RELEASES,
  OPERATOR_PROFILES,
  findLegalRelease,
  parseLegalRevision,
  validateLegalRegistry,
  type LegalDocumentRelease,
} from "../src/index.js";

const cloneReleases = (): LegalDocumentRelease[] =>
  LEGAL_RELEASES.map((release) => ({ ...release, routes: { ...release.routes } }));

describe("legal document registry", () => {
  it("pins the published release set and original operator snapshot", () => {
    expect(LEGAL_RELEASES.map(({ code }) => code)).toEqual([
      "MKR-PD-01",
      "MKR-PD-02",
      "MKR-DPA-01",
      "MKR-BRD-01",
      "MKR-INS-01",
      "MKR-INS-02",
      "MKR-INS-03",
      "MKR-INS-04",
      "MKR-INS-08",
      "MKR-INS-09",
      "MKR-INS-10",
      "MKR-INS-12",
      "MKR-INS-13",
      "MKR-INS-14",
      "MKR-INS-15",
      "MKR-INS-16",
      "MKR-INS-17",
      "MKR-INS-18",
      "MKR-INS-19",
      "MKR-LIC-01",
      "MKR-PD-02",
      "MKR-ADV-01",
      "MKR-PD-03",
      "MKR-PD-01",
      "MKR-PUB-01",
    ]);
    expect(OPERATOR_PROFILES["operator-2026-08-15"]).toEqual({
      name: "Богатырев Владислав Сергеевич",
      address:
        "353745, Краснодарский край, Ленинградский район, ст. Ленинградская, ул. Грузская, д. 26",
      email: "hello@v-b.tech",
      phone: "+7 934 355-14-90",
      site: "https://markiro.app",
    });
    expect(CURRENT_DEMO_CONSENT_ID).toBe("MKR-PD-02/2026.10/01");
    expect(CURRENT_DEMO_CONSENT_ID.length).toBeLessThanOrEqual(64);
  });

  it("pins paired, unique public routes and valid initial metadata", () => {
    expect(() => validateLegalRegistry(LEGAL_RELEASES)).not.toThrow();
    // Every code is still on its first revision except the reissued ones:
    // MKR-INS-04 (2026.08/02: the setup screen was rebuilt around on-screen
    // scanner and print checks). The inventory pair (05/06/07) and the
    // National Catalog import (11) were withdrawn with the move to Markiro
    // Autonom, which has neither feature.
    const reissuedRevision: Record<string, string> = {
      // 2026-09-02: the station instruction set (01/02/03/05) was reissued in
      // one sweep -- the floor header collapsed into status dots, the work
      // screen got its product hero, and the demo product image was redrawn.
      // 2026-09-26: the work screen was redesigned for small monitors -- a
      // shift band with the total across terminals, a shift journal with its
      // own error and duplicate counters, and «Конфликты» in the header -- so
      // 01, 02 and 03, which show or describe it, were reissued again.
      // 2026-09-26, same day: the rest of the station set caught up with the
      // product -- the shift list's card buttons (01), the header's scanner
      // and printer indicators (03), printers assigned by label type (04) and
      // the one-line floor header on the inventory frames (05).
      // 2026-09-26, later still: pallet work was documented for the operator
      // -- the pallet strip, automatic and early pallet close with its label,
      // the contents view and closing a shift with an open pallet (02), and
      // pallet reprint and disassembly among the exceptions (03).
      // 2026-09-26, last: creating a shift on the station gained its pallet
      // choice -- «Без паллет» / «С паллетами» with the capacity from the
      // product card and the pallet label template -- so 01 was reissued.
      // 2026-10-29: the move to Markiro Autonom -- the station works with the
      // site's host over the LAN, with its own sign-in, shift list and new
      // shift form -- so 01 was rewritten and reissued with new frames, and
      // 02 for its work cycle: SSCC blocks from the host, the sync panel and
      // the send queue in place of the cloud server, and 03 for exceptions,
      // print failures and the label reprint session that looks codes up on
      // the host, and 04 for pairing with the host by a code from the office
      // and the workstation tabs.
      "MKR-INS-01": "2026.10/02",
      "MKR-INS-02": "2026.10/01",
      "MKR-INS-03": "2026.10/02",
      "MKR-INS-04": "2026.11/01",
      // 2026-09-10: the shift cabinet was reworked -- row actions moved into
      // the details panel, the list gained an actual-output line and
      // validation shifts can duplicate the Data Matrix -- so both shift
      // documents were reissued.
      // 2026-09-19: the product gained pallets, so both were reissued again.
      // MKR-INS-08 (2026.09/02): the equipment screen was rebuilt around a
      // live overview and a device register with a licence-slot column, and
      // shift planning gained pallets. MKR-INS-09 (2026.09/04): the shift
      // panel gained a pallets section with placards, and the report catalog
      // grew from five formats to ten.
      // 2026-10-29: Markiro Autonom replaced the cloud cabinet, so 08 was
      // rewritten for the standalone office -- lines with a maximum of
      // devices per shift, devices on the host, the shift side panel.
      "MKR-INS-08": "2026.11/01",
      // 2026-10-29: 09 followed 08 onto the standalone office -- the overview,
      // the shift card and its tabs, the office close and the local exports.
      "MKR-INS-09": "2026.10/01",
      // 2026-09-19: the product card gained a readiness model and category
      // attributes, so the catalog card instruction was reissued.
      // 2026-10-29: 10 followed onto the standalone office -- the products
      // section, draft and active, the photo, defaults and the archive.
      "MKR-INS-10": "2026.10/01",
      // 2026-10-29: Markiro Autonom gained its own instruction for installing
      // the site and its first start (12), first published on this revision.
      "MKR-INS-12": "2026.11/01",
      // 2026-10-29, with it: backups and restore of the host (13).
      "MKR-INS-13": "2026.10/02",
      // 2026-10-29: a new instruction for the handheld in Markiro Autonom --
      // pairing with the host and building warehouse pallets.
      "MKR-INS-14": "2026.11/01",
    };
    expect(
      LEGAL_RELEASES.filter(
        ({ operatorProfileId }) => operatorProfileId === "operator-2026-08-15",
      ).every(({ code, revision }) => revision === (reissuedRevision[code] ?? "2026.08/01")),
    ).toBe(true);
    expect(
      LEGAL_RELEASES.filter(
        ({ code, operatorProfileId }) =>
          operatorProfileId === "operator-2026-08-15" &&
          code !== "MKR-INS-01" &&
          code !== "MKR-INS-02" &&
          code !== "MKR-INS-03" &&
          code !== "MKR-INS-04" &&
          code !== "MKR-INS-08" &&
          code !== "MKR-INS-09" &&
          code !== "MKR-INS-10" &&
          code !== "MKR-INS-12" &&
          code !== "MKR-INS-13" &&
          code !== "MKR-INS-14",
      ).every(({ effectiveDate }) => effectiveDate === "2026-08-15"),
    ).toBe(true);
    expect(findLegalRelease("MKR-INS-01").effectiveDate).toBe("2026-10-30");
    expect(findLegalRelease("MKR-INS-02").effectiveDate).toBe("2026-10-29");
    expect(findLegalRelease("MKR-INS-03").effectiveDate).toBe("2026-10-30");
    expect(findLegalRelease("MKR-INS-04").effectiveDate).toBe("2026-11-13");
    expect(findLegalRelease("MKR-INS-08").effectiveDate).toBe("2026-11-13");
    expect(findLegalRelease("MKR-INS-09").effectiveDate).toBe("2026-10-29");
    expect(findLegalRelease("MKR-INS-10").effectiveDate).toBe("2026-10-29");
    expect(findLegalRelease("MKR-INS-12").effectiveDate).toBe("2026-11-13");
    expect(findLegalRelease("MKR-INS-13").effectiveDate).toBe("2026-10-30");
    expect(findLegalRelease("MKR-INS-14").effectiveDate).toBe("2026-11-13");
    expect(new Set(LEGAL_RELEASES.flatMap(({ routes }) => Object.values(routes))).size).toBe(46);
    expect(findLegalRelease("MKR-INS-15").effectiveDate).toBe("2026-11-13");
    expect(findLegalRelease("MKR-INS-16").effectiveDate).toBe("2026-11-13");
    expect(findLegalRelease("MKR-INS-19")).toMatchObject({
      effectiveDate: "2026-12-18",
      revision: "2026.12/01",
      routes: {
        ru: "/instruktsii/tsifry-rasshireniya-sscc/",
        en: "/en/instructions/sscc-extension-digits/",
      },
    });
    expect(findLegalRelease("MKR-INS-18")).toMatchObject({
      effectiveDate: "2026-12-18",
      revision: "2026.12/01",
      routes: { ru: "/instruktsii/puly-sscc/", en: "/en/instructions/sscc-pools/" },
    });
    expect(findLegalRelease("MKR-INS-17")).toMatchObject({
      effectiveDate: "2026-12-09",
      revision: "2026.12/01",
      routes: { ru: "/instruktsii/chestny-znak/", en: "/en/instructions/chestny-znak/" },
    });
    expect(findLegalRelease("MKR-PD-02").revision).toBe("2026.10/01");
    expect(findLegalRelease("MKR-PD-02", "2026.08/01")).toBe(LEGAL_RELEASES[1]);
  });

  it("accepts a year-month revision with a two-digit sequence", () => {
    expect(parseLegalRevision("2026.08/01")).toEqual({ yearMonth: "2026.08", sequence: "01" });
  });

  it.each(["2026.08.01", "2026.08/1", "2026.08/00", "2026.08/100"])(
    "rejects an invalid legal revision %s",
    (revision) => {
      expect(() => parseLegalRevision(revision)).toThrow(/invalid legal revision/i);
    },
  );

  it("rejects duplicate code and revision pairs", () => {
    expect(() => validateLegalRegistry([...LEGAL_RELEASES, LEGAL_RELEASES[0]!])).toThrow(
      /duplicate release/i,
    );
  });

  it("rejects duplicate public routes", () => {
    const releases = cloneReleases();
    releases[1] = { ...releases[1]!, routes: releases[0]!.routes };
    expect(() => validateLegalRegistry(releases)).toThrow(/duplicate route/i);
  });

  it.each([
    ["invalid code", { code: "MKR-UNKNOWN-01" }],
    ["invalid year-month revision", { revision: "2026.13/01" }],
    ["zero revision sequence", { revision: "2026.08/00" }],
    ["non-two-digit revision sequence", { revision: "2026.02/1" }],
    ["invalid ISO date", { effectiveDate: "2026-02-31" }],
  ])("rejects %s", (_label, mutation) => {
    const releases = cloneReleases();
    releases[0] = { ...releases[0]!, ...mutation } as LegalDocumentRelease;
    expect(() => validateLegalRegistry(releases)).toThrow();
  });

  it("rejects missing or mismatched locale routes", () => {
    const missing = cloneReleases();
    missing[0] = {
      ...missing[0]!,
      routes: { ru: missing[0]!.routes.ru },
    } as LegalDocumentRelease;
    expect(() => validateLegalRegistry(missing)).toThrow(/must define routes exactly for/i);

    const mismatched = cloneReleases();
    mismatched[0] = {
      ...mismatched[0]!,
      routes: { ...mismatched[0]!.routes, en: "/privacy/" },
    } as unknown as LegalDocumentRelease;
    expect(() => validateLegalRegistry(mismatched)).toThrow(/English route/i);
  });

  it("rejects two active releases for one code", () => {
    const oldRelease: LegalDocumentRelease = {
      ...LEGAL_RELEASES[0]!,
      status: "active",
      revision: "2026.07/01",
      effectiveDate: "2026-07-01",
      routes: { ru: "/legal/archive/privacy-2026-07/", en: "/en/legal/archive/privacy-2026-07/" },
    };
    expect(() => validateLegalRegistry([...LEGAL_RELEASES, oldRelease])).toThrow(
      /multiple active/i,
    );
  });

  it("rejects supersedes references that are unknown or not older", () => {
    const unknown = cloneReleases();
    unknown[0] = { ...unknown[0]!, supersedes: "MKR-PD-01/2025.01/01" };
    expect(() => validateLegalRegistry(unknown)).toThrow(/unknown supersedes/i);

    const newer: LegalDocumentRelease = {
      ...LEGAL_RELEASES[0]!,
      revision: "2026.09/01",
      effectiveDate: "2026-09-01",
      status: "superseded",
      routes: { ru: "/legal/archive/privacy-2026-09/", en: "/en/legal/archive/privacy-2026-09/" },
    };
    const current = cloneReleases();
    current[0] = { ...current[0]!, supersedes: "MKR-PD-01/2026.09/01" };
    expect(() => validateLegalRegistry([...current, newer])).toThrow(/older release/i);
  });

  it("rejects an active consent release inconsistent with the shared identifier", () => {
    const releases = cloneReleases();
    const index = releases.findIndex(
      (release) => release.code === "MKR-PD-02" && release.status === "active",
    );
    releases[index] = { ...releases[index]!, revision: "2026.10/02" };
    expect(() => validateLegalRegistry(releases)).toThrow(/consent identifier/i);
  });

  it("classifies document kinds and release locales", async () => {
    const { legalDocumentKind, legalReleaseLocales } = await import("../src/index.js");
    expect(legalDocumentKind("MKR-PD-01")).toBe("legal");
    expect(legalDocumentKind("MKR-DPA-01")).toBe("template");
    expect(legalDocumentKind("MKR-INS-01")).toBe("instruction");
    expect(legalDocumentKind("MKR-INS-02")).toBe("instruction");
    expect(legalDocumentKind("MKR-INS-03")).toBe("instruction");
    expect(legalDocumentKind("MKR-INS-04")).toBe("instruction");
    expect(legalDocumentKind("MKR-INS-08")).toBe("instruction");
    expect(legalDocumentKind("MKR-INS-09")).toBe("instruction");
    expect(legalReleaseLocales("MKR-BRD-01")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-01")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-02")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-03")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-04")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-08")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-09")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-10")).toEqual(["ru", "en"]);
    expect(legalDocumentKind("MKR-INS-12")).toBe("instruction");
    expect(legalReleaseLocales("MKR-INS-12")).toEqual(["ru", "en"]);
    expect(legalDocumentKind("MKR-INS-13")).toBe("instruction");
    expect(legalReleaseLocales("MKR-INS-13")).toEqual(["ru", "en"]);
    expect(legalDocumentKind("MKR-INS-14")).toBe("instruction");
    expect(legalReleaseLocales("MKR-INS-14")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-17")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-18")).toEqual(["ru", "en"]);
    expect(legalReleaseLocales("MKR-INS-19")).toEqual(["ru", "en"]);
  });

  it("requires paired routes for every published instruction and for legal releases", () => {
    // Every published instruction is in
    // INSTRUCTION_EN_PUBLISHED, so each one now carries the same paired-route
    // obligation as a legal document.
    const ruOnlyLegal = cloneReleases();
    delete (ruOnlyLegal[0] as { routes: { en?: string } }).routes.en;
    expect(() => validateLegalRegistry(ruOnlyLegal)).toThrow(/must define routes exactly for/);

    for (const code of [
      "MKR-INS-01",
      "MKR-INS-09",
      "MKR-INS-10",
      "MKR-INS-17",
      "MKR-INS-18",
      "MKR-INS-19",
    ] as const) {
      const releases = cloneReleases();
      const release = releases.find((entry) => entry.code === code);
      delete (release as unknown as { routes: { en?: string } }).routes.en;
      expect(() => validateLegalRegistry(releases)).toThrow(/must define routes exactly for/);
    }
  });
});
