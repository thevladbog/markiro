import { useTranslation } from "react-i18next";

import { StatusChip, type TagPhase } from "@markiro/ui";
import type { PlatformHealth } from "@markiro/platform-contracts";

export const HEALTH_COMPONENTS = ["database", "jobs", "smtp", "storage"] as const;

/**
 * Фактический union — `platformHealthSchema["status"]`
 * (`packages/platform-contracts/src/operations.ts`): `ok` | `degraded` |
 * `unavailable`. `ok` — платформа сейчас исправна (`active`, по образцу
 * «канал работает»), `unavailable` — система недоступна, системный сбой
 * (`failed`), а не вывод из оборота человеком.
 */
export function healthStatusPhase(status: PlatformHealth["status"]): TagPhase {
  switch (status) {
    case "ok":
      return "active";
    case "degraded":
      return "attention";
    case "unavailable":
      return "failed";
  }
}

export function HealthSummary({ health }: { health: PlatformHealth }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="health-summary">
      <div className="health-summary__headline">
        <StatusChip
          phase={healthStatusPhase(health.status)}
          label={t(`overview.health.status.${health.status}`)}
        />
        <time dateTime={health.checkedAt}>
          {t("overview.health.checkedAt", {
            value: new Date(health.checkedAt).toLocaleTimeString(i18n.language, {
              timeZone: "Europe/Moscow",
              hour12: false,
            }),
          })}
        </time>
      </div>
      <dl className="health-summary__components">
        {HEALTH_COMPONENTS.map((component) => {
          const check = health.checks[component];
          return (
            <div key={component} data-status={check.status}>
              <dt>{t(`overview.health.components.${component}`)}</dt>
              <dd>
                {check.category
                  ? t(`overview.health.categories.${check.category}`)
                  : t(`overview.health.componentStatus.${check.status}`)}
              </dd>
            </div>
          );
        })}
        <div>
          <dt>DaData</dt>
          <dd>{t(`overview.health.dadata.${health.integrations.dadata.status}`)}</dd>
        </div>
      </dl>
    </div>
  );
}
