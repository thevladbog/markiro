import { useTranslation } from "react-i18next";

type FlowState =
  "draft" | "waiting_payment" | "waiting_application" | "partial_failure" | "applied" | "cancelled";

export function InvoiceFlowSteps({ state }: { state: FlowState }) {
  const { t } = useTranslation();
  const stages = ["issued", "payment", "application"] as const;
  const current =
    state === "draft" ? 0 : state === "waiting_payment" ? 1 : state === "applied" ? 3 : 2;
  if (state === "cancelled") return null;
  return (
    <ol className="invoice-flow" aria-label={t("billing.flow.label")}>
      {stages.map((stage, index) => {
        const status =
          index < current
            ? "done"
            : index > current
              ? "next"
              : state === "partial_failure"
                ? "error"
                : "current";
        return (
          <li key={stage} data-state={status} aria-current={index === current ? "step" : undefined}>
            <span className="invoice-flow__index" aria-hidden="true">
              0{index + 1}
            </span>
            <span>
              <strong>{t("commerce.stages." + stage)}</strong>
              <small>{t("commerce.stages." + status)}</small>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export type { FlowState };
