import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useParams, useSearchParams } from "react-router";

import { Alert, Button, ConfirmDialog, DataTabs, SectionHeader, StatusChip } from "@markiro/ui";

import { Facts, RecordHeader } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { registryReturnTo } from "../commerce/registryReturnTo.js";
import { IS_PLATFORM_ONLY } from "../../server-profile.js";
import { ServerProfileNotice } from "../../components/ServerProfileNotice.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import {
  getTenant,
  renewOwnerActivation,
  tenantIdSchema,
  type GrantCabinetAccessResult,
} from "./api.js";
import { tenantErrorMessageKey } from "./errorMessages.js";
import { TenantDiagnosticsPanel } from "./TenantDiagnosticsPanel.js";
import { GrantCabinetAccessPanel } from "./GrantCabinetAccessPanel.js";
import { SubscriptionPanel } from "./SubscriptionPanel.js";
import { TenantEquipmentPanel } from "./TenantEquipmentPanel.js";
import { TenantLegalPanel } from "./TenantLegalPanel.js";
import { SUBSCRIPTION_STATUS_TO_PHASE } from "./TenantsPage.js";
import { useUnsavedChanges } from "./useUnsavedChanges.js";

export function TenantPage() {
  const { tenantId = "" } = useParams();
  return <TenantRecord key={tenantId} tenantId={tenantId} />;
}
function TenantRecord({ tenantId }: { tenantId: string }) {
  const { t, i18n } = useTranslation();
  const { date } = useCommerceFormat();
  const principal = usePlatformPrincipal();
  const queryClient = useQueryClient();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const validTenantId = tenantIdSchema.safeParse(tenantId);
  const tenant = useQuery({
    queryKey: ["platform", "tenants", tenantId],
    queryFn: () => getTenant(tenantId),
    enabled: validTenantId.success,
  });
  const [renewOpen, setRenewOpen] = useState(false);
  const [grantedNotice, setGrantedNotice] = useState<GrantCabinetAccessResult | null>(null);
  const [renewMessage, setRenewMessage] = useState<{
    tone: "ok" | "error";
    key: string;
  } | null>(null);
  const renew = useMutation({
    mutationFn: () => renewOwnerActivation(tenantId),
    onSuccess: async () => {
      setRenewOpen(false);
      setRenewMessage({ tone: "ok", key: "tenants.detail.activation.renewed" });
      await queryClient.invalidateQueries({ queryKey: ["platform", "tenants", tenantId] });
    },
    onError: (error) => {
      setRenewMessage({
        tone: "error",
        key: tenantErrorMessageKey("renew", error),
      });
    },
  });
  useUnsavedChanges(false, renew.isPending);

  useEffect(() => {
    if (location.hash !== "#tenant-subscription" || !tenant.data) return;
    document.getElementById("tenant-subscription")?.scrollIntoView({ block: "start" });
  }, [location.hash, tenant.data]);

  if (!validTenantId.success) {
    return (
      <section className="tenant-detail-page">
        <SectionHeader title={t("tenants.detail.invalidTitle")} />
        <Alert tone="error">{t("tenants.detail.invalidId")}</Alert>
      </section>
    );
  }

  if (tenant.isPending) {
    return (
      <section className="tenant-detail-page">
        <SectionHeader title={t("tenants.detail.loadingTitle")} />
        <PanelState loading empty={false} error={null} loadingText={t("tenants.detail.loading")}>
          {null}
        </PanelState>
      </section>
    );
  }

  if (tenant.error || !tenant.data) {
    return (
      <section className="tenant-detail-page">
        <SectionHeader title={t("tenants.detail.loadErrorTitle")} />
        <PanelState
          loading={false}
          empty={false}
          error={tenant.error ?? new Error("tenant_detail_unavailable")}
          onRetry={() => void tenant.refetch()}
        >
          {null}
        </PanelState>
      </section>
    );
  }

  const detail = tenant.data;
  const cabinetEnabled = detail.tenant.cabinetAccess === "enabled";
  const canGrant =
    !IS_PLATFORM_ONLY &&
    principal.role !== "accountant" &&
    principal.capabilities.includes("tenants.write");
  const canRenew =
    !IS_PLATFORM_ONLY &&
    principal.role !== "accountant" &&
    principal.capabilities.includes("tenants.write") &&
    detail.ownerActivation !== null &&
    !detail.ownerActivation.emailVerified;
  const renewSending = detail.ownerActivation?.status === "sending";
  const canDirectAssign = principal.role === "platform_admin";
  const financialVisible = principal.role !== "support";
  const requestedTab = searchParams.get("tab");
  const activeTab =
    requestedTab === "equipment"
      ? "equipment"
      : requestedTab === "legal" && financialVisible
        ? "legal"
        : requestedTab === "diagnostics"
          ? "diagnostics"
          : "overview";
  const returnTo = registryReturnTo("/tenants", location.state);
  const scope = new URLSearchParams({ tenantId: detail.tenant.id }).toString();
  const billingRead = principal.capabilities.includes("billing.read");
  const createdNotice =
    (location.state as { tenantCreated?: unknown } | null)?.tenantCreated === true;

  return (
    <section className="commerce-record tenant-record">
      <RecordHeader
        title={detail.tenant.name}
        subtitle={detail.tenant.slug}
        back={{ to: returnTo, label: t("tenants.detail.back") }}
        status={
          <StatusChip
            phase={SUBSCRIPTION_STATUS_TO_PHASE[detail.subscriptionStatus]}
            label={t(`tenants.status.${detail.subscriptionStatus}`)}
          />
        }
      />
      {createdNotice ? (
        <Alert tone="ok">
          {t(cabinetEnabled ? "tenants.detail.createdPending" : "tenants.detail.offline.created")}
        </Alert>
      ) : null}
      {grantedNotice ? (
        <Alert tone="ok">
          {grantedNotice.demoCreated
            ? t("tenants.detail.offline.granted")
            : t("tenants.detail.offline.grantedNoDemo", grantedNotice.offlineAssignments)}
        </Alert>
      ) : null}
      {!IS_PLATFORM_ONLY && detail.subscriptionStatus === "pending_activation" ? (
        <Alert tone="warn">{t("tenants.detail.pendingActivation")}</Alert>
      ) : null}

      <DataTabs
        className="tenant-detail-tabs"
        label={t("tenants.detail.tabs.label")}
        activeId={activeTab}
        items={[
          {
            id: "overview",
            label: t("tenants.detail.tabs.overview"),
            panelId: "tenant-overview-panel",
          },
          {
            id: "equipment",
            label: t("tenants.detail.tabs.equipment"),
            panelId: "tenant-equipment-panel",
          },
          ...(financialVisible
            ? [
                {
                  id: "legal",
                  label: t("tenants.detail.tabs.legal"),
                  panelId: "tenant-legal-panel",
                },
              ]
            : []),
          {
            id: "diagnostics",
            label: t("tenants.detail.tabs.diagnostics"),
            panelId: "tenant-diagnostics-panel",
          },
        ]}
        onChange={(id) =>
          setSearchParams(id === "overview" ? {} : { tab: id }, { state: { returnTo } })
        }
      />

      {activeTab === "overview" ? (
        <div
          id="tenant-overview-panel"
          role="tabpanel"
          aria-label={t("tenants.detail.tabs.overview")}
          className="tenant-tab-panel"
        >
          <div className={billingRead ? "record-layout" : undefined}>
            {billingRead && (
              <aside className="record-side" aria-label={t("tenants.detail.actions")}>
                <section className="record-task">
                  <span className="commerce-kicker">{t("tenants.detail.actions")}</span>
                  <h2>{t("operationsUI.tenantDocuments")}</h2>
                  {principal.capabilities.includes("billing.write") && (
                    <>
                      <Link className="commerce-primary" to={"/offers/new?" + scope}>
                        {t("tenants.detail.createOffer")}
                      </Link>
                      <Link className="operation-secondary" to={"/invoices/new?" + scope}>
                        {t("tenants.detail.createInvoice")}
                      </Link>
                    </>
                  )}
                  <Link className="commerce-link" to={"/billing-requests?" + scope}>
                    {t("operationsUI.tenantRequests")}
                  </Link>
                </section>
              </aside>
            )}
            <div className="record-main">
              <section className="tenant-identity">
                <h2>{t("tenants.detail.overviewTitle")}</h2>
                <Facts
                  rows={[
                    [t("tenants.detail.createdAt"), date(detail.tenant.createdAt)],
                    [
                      t("tenants.columns.plan"),
                      detail.currentSubscription
                        ? i18n.language.startsWith("en")
                          ? detail.currentSubscription.planVersion.nameEn
                          : detail.currentSubscription.planVersion.nameRu
                        : t("tenants.noPlan"),
                    ],
                    [t("tenants.columns.endsAt"), date(detail.currentSubscription?.endsAt ?? null)],
                  ]}
                />
              </section>
              {IS_PLATFORM_ONLY ? (
                <ServerProfileNotice kind="cabinet" />
              ) : cabinetEnabled ? (
                <section className="owner-activation" aria-labelledby="owner-activation-title">
                  <h3 id="owner-activation-title">{t("tenants.detail.activation.title")}</h3>
                  {detail.ownerActivation ? (
                    <>
                      <strong>{detail.ownerActivation.ownerEmail}</strong>
                      <span>
                        {detail.ownerActivation.emailVerified
                          ? t("tenants.detail.activation.activated")
                          : t(`tenants.detail.activation.status.${detail.ownerActivation.status}`, {
                              defaultValue: detail.ownerActivation.status,
                            })}
                      </span>
                      {canRenew ? (
                        <Button
                          variant="secondary"
                          disabled={renewSending}
                          onClick={() => setRenewOpen(true)}
                        >
                          {t("tenants.detail.activation.renew")}
                        </Button>
                      ) : null}
                      {canRenew && renewSending ? (
                        <span>{t("tenants.detail.activation.sendingBlocked")}</span>
                      ) : null}
                    </>
                  ) : (
                    <span>{t("tenants.detail.activation.missing")}</span>
                  )}
                  <div className="tenant-operation-status" role="status" aria-live="polite">
                    {renewMessage ? (
                      <span data-tone={renewMessage.tone}>{t(renewMessage.key)}</span>
                    ) : null}
                  </div>
                </section>
              ) : (
                <GrantCabinetAccessPanel
                  tenantId={detail.tenant.id}
                  canGrant={canGrant}
                  offlineAssignments={{
                    plans:
                      (detail.currentSubscription ? 1 : 0) + (detail.scheduledSubscription ? 1 : 0),
                    addons: detail.activeAddons.length + detail.scheduledAddons.length,
                  }}
                  onGranted={setGrantedNotice}
                />
              )}
            </div>
          </div>
          {cabinetEnabled ? null : (
            <Alert tone="info">{t("tenants.detail.offline.documentsNotice")}</Alert>
          )}
          <SubscriptionPanel
            detail={detail}
            canDirectAssign={canDirectAssign}
            capabilities={principal.capabilities}
            financialVisible={financialVisible}
            offlineTenant={!cabinetEnabled}
          />
        </div>
      ) : activeTab === "equipment" ? (
        <div
          id="tenant-equipment-panel"
          role="tabpanel"
          aria-label={t("tenants.detail.tabs.equipment")}
          className="tenant-tab-panel"
        >
          <TenantEquipmentPanel
            tenantId={detail.tenant.id}
            canWrite={
              principal.capabilities.includes("tenants.write") &&
              principal.capabilities.includes("billing.write")
            }
            canManageStandalone={principal.capabilities.includes("standaloneLicenses.manage")}
          />
        </div>
      ) : activeTab === "diagnostics" ? (
        <div
          id="tenant-diagnostics-panel"
          role="tabpanel"
          aria-label={t("tenants.detail.tabs.diagnostics")}
          className="tenant-tab-panel"
        >
          <TenantDiagnosticsPanel
            tenantId={detail.tenant.id}
            canWrite={principal.capabilities.includes("standaloneLicenses.manage")}
          />
        </div>
      ) : (
        <div
          id="tenant-legal-panel"
          role="tabpanel"
          aria-label={t("tenants.detail.tabs.legal")}
          className="tenant-tab-panel"
        >
          <TenantLegalPanel
            tenantId={detail.tenant.id}
            canWrite={principal.capabilities.includes("billing.write")}
          />
        </div>
      )}

      <ConfirmDialog
        open={renewOpen}
        title={t("tenants.detail.activation.confirmTitle")}
        description={
          <div className="renew-confirmation">
            <span>{t("tenants.detail.activation.confirmBody")}</span>
            <strong>{detail.ownerActivation?.ownerEmail}</strong>
          </div>
        }
        confirmLabel={t("tenants.detail.activation.confirm")}
        cancelLabel={t("tenants.cancel")}
        busy={renew.isPending}
        error={renewMessage?.tone === "error" ? t(renewMessage.key) : undefined}
        onCancel={() => setRenewOpen(false)}
        onConfirm={() => renew.mutate()}
      />
    </section>
  );
}
