import "./overview.css";
import "./monitoring.css";

import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, Button, SectionHeader, StatusChip, UiSymbol } from "@markiro/ui";

import { ApiRequestError } from "../../api/client.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import { RegistryTable } from "../commerce/Registry.js";
import { HEALTH_COMPONENTS, healthStatusPhase } from "./HealthSummary.js";
import { getPlatformMonitoring, type PlatformHealth } from "./api.js";

const priority = { unavailable: 0, degraded: 1, healthy: 2 };

function MonitoringResults({ health }: { health: PlatformHealth }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith("en") ? "en-GB" : "ru-RU";
  const stamp = new Intl.DateTimeFormat(locale, {
    timeZone: "Europe/Moscow",
    dateStyle: "short",
    timeStyle: "medium",
  });
  const rows = HEALTH_COMPONENTS.map((id) => ({ id, ...health.checks[id] })).sort(
    (a, b) => priority[a.status] - priority[b.status],
  );
  const dadata = health.integrations.dadata.status;
  return (
    <>
      <section
        className="registry-body monitoring-checks"
        aria-labelledby="monitoring-health-title"
      >
        <header className="overview-panel__header">
          <h2 id="monitoring-health-title">{t("overview.health.title")}</h2>
          <span role="status">
            <StatusChip
              phase={healthStatusPhase(health.status)}
              label={t(`overview.health.status.${health.status}`)}
            />
          </span>
        </header>
        <RegistryTable
          name={t("monitoring.checks")}
          rows={rows}
          columns={[
            {
              key: "company",
              width: "24%",
              title: t("monitoring.service"),
              render: ({ id }) => <strong>{t(`overview.health.components.${id}`)}</strong>,
            },
            {
              key: "purpose",
              title: t("monitoring.purpose"),
              render: ({ id }) => t(`monitoring.services.${id}`),
            },
            {
              key: "checked",
              width: "21%",
              title: t("monitoring.checked"),
              render: ({ checkedAt }) => (
                <time dateTime={checkedAt}>{stamp.format(new Date(checkedAt))}</time>
              ),
            },
            {
              key: "status",
              width: 188,
              title: t("monitoring.result"),
              render: ({ status, category }) => (
                <StatusChip
                  phase={healthStatusPhase(status === "healthy" ? "ok" : status)}
                  label={
                    category
                      ? t(`overview.health.categories.${category}`)
                      : t(`overview.health.componentStatus.${status}`)
                  }
                />
              ),
            },
          ]}
        />
      </section>
      <section className="overview-panel" aria-labelledby="monitoring-integrations">
        <header className="overview-panel__header">
          <h2 id="monitoring-integrations">{t("monitoring.integrations")}</h2>
        </header>
        <div className="monitoring-integration">
          <div>
            <strong>DaData</strong>
            <p>{t("monitoring.dadata")}</p>
          </div>
          <StatusChip
            phase={dadata === "ready" ? "active" : "none"}
            label={
              dadata === "ready"
                ? t("monitoring.configured")
                : t("overview.health.dadata.unconfigured")
            }
          />
        </div>
      </section>
    </>
  );
}

export function MonitoringPage() {
  const { t, i18n } = useTranslation();
  const canRead = usePlatformPrincipal().capabilities.includes("diagnostics.read");
  const { data, error, isFetching, isPending, refetch } = useQuery({
    queryKey: ["platform", "operations", "monitoring"],
    queryFn: getPlatformMonitoring,
    enabled: canRead,
  });
  const stale =
    data &&
    error instanceof ApiRequestError &&
    (error.kind === "network" || (error.status !== null && error.status >= 500));
  return (
    <section className="overview-page monitoring-page">
      <SectionHeader
        title={t("monitoring.title")}
        actions={
          canRead &&
          data &&
          (!error || stale) && (
            <div className="overview-update">
              <time dateTime={data.checkedAt}>
                {t("overview.health.checkedAt", {
                  value: new Date(data.checkedAt).toLocaleTimeString(i18n.language, {
                    timeZone: "Europe/Moscow",
                    hour12: false,
                  }),
                })}
              </time>
              <Button
                variant="ghost"
                aria-label={t("monitoring.refresh")}
                title={t("monitoring.refresh")}
                onClick={() => void refetch()}
                disabled={isFetching}
                aria-busy={isFetching}
              >
                <UiSymbol name="sync" />
              </Button>
            </div>
          )
        }
      />
      {!canRead ? (
        <Alert tone="error">{t("panelState.errors.authorization.title")}</Alert>
      ) : (
        <PanelState
          loading={isPending}
          empty={false}
          error={stale ? null : error}
          onRetry={() => void refetch()}
          loadingText={t("overview.health.loading")}
        >
          {stale && <Alert tone="warn">{t("monitoring.stale")}</Alert>}
          {data && <MonitoringResults health={data} />}
        </PanelState>
      )}
    </section>
  );
}
