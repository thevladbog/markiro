import { LICENSE_SITE_CONTENT } from "./documents/license-site.js";
import { BRAND_LETTERHEAD_CONTENT } from "./documents/brand-letterhead.js";
import { CABINET_CATALOG_PRODUCT_CONTENT } from "./documents/cabinet-catalog-product.js";
import { CABINET_SHIFT_PLANNING_CONTENT } from "./documents/cabinet-shift-planning.js";
import { CABINET_SHIFT_CLOSE_CONTENT } from "./documents/cabinet-shift-close.js";
import { CONSENT_CONTENT } from "./documents/consent.js";
import { HANDHELD_WAREHOUSE_CONTENT } from "./documents/handheld-warehouse.js";
import { PRIVACY_CONTENT } from "./documents/privacy.js";
import { STATION_EXCEPTIONS_CONTENT } from "./documents/station-exceptions.js";
import { STATION_OPERATOR_SHIFT_CONTENT } from "./documents/station-operator-shift.js";
import { STATION_WORK_CYCLE_CONTENT } from "./documents/station-work-cycle.js";
import { STANDALONE_CHESTNY_ZNAK_CONTENT } from "./documents/standalone-chestny-znak.js";
import { STANDALONE_SSCC_POOLS_CONTENT } from "./documents/standalone-sscc-pools.js";
import { STANDALONE_SSCC_EXTENSION_DIGITS_CONTENT } from "./documents/standalone-sscc-extension-digits.js";
import { STANDALONE_BACKUPS_CONTENT } from "./documents/standalone-backups.js";
import { STANDALONE_MARKED_SETS_CONTENT } from "./documents/standalone-marked-sets.js";
import { STANDALONE_WAREHOUSE_CONTENT } from "./documents/standalone-warehouse.js";
import { STANDALONE_INSTALL_CONTENT } from "./documents/standalone-install.js";
import { STATION_WORKSTATION_SETUP_CONTENT } from "./documents/station-workstation-setup.js";
import { TENANT_PROCESSING_CONTENT } from "./documents/tenant-processing.js";
import { formatLegalEffectiveDate, parseLegalRevision } from "./identity.js";
import type { LegalRevision } from "./identity.js";
import type {
  LegalDocumentCode,
  LegalDocumentKind,
  LegalDocumentLocaleContent,
  LegalDocumentRelease,
  LegalDocumentSource,
  LegalLocale,
} from "./types.js";

export const CURRENT_DEMO_CONSENT_ID = "MKR-PD-02/2026.10/01" as const;

const LEGAL_DOCUMENT_CODES = [
  "MKR-PD-01",
  "MKR-PD-02",
  "MKR-LIC-01",
  "MKR-ADV-01",
  "MKR-PD-03",
  "MKR-PUB-01",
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
] as const;
const LEGAL_DOCUMENT_STATUSES = ["draft", "active", "superseded", "withdrawn"] as const;

export const LEGAL_DOCUMENT_KIND_BY_CODE = {
  "MKR-PD-01": "legal",
  "MKR-PD-02": "legal",
  "MKR-LIC-01": "legal",
  "MKR-ADV-01": "legal",
  "MKR-PD-03": "legal",
  "MKR-PUB-01": "template",
  "MKR-DPA-01": "template",
  "MKR-BRD-01": "template",
  "MKR-INS-01": "instruction",
  "MKR-INS-02": "instruction",
  "MKR-INS-03": "instruction",
  "MKR-INS-04": "instruction",
  "MKR-INS-08": "instruction",
  "MKR-INS-09": "instruction",
  "MKR-INS-10": "instruction",
  "MKR-INS-12": "instruction",
  "MKR-INS-13": "instruction",
  "MKR-INS-14": "instruction",
  "MKR-INS-15": "instruction",
  "MKR-INS-16": "instruction",
  "MKR-INS-17": "instruction",
  "MKR-INS-18": "instruction",
  "MKR-INS-19": "instruction",
} as const satisfies Record<LegalDocumentCode, LegalDocumentKind>;

