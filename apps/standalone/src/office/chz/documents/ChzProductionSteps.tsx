import { Button } from "@markiro/ui";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import type { ChzEnvironment } from "../../../host/chz-aggregation.js";
import type { ChzDirectPreview } from "../../../host/chz-direct.js";
import { DOCUMENTS_PATH } from "./shared.js";

export type Operation = "application" | "introduction";
type Document = NonNullable<ChzDirectPreview["documents"]>[number];

function progress(doc: Document | undefined) {
  if (!doc) return "empty";
  if (
    [
      "rejected",
      "REJECTED",
      "CHECKED_NOT_OK",
      "PARSE_ERROR",
      "PROCESSING_ERROR",
      "FAILED",
      "cancelled",
    ].includes(doc.status)
  )
    return "retry";
  if (!doc.matchesSource) return "changed";
  if (["CHECKED_OK", "ACCEPTED", "SUCCESS"].includes(doc.status)) return "done";
  return "pending";
}

export function productionSteps(
  data: ChzDirectPreview,
  environment: ChzEnvironment,
  choice?: Operation,
) {
  const current = data.documents?.filter((doc) => doc.environment === environment);
  const report = current?.find((doc) => doc.documentKind === "UTILISATION");
  const intro = current?.find((doc) => doc.documentKind === "LP_INTRODUCE_GOODS");
  const automatic = data.flow === "automatic";
  const external = data.flow === "external_application";
  const blocked = current?.some((doc) => ["pending", "changed"].includes(progress(doc))) === true;
  const reportDone = progress(report) === "done";
  const introDone = progress(intro) === "done";
  const canApply = !blocked && !introDone && !reportDone && !external;
  const canIntroduce = !blocked && !introDone && !automatic;
  let selected: Operation | undefined;
  if (canIntroduce && (choice === "introduction" || !canApply)) selected = "introduction";
  else if (canApply) selected = "application";
  return {
    report,
    intro,
    automatic,
    external,
    blocked,
    reportDone,
    introDone,
    canApply,
    canIntroduce,
    selected,
  };
}

export function ChzProductionSteps({
  data,
  steps,
  onSelect,
}: {
  data: ChzDirectPreview;
  steps: ReturnType<typeof productionSteps>;
  onSelect: (operation: Operation) => void;
}) {
  const { t } = useTranslation();
  const {
    report,
    intro,
    automatic,
    external,
    blocked,
    reportDone,
    introDone,
    canApply,
    canIntroduce,
    selected,
  } = steps;

  function step(kind: Operation, doc: Document | undefined, help: string, canSend: boolean) {
    const status = progress(doc);
    const label = t(
      kind === "application" ? "office.chzDirect.operation.application" : "office.chzDirect.steps",
    );
    return (
      <li data-progress={status} data-current={selected === kind}>
        {canSend ? (
          <Button
            type="button"
            variant="plain"
            aria-current={selected === kind ? "step" : undefined}
            onClick={() => onSelect(kind)}
          >
            {label}
          </Button>
        ) : (
          <strong>{label}</strong>
        )}
        {doc && (
          <Link to={`${DOCUMENTS_PATH}/direct/${doc.id}`}>
            {t(`office.chzDirect.status.${doc.status}`, { defaultValue: doc.status })}
          </Link>
        )}
        <span>{t(`office.chzDirect.${status === "changed" ? "changed" : help}`)}</span>
      </li>
    );
  }

  function introHint() {
    if (automatic) return "automatic";
    if (introDone) return "registered";
    if (blocked) return "wait";
    if (data.group === "water") return "waterIntro";
    if (data.group === "milk") return "milkIntro";
    if (["bio", "vetpharma"].includes(data.group)) return "noPermitIntro";
    return reportDone || external ? "readyIntro" : "intro";
  }
  const reportHint = external
    ? "external"
    : automatic
      ? "beerReport"
      : data.group === "milk"
        ? "milkReport"
        : "report";
  return (
    <div className="chz-steps">
      <ol aria-label={t("office.chzDirect.steps")}>
        {step("application", report, reportDone ? "applied" : reportHint, canApply)}
        {step("introduction", intro, introHint(), canIntroduce)}
      </ol>
    </div>
  );
}
