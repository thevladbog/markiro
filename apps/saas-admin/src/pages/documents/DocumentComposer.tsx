import type { OperatorBankAccount } from "@markiro/platform-contracts";
import { Alert, SectionHeader, Spinner } from "@markiro/ui";
import { lazy, Suspense, type ReactNode, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import type { CatalogVersionDto } from "../catalog/api.js";
import type { TenantListItem } from "../tenants/api.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import {
  calculateDocumentTotals,
  documentDraftReducer,
  normalizeDocumentDraftPrices,
  normalizeMoneyInput,
  validateDocumentDraft,
  type DocumentDraft,
} from "./documentDraft.js";
import { CatalogPositionPicker } from "./CatalogPositionPicker.js";
import { DocumentLines } from "./DocumentLines.js";
import { DocumentSummary } from "./DocumentSummary.js";
import { TenantPicker } from "./TenantPicker.js";
import { SellerAccountPicker } from "./SellerAccountPicker.js";

import "./document-editor.css";

const OfferTermsEditor = lazy(() =>
  import("../offers/OfferTermsEditor.js").then(({ OfferTermsEditor }) => ({
    default: OfferTermsEditor,
  })),
);

export interface DocumentComposerProps {
  kind: "invoice" | "offer";
  initialDraft?: DocumentDraft;
  editing?: boolean;
  headerActions?: ReactNode;
  lockedTenantName?: string;
  tenants: readonly TenantListItem[];
  catalog: readonly CatalogVersionDto[];
  sellerAccounts?: readonly OperatorBankAccount[];
  loadingSellerAccounts?: boolean;
  loadingSources: boolean;
  lockedTenantId?: string;
  submitting: boolean;
  submitError?: string;
  onSubmit: (draft: DocumentDraft) => Promise<void>;
  onSuccess?: () => void;
  onCancel: () => void;
}

function emptyDraft(): DocumentDraft {
  return { tenantId: "", applicationMode: "automatic", date: "", lines: [] };
}

function snapshot(draft: DocumentDraft) {
  return JSON.stringify(draft);
}

