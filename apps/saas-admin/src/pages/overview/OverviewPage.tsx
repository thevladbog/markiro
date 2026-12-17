import "./overview.css";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Alert, Button, MetricStrip, SectionHeader, StatusChip, UiSymbol } from "@markiro/ui";
import { ApiRequestError } from "../../api/client.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import { auditOutcomePhase } from "../audit/AuditPage.js";
import { DecisionQueue } from "./DecisionQueue.js";
import { HealthSummary } from "./HealthSummary.js";
import { getOperationsOverview, getPlatformMonitoring, type OperationsOverview } from "./api.js";

function OverviewMetrics({ data }: { data: OperationsOverview }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.language, { minimumIntegerDigits: 2 });
  return (
    <MetricStrip
      className="overview-metrics"
      label={t("overview.metrics.label")}
      items={[
        {
          id: "active",
          label: t("overview.metrics.active"),
          value: (
            <span className="overview-metrics__number">{format.format(data.activeTenants)}</span>
          ),
          hint: t("overview.metrics.activeHint"),
        },
        {
          id: "restriction",
          label: t("overview.metrics.restriction"),
          value: (
            <span className="overview-metrics__number">
              {format.format(data.tenantsApproachingRestriction)}
            </span>
          ),
          hint: t("overview.metrics.restrictionHint", {
            days: data.definitions.tenantsApproachingRestriction.windowDays,
          }),
          tone: data.tenantsApproachingRestriction > 0 ? "warning" : "neutral",
        },
        ...(data.overdueInvoices === null
          ? []
          : [
              {
                id: "overdue",
                label: t("overview.metrics.overdue"),
                value: (
                  <span className="overview-metrics__number">
                    {format.format(data.overdueInvoices)}
                  </span>
                ),
                hint: t("overview.metrics.overdueHint"),
                tone: data.overdueInvoices > 0 ? ("critical" as const) : ("neutral" as const),
              },
            ]),
      ]}
    />
  );
}

export function OverviewPage() {
  const { t, i18n } = useTranslation();
  const principal = usePlatformPrincipal();
  const locale = i18n.resolvedLanguage?.startsWith("en") ? "en-GB" : "ru-RU";
  const canReadDiagnostics = principal.capabilities.includes("diagnostics.read");
  const overview = useQuery({
    queryKey: ["platform", "operations", "overview", principal.userId, principal.role],
    queryFn: getOperationsOverview,
  });
  const monitoring = useQuery({
    queryKey: ["platform", "operations", "monitoring"],
    queryFn: getPlatformMonitoring,
    enabled: canReadDiagnostics,
  });
  const { data, error } = overview;
  // Only transient failures may keep an earlier, explicitly time-stamped snapshot on screen.
  const stale = Boolean(
    data &&
    error instanceof ApiRequestError &&
    (error.kind === "network" || (error.status !== null && error.status >= 500)),
  );
  const updating = overview.isFetching || monitoring.isFetching;
  const refresh = () => {
    void overview.refetch();
    if (canReadDiagnostics) void monitoring.refetch();
  };
  return (
    <section className="overview-page">
      <SectionHeader
        title={t("overview.title")}
        actions={
          <div className="overview-update">
            {data && (!error || stale) && (
              <time dateTime={data.generatedAt}>
                {t("overview.updated", {
                  value: new Intl.DateTimeFormat(locale, {
                    timeZone: "Europe/Moscow",
                    day: "2-digit",
                    month: "2-digit",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  }).format(new Date(data.generatedAt)),
                })}
              </time>
            )}
            <Button
              variant="ghost"
              aria-label={t("overview.refresh")}
              title={t("overview.refresh")}
              onClick={refresh}
              disabled={updating}
              aria-busy={updating}
            >
              <UiSymbol name="sync" />
            </Button>
          </div>
        }
      />
      <PanelState
        loading={overview.isPending}
        empty={false}
        error={stale ? null : error}
        onRetry={() => void overview.refetch()}
        loadingText={t("overview.loading")}
      >
        {data && (
          <>
            {stale && <Alert tone="warn">{t("overview.stale")}</Alert>}
            <OverviewMetrics data={data} />
            <section
              className="overview-panel overview-panel--decisions"
              aria-labelledby="decision-title"
            >
              <header className="overview-panel__header">
                <h2 id="decision-title">{t("overview.decisions.title")}</h2>
              </header>
              <DecisionQueue items={data.decisionQueue} locale={locale} />
            </section>
          </>
        )}
      </PanelState>
      {canReadDiagnostics && (
        <section className="overview-panel overview-panel--health" aria-labelledby="health-title">
          <header className="overview-panel__header">
            <h2 id="health-title">{t("overview.health.title")}</h2>
            <Link to="/monitoring">{t("overview.health.details")}</Link>
          </header>
          <PanelState
            loading={monitoring.isPending}
            empty={false}
            error={monitoring.error}
            onRetry={() => void monitoring.refetch()}
            loadingText={t("overview.health.loading")}
          >
            {monitoring.data && <HealthSummary health={monitoring.data} />}
          </PanelState>
        </section>
      )}
      {data && (!error || stale) && (
        <section className="overview-panel" aria-labelledby="activity-title">
          <header className="overview-panel__header">
            <h2 id="activity-title">{t("overview.activity.title")}</h2>
            {principal.capabilities.includes("audit.read") && (
              <Link to="/audit">{t("overview.activity.all")}</Link>
            )}
          </header>
          {data.recentActivity.length === 0 ? (
            <p className="overview-empty">{t("overview.activity.empty")}</p>
          ) : (
            <ol className="activity-list">
              {data.recentActivity.map((event) => (
                <li key={event.id}>
                  <span className="activity-list__action">{event.action}</span>
                  <StatusChip
                    phase={auditOutcomePhase(event.outcome)}
                    label={t(`audit.outcomes.${event.outcome}`)}
                  />
                  <time dateTime={event.createdAt}>
                    {new Date(event.createdAt).toLocaleString(locale, {
                      timeZone: "Europe/Moscow",
                    })}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </section>
  );
}
