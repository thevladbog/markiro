import type { CSSProperties, ReactNode } from "react";

import { cn } from "../cn.js";

export type MetricStripTone = "neutral" | "positive" | "warning" | "critical";

export interface MetricStripItem {
  id: string;
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: MetricStripTone;
}

export interface MetricStripProps {
  items: readonly MetricStripItem[];
  label: string;
  className?: string;
  style?: CSSProperties;
}

export function MetricStrip({ items, label, className, style }: MetricStripProps) {
  return (
    <div role="group" aria-label={label}>
      <dl className={cn("mk-metric-strip", className)} style={style}>
        {items.map((item) => (
          <div
            className={cn(
              "mk-metric-strip__item",
              `mk-metric-strip__item--${item.tone ?? "neutral"}`,
            )}
            key={item.id}
          >
            <dt className="mk-metric-strip__label">{item.label}</dt>
            <dd className="mk-metric-strip__value">
              {item.value}
              {item.hint ? <span className="mk-metric-strip__hint">{item.hint}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
