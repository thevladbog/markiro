import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { Button, StatusChip } from "@markiro/ui";

import type { FirstStep } from "./dashboard-model.js";
import { PanelHead } from "./blocks.js";
import { Glyph } from "./OverviewIcon.js";

export function FirstSteps({
  steps,
  addLine,
}: {
  steps: readonly FirstStep[];
  addLine: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const actions = {
    profile: () => void navigate("/org"),
    line: addLine,
    station: () => void navigate("/devices"),
    products: () => void navigate("/products"),
  };
  const done = steps.filter((step) => step.done === true).length;
  const next = steps.find((step) => step.id !== "shift" && step.done === false);
  return (
    <section className="ov-panel ov-steps" aria-label={t("office.overview.firstSteps.title")}>
      <PanelHead
        icon={<Glyph name="checklist" size={20} />}
        title={t("office.overview.firstSteps.title")}
      >
        <StatusChip
          phase="none"
          label={t("office.overview.firstSteps.progress", { done, total: steps.length })}
        />
      </PanelHead>
      <ol className="ov-steps__list">
        {steps.map((step) => (
          <li className="ov-attn__row" key={step.id} data-step={step.id}>
            <span
              className={step.done === true ? "ov-attn__icon ov-attn__icon--ok" : "ov-attn__icon"}
            >
              <Glyph name={step.done === true ? "checkCircle" : "circle"} size={22} />
            </span>
            <div className="ov-attn__text">
              <strong>{t(`office.overview.firstSteps.steps.${step.id}.title`)}</strong>
              {step.done !== true && (
                <span>{t(`office.overview.firstSteps.steps.${step.id}.hint`)}</span>
              )}
            </div>
            {step.done === true ? (
              <StatusChip phase="done" label={t("office.overview.firstSteps.done")} />
            ) : (
              step.id !== "shift" &&
              next?.id === step.id && (
                <Button onClick={actions[step.id]}>
                  {t(`office.overview.firstSteps.steps.${step.id}.action`)}
                </Button>
              )
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