export function DocumentComposer({
  kind,
  initialDraft,
  editing = false,
  headerActions,
  lockedTenantName,
  tenants,
  catalog,
  sellerAccounts = [],
  loadingSellerAccounts = false,
  loadingSources,
  lockedTenantId,
  submitting,
  submitError,
  onSubmit,
  onSuccess,
  onCancel,
}: DocumentComposerProps) {
  const { t } = useTranslation();
  const initial = useMemo(() => {
    const base = initialDraft ?? emptyDraft();
    if (base.sellerBankAccountId !== undefined) return base;
    const defaultAccount = sellerAccounts.find(
      (account) => account.status === "active" && account.isDefault,
    );
    return defaultAccount ? { ...base, sellerBankAccountId: defaultAccount.id } : base;
  }, [initialDraft, sellerAccounts]);
  const [draft, setDraft] = useState<DocumentDraft>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [separate, setSeparate] = useState(false);
  const nextLineId = useRef(0);
  const dirty = snapshot(draft) !== snapshot(initial);
  const guard = useNavigationGuard(dirty, submitting);
  const preview = normalizeDocumentDraftPrices(draft);
  const complete = preview.lines.every(
    (line) =>
      Number.isInteger(line.quantity) &&
      line.quantity > 0 &&
      /^\d{1,12}\.\d{2}$/.test(line.agreedUnitPrice),
  );
  const totals = complete
    ? calculateDocumentTotals(draft.sourceOfferId ? "offer" : kind, preview.lines)
    : null;

  const dispatch = (action: Parameters<typeof documentDraftReducer>[1]) => {
    setDraft((current) => documentDraftReducer(current, action));
    setErrors({});
  };

  const submit = async () => {
    if (submitting) return;
    const normalizedDraft = normalizeDocumentDraftPrices(draft);
    if (snapshot(normalizedDraft) !== snapshot(draft)) setDraft(normalizedDraft);
    const nextErrors = validateDocumentDraft(normalizedDraft, kind);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    try {
      await onSubmit(normalizedDraft);
    } catch {
      return;
    }
    guard.allowNextNavigation();
    onSuccess?.();
  };

  const addCatalogPosition = (version: CatalogVersionDto) => {
    nextLineId.current += 1;
    dispatch({
      type: "catalog.added",
      version,
      separate,
      id: `document-line-${nextLineId.current}`,
    });
    setSeparate(false);
  };

  const fixedTenantId = lockedTenantId ?? (draft.sourceOfferId ? draft.tenantId : undefined);
  const fixedTenantName =
    lockedTenantName ?? tenants.find((tenant) => tenant.id === fixedTenantId)?.name;
  return (
    <div className="document-composer">
      <SectionHeader
        title={t(editing ? "offerWorkspace.editDraft" : `documents.title.${kind}`)}
        description={
          fixedTenantId ? (
            <span title={fixedTenantId}>
              {t(
                editing || draft.sourceOfferId
                  ? "offerWorkspace.tenant"
                  : "documents.lockedRequestTenant",
                { tenantId: fixedTenantName ?? fixedTenantId },
              )}
            </span>
          ) : undefined
        }
        actions={headerActions}
      />
      <form
        className="document-composer__form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={submitting} className="document-composer__fieldset">
          <div className="document-composer__workspace">
            <div className="document-composer__parties">
              {!fixedTenantId && (
                <TenantPicker
                  tenants={tenants}
                  value={draft.tenantId}
                  loading={loadingSources}
                  {...(errors.tenantId ? { error: t(`documents.errors.${errors.tenantId}`) } : {})}
                  onValueChange={(tenantId) => dispatch({ type: "tenant.selected", tenantId })}
                />
              )}
              <SellerAccountPicker
                accounts={sellerAccounts}
                {...(draft.sellerBankAccountId !== undefined
                  ? { value: draft.sellerBankAccountId }
                  : {})}
                loading={loadingSellerAccounts}
                onValueChange={(accountId) =>
                  dispatch({ type: "sellerAccount.selected", accountId })
                }
              />
              <p className="document-composer__notice">{t("documents.snapshotNotice")}</p>
            </div>
            <section className="document-composer__items" aria-labelledby="document-lines-title">
              <h2 id="document-lines-title">{t("documents.lines")}</h2>
              {!draft.sourceOfferId ? (
                <CatalogPositionPicker
                  catalog={catalog}
                  loading={loadingSources}
                  separate={separate}
                  offlineTenant={
                    tenants.find((tenant) => tenant.id === draft.tenantId)?.cabinetAccess === "none"
                  }
                  onSeparateChange={setSeparate}
                  onSelected={addCatalogPosition}
                />
              ) : (
                <Alert tone="info">{t("commercial.sourceFrozen")}</Alert>
              )}
              {kind === "offer" && draft.lines.some((line) => !line.commercialTerms) ? (
                <Alert tone="warn" role="status">
                  {t("offerWorkspace.legacyDraftHint")}{" "}
                  <Link to="/catalog">{t("offerWorkspace.openCatalog")}</Link>
                </Alert>
              ) : null}
              {draft.lines.length === 0 ? (
                <p className="document-composer__onboarding">{t("documents.emptyOnboarding")}</p>
              ) : (
                <DocumentLines
                  submitting={submitting}
                  kind={kind}
                  draft={draft}
                  errors={errors}
                  onQuantityChange={(line, quantity) =>
                    dispatch({ type: "line.quantityChanged", id: line.id, quantity })
                  }
                  onPriceChange={(line, price) =>
                    dispatch({ type: "line.priceChanged", id: line.id, price })
                  }
                  onPriceBlur={(line, price) =>
                    dispatch({
                      type: "line.priceChanged",
                      id: line.id,
                      price: normalizeMoneyInput(price),
                    })
                  }
                  onDescriptionChange={(line, description) =>
                    dispatch({ type: "line.descriptionChanged", id: line.id, description })
                  }
                  onPriceOverrideReasonChange={(line, reason) =>
                    dispatch({ type: "line.priceOverrideReasonChanged", id: line.id, reason })
                  }
                  onVatIncludedChange={(line, included) =>
                    dispatch({ type: "line.vatIncludedChanged", id: line.id, included })
                  }
                  onPolicyChange={(line, policy) =>
                    dispatch({ type: "line.policyChanged", id: line.id, policy })
                  }
                  onTermChange={(line, termStart, termEnd) =>
                    dispatch({ type: "line.termChanged", id: line.id, termStart, termEnd })
                  }
                  onMove={(line, direction) =>
                    dispatch({ type: "line.moved", id: line.id, direction })
                  }
                  onRemove={(line) => dispatch({ type: "line.removed", id: line.id })}
                />
              )}
            </section>
            {kind === "offer" ? (
              <Suspense fallback={<Spinner label={t("panelState.loading")} />}>
                <OfferTermsEditor
                  readOnly={submitting}
                  value={draft.termsMarkdown ?? null}
                  label={t("offers.terms.label")}
                  onChange={(termsMarkdown) =>
                    setDraft((current) => ({ ...current, termsMarkdown }))
                  }
                />
              </Suspense>
            ) : null}
          </div>
          <DocumentSummary
            kind={kind}
            editing={editing}
            draft={draft}
            totals={totals}
            errors={errors}
            submitting={submitting}
            {...(submitError ? { submitError } : {})}
            onApplicationModeChange={(applicationMode) =>
              setDraft((current) => ({ ...current, applicationMode }))
            }
            onDateChange={(date) => setDraft((current) => ({ ...current, date }))}
            onCancel={() => guard.requestProtectedAction(onCancel)}
          />
        </fieldset>
      </form>
    </div>
  );
}
