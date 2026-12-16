import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Segmented } from "../list/Segmented.js";
import { Skel } from "./blocks.js";
import { chartScale, signedDifference, type DayFigures } from "./dashboard-model.js";
import { civilDayLabel } from "./overview-time.js";

const NUMBER = new Intl.NumberFormat("ru-RU");
type View = "graph" | "table";

export interface OutputChartProps {
  loading: boolean;
  /** Seven days, oldest first, the last one today. */
  days: readonly DayFigures[];
  /** The wall time of the figures: the organization's now, or the last answer's while the link is down. */
  asOf: string;
}

/**
 * «Выпуск по дням · 7 дней» (phase 1: per-day totals of the shifts, since the host gives no hourly
 * buckets yet). Today is a solid column, past days outlined columns, so the colour is never the
 * only mark; the same figures stand in a real table that is always in the page (hidden from the
 * eye in the chart view, read aloud by a screen reader), and the chart's `role="img"` says the
 * outline in words. Nothing animates.
 */
export function OutputChart({ loading, days, asOf }: OutputChartProps) {
  const { t } = useTranslation();
  const [view, setView] = useState<View>("graph");
  const tableId = useId();
  const title = t("office.overview.chart.title");
  const head = (
    <header className="ov-panel__head">
      <h2 className="ov-panel__title">{title}</h2>
      {!loading && (
        <Segmented
          label={t("office.overview.chart.view")}
          value={view}
          onChange={setView}
          options={[
            { id: "graph", label: t("office.overview.chart.graph") },
            { id: "table", label: t("office.overview.chart.table") },
          ]}
        />
      )}
    </header>
  );
  if (loading) {
    return (
      <section className="ov-chart" aria-busy="true" aria-label={title}>
        {head}
        <div className="ov-chart__skeleton" aria-hidden="true">
          {[40, 80, 55, 90, 62, 100, 70].map((height, index) => (
            <Skel key={index} className="ov-skel--bar" style={{ height: `${height}%` }} />
          ))}
        </div>
      </section>
    );
  }
  const today = days[days.length - 1];
  const yesterday = days[days.length - 2];
  const max = Math.max(0, ...days.map((day) => day.units));
  const scale = chartScale(max);
  const peak = days.reduce<DayFigures | null>(
    (best, day) => (day.units > (best?.units ?? 0) ? day : best),
    null,
  );
  const dayName = (date: string) => {
    const label = civilDayLabel(date);
    return `${label.weekday} ${label.day}`;
  };
  const summary =
    today === undefined || yesterday === undefined || peak === null
      ? t("office.overview.chart.summaryNone")
      : t("office.overview.chart.summary", {
          today: NUMBER.format(today.units),
          yesterday: NUMBER.format(yesterday.units),
          peak: NUMBER.format(peak.units),
          peakDay: dayName(peak.date),
        });
  const metrics = [
    { id: "units", label: t("office.overview.chart.units"), of: (d: DayFigures) => d.units },
    { id: "boxes", label: t("office.overview.chart.boxes"), of: (d: DayFigures) => d.boxes },
    { id: "pallets", label: t("office.overview.chart.pallets"), of: (d: DayFigures) => d.pallets },
  ] as const;

  return (
    <section className="ov-chart" aria-label={title}>
      {head}
      {view === "graph" && (
        <div role="img" aria-label={summary} aria-describedby={tableId} className="ov-chart__plot">
          {days.map((day) => {
            const current = day === today;
            const name = current ? t("office.overview.chart.today") : dayName(day.date);
            return (
              <div
                key={day.date}
                className="ov-chart__column"
                title={name + " · " + NUMBER.format(day.units)}
              >
                <span className="ov-chart__value">{NUMBER.format(day.units)}</span>
                {day.units > 0 && (
                  <span
                    className={current ? "ov-chart__bar ov-chart__bar--today" : "ov-chart__bar"}
                    style={{ height: `${(day.units / scale.top) * 55}%` }}
                  />
                )}
                <span
                  className={current ? "ov-chart__label ov-chart__label--today" : "ov-chart__label"}
                >
                  {name}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className={view === "graph" ? "ov-visually-hidden" : "ov-chart__tablewrap"}>
        <table className="ov-chart__table" id={tableId}>
          <caption className="ov-visually-hidden">
            {t("office.overview.chart.tableCaption")}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t("office.overview.chart.metric")}</th>
              {days.map((day, index) => (
                <th
                  key={day.date}
                  scope="col"
                  aria-current={index === days.length - 1 ? "date" : undefined}
                >
                  {day === today
                    ? t("office.overview.chart.asOf", { time: asOf })
                    : dayName(day.date)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics.map((metric) => (
              <tr key={metric.id}>
                <th scope="row">{metric.label}</th>
                {days.map((day, index) => (
                  <td
                    key={day.date}
                    className={index === days.length - 1 ? "ov-chart__cell--today" : undefined}
                  >
                    {NUMBER.format(metric.of(day))}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <th scope="row">{t("office.overview.chart.diff")}</th>
              {days.map((day, index) => {
                const before = days[index - 1];
                if (before === undefined || day === today) return <td key={day.date}>—</td>;
                const diff = signedDifference(day.units, before.units);
                return (
                  <td key={day.date} className={`ov-chart__diff ov-chart__diff--${diff.direction}`}>
                    {diff.text}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
        {view === "table" && (
          <p className="ov-chart__footnote">{t("office.overview.chart.footnote")}</p>
        )}
      </div>
    </section>
  );
}