export function legalDocumentKind(code: LegalDocumentCode): LegalDocumentKind {
  return LEGAL_DOCUMENT_KIND_BY_CODE[code];
}

// Instructions publish English incrementally: a code joins this set once its
// translated content, English frames and landing page all exist.
const INSTRUCTION_EN_PUBLISHED: ReadonlySet<LegalDocumentCode> = new Set([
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
]);

const RUSSIAN_ONLY_LEGAL: ReadonlySet<LegalDocumentCode> = new Set([
  "MKR-LIC-01",
  "MKR-ADV-01",
  "MKR-PD-03",
  "MKR-PUB-01",
]);

export function legalReleaseLocales(code: LegalDocumentCode): readonly LegalLocale[] {
  if (RUSSIAN_ONLY_LEGAL.has(code)) return ["ru"];
  if (legalDocumentKind(code) !== "instruction") return ["ru", "en"];
  return INSTRUCTION_EN_PUBLISHED.has(code) ? ["ru", "en"] : ["ru"];
}

export function requireLegalContent(
  source: LegalDocumentSource,
  locale: LegalLocale,
): LegalDocumentLocaleContent {
  const content = source.content[locale];
  if (!content) throw new Error(`Legal document has no ${locale} content: ${source.releaseKey}`);
  return content;
}

