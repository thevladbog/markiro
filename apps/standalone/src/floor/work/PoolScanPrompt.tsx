import { Button, UiSymbol } from "@markiro/ui";
import { useTranslation } from "react-i18next";

import type { PoolStockTotals } from "./pool.js";
import type { SsccPool } from "../../host/protocol.js";
import "./pool-scan.css";

interface Props {
  step: "B" | "P";
  policy: SsccPool;
  shiftNumber: string;
  completed: { B: boolean; P: boolean; M: boolean };
  stock: PoolStockTotals | null;
  online: boolean;
  onShowShift: () => void;
}

// A schematic label, deliberately without a scannable identifier.
function LabelTarget({ pallet }: { pallet: boolean }) {
  return (
    <svg
      className="pool-scan__target work-carton"
      viewBox="0 0 200 168"
      aria-hidden="true"
      stroke="var(--carton-edge)"
      strokeWidth="2"
      strokeLinejoin="round"
    >
      <g transform={pallet ? "translate(0,-8)" : "translate(0,4)"}>
        {pallet && (
          <g fill="var(--carton-board)">
            <path d="M12 133h134l42-24v18l-42 26H12Z" />
            <path d="M12 133v-6l42-23h134v7l-42 28H12Z" fill="var(--carton-flap)" />
            <path d="M30 140h38v9H30ZM90 140h38v9H90Z" fill="var(--carton-edge)" />
          </g>
        )}
        <path d="M22 48l39-22h117l-39 22Z" fill="var(--carton-flap)" />
        <path d="M139 48l39-22v81l-39 24Z" fill="var(--carton-board)" />
        <path d="M22 48h117v83H22Z" fill="var(--carton-flap)" />
        {pallet ? (
          <path d="M22 89h117l39-23M81 131V48l39-22M42 37h117l-1 81" fill="none" />
        ) : (
          <path
            d="M69 66V48l39-22h22L92 48v18l-6-4-6 4-6-4Z"
            fill="var(--floor-paper)"
            opacity=".55"
            stroke="none"
          />
        )}
        <rect x="49" y="71" width="64" height="41" rx="3" fill="var(--floor-paper)" stroke="none" />
        <path
          d="M55 77v20m5-20v20m9-20v20m6-20v20m10-20v20m8-20v20m9-20v20m5-20v20"
          stroke="var(--floor-paper-ink)"
        />
        <path d="M64 77v20m16-20v20m18-20v20" strokeWidth="4" stroke="var(--floor-paper-ink)" />
        <text
          x="81"
          y="108"
          textAnchor="middle"
          fill="var(--floor-paper-ink)"
          stroke="none"
          fontFamily="var(--font-mono)"
          fontWeight="bold"
          fontSize="10"
        >
          (00)·····
        </text>
        <path d="M31 87h99" stroke="var(--floor-paper-err)" strokeWidth="4" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export function PoolScanPrompt({
  step,
  policy,
  shiftNumber,
  completed,
  stock,
  online,
  onShowShift,
}: Props) {
  const { t } = useTranslation();
  const pallet = step === "P";
  return (
    <div className="work-screen__stage work-screen__label-stage" data-centred="true">
      <div className="label-panel-root">
        <section
          className="work-screen__label label-panel label-panel--verify pool-scan"
          aria-labelledby="pool-scan-title"
        >
          <ol className="pool-scan__steps" aria-label={t("pool.order")}>
            {[...policy.order].map((key, index) => {
              const kind = key === "P" || key === "B" ? key : "M";
              const current = step === kind;
              const done = !current && completed[kind];
              return (
                <li key={kind} aria-current={current ? "step" : undefined} data-done={done}>
                  <span className="pool-scan__index" aria-hidden="true">
                    {done ? <UiSymbol name="check" size={24} /> : index + 1}
                  </span>
                  <span>
                    {t(kind === "P" ? "pool.pallet" : kind === "B" ? "pool.box" : "pool.products")}
                    {current && <small>{t("pool.now")}</small>}
                    {done && (
                      <small>
                        {t(
                          kind === "P" ? "pool.doneP" : kind === "B" ? "pool.doneB" : "pool.doneM",
                        )}
                      </small>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
          <div className="label-panel__body">
            <div className="pool-scan__action">
              <LabelTarget pallet={pallet} />
              <div>
                <h2 id="pool-scan-title">{t(pallet ? "pool.scanPallet" : "pool.scanBox")}</h2>
                <p>{t("pool.scanHint")}</p>
                {!online && <p className="pool-scan__offline">{t("pool.offlineHelp")}</p>}
              </div>
            </div>
          </div>
          <footer className="label-panel__footer">
            <div className="pool-scan__context">
              <strong>{t("floor.work.title", { number: shiftNumber })}</strong>
              <span>
                {t(policy.source === "general" ? "pool.general" : "pool.shift")}
                {stock && (
                  <>
                    {" "}
                    ·{" "}
                    {t(pallet ? "pool.palletLabels" : "pool.boxLabels", {
                      count: pallet ? stock.pallets : stock.boxes,
                    })}
                  </>
                )}
              </span>
            </div>
            <Button size="floor" variant="secondary" onClick={onShowShift}>
              {t("pool.work")}
            </Button>
          </footer>
        </section>
      </div>
    </div>
  );
}
