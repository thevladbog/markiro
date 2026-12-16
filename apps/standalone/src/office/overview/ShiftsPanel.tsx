import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { OfficeIcon } from "../OfficeIcon.js";
import { Skel } from "./blocks.js";
import type { ShiftDayRow } from "./dashboard-model.js";

const NUMBER = new Intl.NumberFormat("ru-RU");
function DayRow({ label, row, stale }: { label: string; row: ShiftDayRow; stale: boolean }) {
  const { t } = useTranslation();
  return (
    <li className="ov-days__row">
      <span>{label}</span>
      <span className="ov-days__counts">
        {row.active + row.planned + row.closed === 0 && (
          <span>{t("office.overview.shifts.none")}</span>
        )}
        {row.active > 0 && (
          <span>
            {t(stale ? "office.overview.shifts.stale" : "office.overview.shifts.active", {
              count: row.active,
            })}
          </span>
        )}
        {row.closed > 0 && <span>{t("office.overview.shifts.closed", { count: row.closed })}</span>}
        {row.planned > 0 && (
          <span>{t("office.overview.shifts.planned", { count: row.planned })}</span>
        )}
        {row.planSum !== null && (
          <span>{t("office.overview.shifts.plan", { planned: NUMBER.format(row.planSum) })}</span>
        )}
      </span>
    </li>
  );
}

export function ShiftsPanel({
  today,
  tomorrow,
  loading,
  stale,
}: {
  today: ShiftDayRow;
  tomorrow: ShiftDayRow;
  loading: boolean;
  stale: boolean;
}) {
  const { t } = useTranslation();
  const title = t("office.overview.shifts.title");
  return (
    <section className="ov-panel ov-days" aria-label={title} aria-busy={loading}>
      <header className="ov-panel__head">
        <h2 className="ov-panel__title">{title}</h2>
        <Link className="ov-panel__link" to="/shifts">
          {t("office.overview.shifts.schedule")}
          <OfficeIcon name="arrowRight" size={16} />
        </Link>
      </header>
      {loading ? (
        <Skel className="ov-skel--line" />
      ) : (
        <ul className="ov-days__list">
          <DayRow label={t("office.overview.shifts.today")} row={today} stale={stale} />
          <DayRow label={t("office.overview.shifts.tomorrow")} row={tomorrow} stale={stale} />
        </ul>
      )}
    </section>
  );
}