export const LEGAL_RELEASES = [
  {
    code: "MKR-PD-01",
    revision: "2026.08/01",
    effectiveDate: "2026-08-15",
    status: "superseded",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/legal/archive/MKR-PD-01/2026.08/01/",
      en: "/en/legal/archive/MKR-PD-01/2026.08/01/",
    },
  },
  {
    code: "MKR-PD-02",
    revision: "2026.08/01",
    effectiveDate: "2026-08-15",
    status: "superseded",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/legal/archive/MKR-PD-02/2026.08/01/",
      en: "/en/legal/archive/MKR-PD-02/2026.08/01/",
    },
  },
  {
    code: "MKR-DPA-01",
    revision: "2026.08/01",
    effectiveDate: "2026-08-15",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/legal/tenant-data-processing/",
      en: "/en/legal/tenant-data-processing/",
    },
  },
  {
    code: "MKR-BRD-01",
    revision: "2026.08/01",
    effectiveDate: "2026-08-15",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: { ru: "/legal/brand-letterhead/", en: "/en/legal/brand-letterhead/" },
  },
  {
    code: "MKR-INS-01",
    revision: "2026.10/02",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/stantsiya-vkhod-i-start-smeny/",
      en: "/en/instructions/station-sign-in-and-shift-start/",
    },
  },
  {
    code: "MKR-INS-02",
    revision: "2026.10/01",
    effectiveDate: "2026-10-29",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/rabochiy-tsikl-skanirovaniya-i-agregatsii/",
      en: "/en/instructions/scanning-and-aggregation-work-cycle/",
    },
  },
  {
    code: "MKR-INS-03",
    revision: "2026.10/02",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/isklyucheniya-i-vosstanovlenie/",
      en: "/en/instructions/exceptions-and-recovery/",
    },
  },
  {
    code: "MKR-INS-04",
    revision: "2026.11/01",
    effectiveDate: "2026-11-13",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/nastroyka-rabochego-mesta/",
      en: "/en/instructions/workstation-setup/",
    },
  },
  {
    code: "MKR-INS-08",
    revision: "2026.11/01",
    effectiveDate: "2026-11-13",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/smena-planirovanie/",
      en: "/en/instructions/shift-planning/",
    },
  },
  {
    code: "MKR-INS-09",
    revision: "2026.10/01",
    effectiveDate: "2026-10-29",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/smena-zakrytie/",
      en: "/en/instructions/shift-closing/",
    },
  },
  {
    code: "MKR-INS-10",
    revision: "2026.10/01",
    effectiveDate: "2026-10-29",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/katalog-kartochka-tovara/",
      en: "/en/instructions/product-catalog-card/",
    },
  },
  {
    code: "MKR-INS-12",
    revision: "2026.11/01",
    effectiveDate: "2026-11-13",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/ustanovka-i-pervyy-zapusk/",
      en: "/en/instructions/installation-and-first-run/",
    },
  },
  {
    code: "MKR-INS-13",
    revision: "2026.10/02",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/rezervnye-kopii/",
      en: "/en/instructions/backups-and-restore/",
    },
  },
  {
    code: "MKR-INS-14",
    revision: "2026.11/01",
    effectiveDate: "2026-11-13",
    status: "active",
    operatorProfileId: "operator-2026-08-15",
    routes: {
      ru: "/instruktsii/tsd/",
      en: "/en/instructions/handheld-terminal/",
    },
  },
  {
    code: "MKR-INS-15",
    revision: "2026.11/01",
    effectiveDate: "2026-11-13",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/instruktsii/skladskie-palety-na-stantsii/",
      en: "/en/instructions/warehouse-pallets-at-station/",
    },
  },
  {
    code: "MKR-INS-16",
    revision: "2026.11/01",
    effectiveDate: "2026-11-13",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/instruktsii/markirovannye-nabory/",
      en: "/en/instructions/marked-sets/",
    },
  },
  {
    code: "MKR-INS-17",
    revision: "2026.12/01",
    effectiveDate: "2026-12-09",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: { ru: "/instruktsii/chestny-znak/", en: "/en/instructions/chestny-znak/" },
  },
  {
    code: "MKR-INS-18",
    revision: "2026.12/01",
    effectiveDate: "2026-12-18",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: { ru: "/instruktsii/puly-sscc/", en: "/en/instructions/sscc-pools/" },
  },
  {
    code: "MKR-INS-19",
    revision: "2026.12/01",
    effectiveDate: "2026-12-18",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/instruktsii/tsifry-rasshireniya-sscc/",
      en: "/en/instructions/sscc-extension-digits/",
    },
  },
  {
    code: "MKR-LIC-01",
    revision: "2026.10/01",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/legal/autonom-license/",
    },
  },
  {
    code: "MKR-PD-02",
    revision: "2026.10/01",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/personal-data-consent/",
      en: "/en/personal-data-consent/",
    },
    supersedes: "MKR-PD-02/2026.08/01",
  },
  {
    code: "MKR-ADV-01",
    revision: "2026.10/01",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/legal/advertising-consent/",
    },
  },
  {
    code: "MKR-PD-03",
    revision: "2026.10/01",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/legal/newsletter-data-consent/",
    },
  },
  {
    code: "MKR-PD-01",
    revision: "2026.10/01",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/privacy/",
      en: "/en/privacy/",
    },
    supersedes: "MKR-PD-01/2026.08/01",
  },
  {
    code: "MKR-PUB-01",
    revision: "2026.10/01",
    effectiveDate: "2026-10-30",
    status: "active",
    operatorProfileId: "operator-2026-10-30",
    routes: {
      ru: "/legal/logo-and-review/",
    },
  },
] as const satisfies readonly LegalDocumentRelease[];

