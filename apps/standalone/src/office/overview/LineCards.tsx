import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { Button, StatusChip } from "@markiro/ui";

import type { OfficeProduct } from "../../host/protocol.js";
import { formatWhen } from "../backups/backup-format.js";
import { BlockError, Skel } from "./blocks.js";
import type { LineCard } from "./dashboard-model.js";
import { civilDateOf, civilDayLabel, relateToToday, zoneClock } from "./overview-time.js";
import { Glyph } from "./OverviewIcon.js";
import { shiftProductTitle } from "../../lib/shift-product.js";
import type { BlockState } from "./use-overview-data.js";
import { OfficeIcon } from "../OfficeIcon.js";

const NUMBER = new Intl.NumberFormat("ru-RU");

interface LineCardsProps {
  state: BlockState;
  error: unknown;
  onRetry: () => void;
  cards: readonly LineCard[];
  products: readonly OfficeProduct[];
  zone: string | null;
  today: string;
  stale: boolean;
  hasClock: boolean;
}

function LineRow({
  card,
  products,
  zone,
  today,
  stale,
  hasClock,
}: Pick<LineCardsProps, "products" | "zone" | "today" | "stale" | "hasClock"> & {
  card: LineCard;
}) {
  const { t } = useTranslation();
  const { shift, nextPlanned, lastClosed, percent } = card;
  const planned = shift === null ? nextPlanned : null;
  const target = shift ?? planned ?? lastClosed;
  const product =
    card.productTitle ??
    (target && shiftProductTitle(products.find((item) => item.id === target.productId)));
  const idle = !stale && hasClock && card.status === "idle";
  const running = !stale && hasClock && card.status === "running";
  const phase = idle ? "attention" : running ? "active" : planned ? "planned" : "none";
  const activeLabel = stale ? "stale" : hasClock ? card.status : "open";
  const label = shift ? activeLabel : planned ? "planned" : "none";
  const closedWhen = (instant: string): string => {
    const relation = relateToToday(new Date(instant), zone, today);
    return relation.day === "other"
      ? formatWhen(instant, zone)
      : t(`office.overview.lines.${relation.day}At`, { time: relation.hm });
  };
  const eta = running && card.etaAt !== null ? new Date(card.etaAt) : null;
  const etaDate = eta && civilDateOf(eta, zone);
  const day = etaDate && etaDate !== today ? civilDayLabel(etaDate) : null;
  return (
    <tr className={idle ? "ov-line ov-line--idle" : "ov-line"}>
      <th scope="row">
        {target ? (
          <Link className="ov-line__link" to={`/shifts?shift=${encodeURIComponent(target.id)}`}>
            <strong>{card.line.name}</strong>
            <span>{target.number}</span>
          </Link>
        ) : (
          <strong>{card.line.name}</strong>
        )}
        {card.stations && (
          <span className="ov-line__stations">
            <Glyph name="users" size={16} />
            {t("office.overview.lines.stations", card.stations)}
          </span>
        )}
      </th>
      <td>{product || "—"}</td>
      <td>
        <StatusChip
          wrap
          phase={phase}
          label={t(`office.overview.lines.status.${label}`, {
            duration: t("office.overview.duration.minutes", { count: card.idleMinutes ?? 0 }),
          })}
        />
      </td>
      <td>
        {shift ? (
          percent === null ? (
            t("office.overview.lines.progressNoPlan", { done: NUMBER.format(card.done) })
          ) : (
            <>
              <div className="ov-line__figures">
                <span>
                  {t("office.overview.lines.progress", {
                    done: NUMBER.format(card.done),
                    planned: NUMBER.format(card.planned ?? 0),
                  })}
                </span>
                <strong>{t("office.overview.lines.percent", { percent })}</strong>
              </div>
              <span
                className={running ? "ov-bar ov-bar--running" : "ov-bar"}
                role="progressbar"
                aria-label={t("office.overview.lines.progressLabel", { number: shift.number })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <span className="ov-bar__fill" style={{ width: `${percent}%` }} />
              </span>
            </>
          )
        ) : planned ? (
          <>
            {t(
              planned.plannedDate === today
                ? "office.overview.shifts.today"
                : "office.overview.shifts.tomorrow",
            )}
            {planned.plannedQty !== null &&
              " · " +
                t("office.overview.shifts.plan", { planned: NUMBER.format(planned.plannedQty) })}
          </>
        ) : lastClosed?.closedAt ? (
          t("office.overview.lines.lastClosed", { when: closedWhen(lastClosed.closedAt) })
        ) : (
          "—"
        )}
      </td>
      <td className="ov-line__pace">
        {running && card.paceHourly !== null && card.paceHourly > 0
          ? t("office.overview.lines.pace", { pace: NUMBER.format(card.paceHourly) })
          : "—"}
      </td>
      <td className="ov-line__eta">
        {eta
          ? t("office.overview.lines.eta", {
              time: (day ? day.weekday + " " + day.day + " · " : "") + zoneClock(eta, zone).hm,
            })
          : "—"}
      </td>
      <td className="ov-line__arrow">{target && <OfficeIcon name="caretRight" size={16} />}</td>
    </tr>
  );
}

/** Keep all lines in name order. The link in the row heading stretches over the entire row. */
export function LineCards({ state, error, onRetry, cards, stale, ...context }: LineCardsProps) {
  const { t } = useTranslation();
  const [delayedOnly, setDelayedOnly] = useState(false);
  const title = t("office.overview.lines.title");
  const delayed = stale || !context.hasClock ? [] : cards.filter((card) => card.status === "idle");
  const canFilter = cards.length > 4 && delayed.length > 0;
  const filtered = canFilter && delayedOnly;
  const open = cards.filter((card) => card.shift).length;
  return (
    <section className="ov-panel ov-lines" aria-label={title} aria-busy={state === "loading"}>
      <header className="ov-panel__head">
        <h2 className="ov-panel__title">{title}</h2>
        {state === "ready" && !stale && (
          <span className="ov-lines__count">
            {t("office.overview.lines.open", { count: open })}
          </span>
        )}
        {canFilter && (
          <Button
            variant={filtered ? "primary" : "secondary"}
            aria-pressed={filtered}
            onClick={() => setDelayedOnly(!filtered)}
          >
            {t("office.overview.lines.filter", { count: delayed.length })}
          </Button>
        )}
        <Link className="ov-panel__link" to="/shifts">
          {t("office.overview.shifts.all")}
          <OfficeIcon name="arrowRight" size={16} />
        </Link>
      </header>
      {state === "error" ? (
        <BlockError title={t("office.overview.lines.errorTitle")} error={error} onRetry={onRetry} />
      ) : state === "loading" ? (
        [0, 1, 2].map((n) => <Skel className="ov-skel--row" key={n} />)
      ) : cards.length === 0 ? (
        <p className="ov-empty">{t("office.overview.lines.emptyTitle")}</p>
      ) : (
        <table className="ov-lines__table" aria-label={title}>
          <thead>
            <tr>
              <th scope="col">{t("office.overview.lines.name")}</th>
              <th scope="col">{t("office.overview.lines.product")}</th>
              <th scope="col">{t("office.overview.lines.state")}</th>
              <th scope="col">{t("office.overview.lines.output")}</th>
              <th scope="col" className="ov-line__pace">
                {t("office.overview.lines.speed")}
              </th>
              <th scope="col" className="ov-line__eta">
                {t("office.overview.lines.forecast")}
              </th>
              <th scope="col" className="ov-line__arrow" aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {(filtered ? delayed : cards).map((card) => (
              <LineRow key={card.line.id} card={card} stale={stale} {...context} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
