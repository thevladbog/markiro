import type { LegalIdentity, LegalRevision } from "./identity.js";

export type { LegalIdentity, LegalRevision } from "./identity.js";

export type LegalLocale = "ru" | "en";

export type LegalDocumentCode =
  | "MKR-PD-01"
  | "MKR-PD-02"
  | "MKR-LIC-01"
  | "MKR-ADV-01"
  | "MKR-PD-03"
  | "MKR-PUB-01"
  | "MKR-DPA-01"
  | "MKR-BRD-01"
  | "MKR-INS-01"
  | "MKR-INS-02"
  | "MKR-INS-03"
  | "MKR-INS-04"
  | "MKR-INS-08"
  | "MKR-INS-09"
  | "MKR-INS-10"
  | "MKR-INS-12"
  | "MKR-INS-13"
  | "MKR-INS-14"
  | "MKR-INS-15"
  | "MKR-INS-16"
  | "MKR-INS-17"
  | "MKR-INS-18"
  | "MKR-INS-19";

export type LegalDocumentKind = "legal" | "template" | "instruction";

export type LegalDocumentStatus = "draft" | "active" | "superseded" | "withdrawn";

export type LegalOperatorProfileId = "operator-2026-08-15" | "operator-2026-10-30";

export type LegalBlock =
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "ordered-list" | "unordered-list"; readonly items: readonly string[] }
  | {
      readonly kind: "definition-list";
      readonly items: readonly { readonly term: string; readonly detail: string }[];
    }
  | {
      readonly kind: "table";
      readonly columns: readonly string[];
      readonly rows: readonly (readonly string[])[];
      // Relative column widths. Omitted means equal columns; a form whose
      // description column carries the text needs an explicit ratio.
      readonly columnRatios?: readonly number[];
      readonly caption?: string;
    }
  | {
      readonly kind: "step";
      readonly title: string;
      readonly text: string;
      readonly image?: { readonly id: string; readonly caption: string };
      readonly expected?: string;
    }
  | { readonly kind: "callout"; readonly tone: "info" | "warning"; readonly text: string };

export interface LegalDocumentLocaleContent {
  /** A compact document already includes its revision table in the controlled content. */
  readonly printLayout?: "compact";
  readonly locale: LegalLocale;
  readonly title: string;
  readonly summary: string;
  readonly sections: readonly {
    readonly id: string;
    readonly heading: string;
    readonly blocks: readonly LegalBlock[];
    // Multi-part documents whose parts are signed separately (a contract and
    // its appendices) must not start a part mid-page.
    readonly startsPage?: boolean;
  }[];
}

export interface LegalDocumentRelease extends LegalIdentity {
  readonly code: LegalDocumentCode;
  readonly revision: LegalRevision;
  readonly status: LegalDocumentStatus;
  readonly operatorProfileId: LegalOperatorProfileId;
  readonly routes: { readonly ru: `/${string}/`; readonly en?: `/en/${string}/` };
  readonly supersedes?: `${LegalDocumentCode}/${LegalRevision}`;
}

export interface LegalDocumentSource {
  readonly releaseKey: `${LegalDocumentCode}/${LegalRevision}`;
  readonly content: {
    readonly ru: LegalDocumentLocaleContent;
    readonly en?: LegalDocumentLocaleContent;
  };
}

export interface LegalOperatorProfile {
  readonly name: string;
  readonly address: string;
  readonly email: string;
  readonly phone: string;
  readonly site: `https://${string}`;
}