export const LEGAL_DOCUMENTS: readonly LegalDocumentSource[] = [
  { releaseKey: "MKR-LIC-01/2026.10/01", content: LICENSE_SITE_CONTENT["MKR-LIC-01"] },
  { releaseKey: "MKR-PD-02/2026.10/01", content: LICENSE_SITE_CONTENT["MKR-PD-02"] },
  { releaseKey: "MKR-ADV-01/2026.10/01", content: LICENSE_SITE_CONTENT["MKR-ADV-01"] },
  { releaseKey: "MKR-PD-03/2026.10/01", content: LICENSE_SITE_CONTENT["MKR-PD-03"] },
  { releaseKey: "MKR-PD-01/2026.10/01", content: LICENSE_SITE_CONTENT["MKR-PD-01"] },
  { releaseKey: "MKR-PUB-01/2026.10/01", content: LICENSE_SITE_CONTENT["MKR-PUB-01"] },

  { releaseKey: "MKR-PD-01/2026.08/01", content: PRIVACY_CONTENT },
  { releaseKey: "MKR-PD-02/2026.08/01", content: CONSENT_CONTENT },
  { releaseKey: "MKR-DPA-01/2026.08/01", content: TENANT_PROCESSING_CONTENT },
  { releaseKey: "MKR-BRD-01/2026.08/01", content: BRAND_LETTERHEAD_CONTENT },
  { releaseKey: "MKR-INS-01/2026.10/02", content: STATION_OPERATOR_SHIFT_CONTENT },
  { releaseKey: "MKR-INS-02/2026.10/01", content: STATION_WORK_CYCLE_CONTENT },
  { releaseKey: "MKR-INS-03/2026.10/02", content: STATION_EXCEPTIONS_CONTENT },
  { releaseKey: "MKR-INS-04/2026.11/01", content: STATION_WORKSTATION_SETUP_CONTENT },
  { releaseKey: "MKR-INS-08/2026.11/01", content: CABINET_SHIFT_PLANNING_CONTENT },
  { releaseKey: "MKR-INS-09/2026.10/01", content: CABINET_SHIFT_CLOSE_CONTENT },
  { releaseKey: "MKR-INS-10/2026.10/01", content: CABINET_CATALOG_PRODUCT_CONTENT },
  { releaseKey: "MKR-INS-12/2026.11/01", content: STANDALONE_INSTALL_CONTENT },
  { releaseKey: "MKR-INS-13/2026.10/02", content: STANDALONE_BACKUPS_CONTENT },
  { releaseKey: "MKR-INS-14/2026.11/01", content: HANDHELD_WAREHOUSE_CONTENT },
  { releaseKey: "MKR-INS-15/2026.11/01", content: STANDALONE_WAREHOUSE_CONTENT },
  { releaseKey: "MKR-INS-16/2026.11/01", content: STANDALONE_MARKED_SETS_CONTENT },
  { releaseKey: "MKR-INS-17/2026.12/01", content: STANDALONE_CHESTNY_ZNAK_CONTENT },
  { releaseKey: "MKR-INS-18/2026.12/01", content: STANDALONE_SSCC_POOLS_CONTENT },
  { releaseKey: "MKR-INS-19/2026.12/01", content: STANDALONE_SSCC_EXTENSION_DIGITS_CONTENT },
];

function compareLegalRevisions(left: LegalRevision, right: LegalRevision): number {
  const leftParts = parseLegalRevision(left);
  const rightParts = parseLegalRevision(right);
  const leftYear = Number(leftParts.yearMonth.slice(0, 4));
  const leftMonth = Number(leftParts.yearMonth.slice(5));
  const rightYear = Number(rightParts.yearMonth.slice(0, 4));
  const rightMonth = Number(rightParts.yearMonth.slice(5));

  return (
    leftYear - rightYear ||
    leftMonth - rightMonth ||
    Number(leftParts.sequence) - Number(rightParts.sequence)
  );
}

function assertLocaleRoutes(code: LegalDocumentCode, routes: LegalDocumentRelease["routes"]): void {
  const expectedLocales = legalReleaseLocales(code);
  const entries = Object.entries(routes) as [LegalLocale, string][];
  if (
    entries.length !== expectedLocales.length ||
    expectedLocales.some((locale) => !(locale in routes))
  ) {
    throw new Error(
      `Legal release ${code} must define routes exactly for: ${expectedLocales.join(", ")}`,
    );
  }

  for (const [locale, route] of entries) {
    if (!route.startsWith("/") || !route.endsWith("/") || route.includes("://")) {
      throw new Error(`Invalid external legal route: ${route}`);
    }
    if (locale === "en" && !route.startsWith("/en/")) {
      throw new Error(`English route must start with /en/: ${route}`);
    }
    if (locale === "ru" && route.startsWith("/en/")) {
      throw new Error(`Russian route must not start with /en/: ${route}`);
    }
  }
}

