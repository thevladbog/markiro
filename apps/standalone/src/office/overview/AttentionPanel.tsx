import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import type { TFunction } from "i18next";

import { Button, Modal } from "@markiro/ui";

import { OfficeIcon } from "../OfficeIcon.js";
import { BlockError, Skel } from "./blocks.js";
import type { AttentionItem } from "./dashboard-model.js";
import { Glyph } from "./OverviewIcon.js";

const SHOWN = 4;

/** The values of an item's text, with a span (`unit`, `count`) written out as `duration`. */
function textValues(
  values: Record<string, string | number>,
  t: TFunction,
): Record<string, string | number> {
  const { unit, count, ...rest } = values;
  if (typeof unit !== "string" || typeof count !== "number") return values;
  return { ...rest, duration: t(`office.overview.duration.${unit}`, { count }) };
}

function AttentionRow({ item, onGo }: { item: AttentionItem; onGo: (to: string) => void }) {
  const { t } = useTranslation();
  const title = t(item.titleKey, textValues(item.titleValues, t));
  const detail =
    item.detailKey === null ? null : t(item.detailKey, textValues(item.detailValues, t));
  return (
    <li className={`ov-attn__row ov-attn__row--${item.severity}`} data-attention={item.kind}>
      <span className="ov-attn__icon">
        {item.severity === "err" ? (
          <OfficeIcon name="warning" size={22} />
        ) : (
          <Glyph name="alertCircle" size={22} />
        )}
      </span>
      <div className="ov-attn__text">
        <strong>
          <span className="ov-visually-hidden">
            {t(`office.overview.attention.severity.${item.severity}`)}:{" "}
          </span>
          {title}
        </strong>
        {detail !== null && <span>{detail}</span>}
      </div>
      {item.to !== null && item.actionKey !== null && (
        <Button
          variant="secondary"
          onClick={() => onGo(item.to ?? "/")}
          aria-label={`${t(item.actionKey)}: ${title}`}
        >
          {t(item.actionKey)}
        </Button>
      )}
    </li>
  );
}

interface AttentionPanelProps {
  items: readonly AttentionItem[];
  loading: boolean;
  failure: { title: string; error: unknown } | null;
  onRetry: () => void;
}

/** One source can still be loading or unavailable while another needs action. */
export function AttentionPanel({ items, loading, failure, onRetry }: AttentionPanelProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  if (!all && !items.length && !failure && !loading) return null;
  const go = (to: string) => {
    setAll(false);
    void navigate(to);
  };
  return (
    <section
      className="ov-panel ov-attn"
      aria-label={t("office.overview.attention.title")}
      aria-busy={loading}
    >
      {loading && !items.length && <Skel className="ov-skel--line" />}
      {items.length > 0 && (
        <ul className="ov-attn__list">
          {items.slice(0, SHOWN).map((item) => (
            <AttentionRow key={item.id} item={item} onGo={go} />
          ))}
        </ul>
      )}
      {failure && <BlockError {...failure} onRetry={onRetry} />}
      {items.length > SHOWN && (
        <Button variant="ghost" className="ov-panel__link" onClick={() => setAll(true)}>
          {t("office.overview.attention.all", { count: items.length })}
          <OfficeIcon name="arrowRight" size={16} />
        </Button>
      )}
      <Modal
        open={all}
        title={t("office.overview.attention.allTitle")}
        onClose={() => setAll(false)}
        closeLabel={t("office.overview.attention.close")}
        width={560}
      >
        {items.length > 0 ? (
          <ul className="ov-attn__list ov-attn__list--modal">
            {items.map((item) => (
              <AttentionRow key={item.id} item={item} onGo={go} />
            ))}
          </ul>
        ) : failure ? (
          <BlockError {...failure} onRetry={onRetry} />
        ) : loading ? (
          <Skel className="ov-skel--line" />
        ) : (
          <p role="status">{t("office.overview.attention.empty")}</p>
        )}
      </Modal>
    </section>
  );
}
