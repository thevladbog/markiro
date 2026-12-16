import { useTranslation } from "react-i18next";
import { Skel } from "./blocks.js";
import type { DayFigures } from "./dashboard-model.js";

const NUMBER = new Intl.NumberFormat("ru-RU");

export function KpiStrip({
  today,
  asOf,
  loading,
}: {
  today: DayFigures;
  asOf: string;
  loading: boolean;
}) {
  const { t } = useTranslation();
  const basis =
    today.validationShifts === 0
      ? t("office.overview.kpi.boxed")
      : today.validationShifts === today.shifts
        ? t("office.overview.kpi.validated")
        : t("office.overview.kpi.mixed", {
            boxed: NUMBER.format(today.units - today.validationUnits),
            validated: NUMBER.format(today.validationUnits),
          });
  return (
    <div
      className="ov-kpi"
      role="group"
      aria-label={t("office.overview.kpi.label")}
      aria-busy={loading}
    >
      <header className="ov-panel__head">
        <h2 className="ov-panel__title">{t("office.overview.kpi.title")}</h2>
        {!loading && <span>{t("office.overview.kpi.atTime", { time: asOf })}</span>}
      </header>
      <dl>
        {(["units", "boxes", "pallets"] as const).map((metric) => (
          <div key={metric}>
            <dt>{t(`office.overview.kpi.${metric}`)}</dt>
            <dd>{loading ? <Skel className="ov-skel--line" /> : NUMBER.format(today[metric])}</dd>
          </div>
        ))}
      </dl>
      <p>{loading ? <Skel className="ov-skel--line" /> : basis}</p>
    </div>
  );
}