export function validateLegalRegistry(releases: readonly LegalDocumentRelease[]): void {
  const releaseKeys = new Set<string>();
  const routes = new Set<string>();
  const activeCodes = new Set<LegalDocumentCode>();

  for (const release of releases) {
    if (!(LEGAL_DOCUMENT_CODES as readonly string[]).includes(release.code)) {
      throw new Error(`Invalid legal document code: ${String(release.code)}`);
    }
    if (!(LEGAL_DOCUMENT_STATUSES as readonly string[]).includes(release.status)) {
      throw new Error(`Invalid legal document status: ${String(release.status)}`);
    }
    try {
      parseLegalRevision(release.revision);
    } catch {
      throw new Error(`Invalid legal document revision: ${release.revision}`);
    }
    try {
      formatLegalEffectiveDate(release.effectiveDate, "ru");
    } catch {
      throw new Error(`Invalid legal document effective date: ${release.effectiveDate}`);
    }
    if (
      release.operatorProfileId !== "operator-2026-08-15" &&
      release.operatorProfileId !== "operator-2026-10-30"
    ) {
      throw new Error(`Unknown operator profile: ${String(release.operatorProfileId)}`);
    }

    const releaseKey = `${release.code}/${release.revision}`;
    if (releaseKeys.has(releaseKey)) throw new Error(`Duplicate release: ${releaseKey}`);
    releaseKeys.add(releaseKey);

    assertLocaleRoutes(release.code, release.routes);
    for (const route of Object.values(release.routes)) {
      if (routes.has(route)) throw new Error(`Duplicate route: ${route}`);
      routes.add(route);
    }

    if (release.status === "active") {
      if (activeCodes.has(release.code)) {
        throw new Error(`Multiple active releases for ${release.code}`);
      }
      activeCodes.add(release.code);
    }
  }

  for (const release of releases) {
    if (!release.supersedes) continue;
    if (!releaseKeys.has(release.supersedes)) {
      throw new Error(`Unknown supersedes reference: ${release.supersedes}`);
    }
    const separator = release.supersedes.indexOf("/");
    const supersededRevision = release.supersedes.slice(separator + 1) as LegalRevision;
    if (compareLegalRevisions(supersededRevision, release.revision) >= 0) {
      throw new Error(`Supersedes must reference an older release: ${release.supersedes}`);
    }
  }

  const activeConsent = releases.find(
    ({ code, status }) => code === "MKR-PD-02" && status === "active",
  );
  if (
    !activeConsent ||
    `${activeConsent.code}/${activeConsent.revision}` !== CURRENT_DEMO_CONSENT_ID
  ) {
    throw new Error("Active consent release is inconsistent with the current consent identifier");
  }
}

export function findLegalRelease(code: LegalDocumentCode, revision?: string): LegalDocumentRelease {
  const release = LEGAL_RELEASES.find(
    (candidate) =>
      candidate.code === code &&
      (revision === undefined ? candidate.status === "active" : candidate.revision === revision),
  );
  if (!release) throw new Error(`Legal release not found: ${code}/${revision ?? "active"}`);
  return release;
}

export function findLegalDocument(code: LegalDocumentCode, revision?: string): LegalDocumentSource {
  const release = findLegalRelease(code, revision);
  const releaseKey = `${release.code}/${release.revision}`;
  const source = LEGAL_DOCUMENTS.find((candidate) => candidate.releaseKey === releaseKey);
  if (!source) throw new Error(`Legal document source not found: ${releaseKey}`);
  return source;
}

validateLegalRegistry(LEGAL_RELEASES);
