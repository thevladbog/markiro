import { Badge, StatusChip, type TagPhase } from "@markiro/ui";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Link, useLocation, type To } from "react-router";

import type { ChzDocumentRow } from "../../../host/chz-documents.js";
import type { ChzEnvironment } from "../../../host/chz-aggregation.js";
import i18n from "../../../i18n/index.js";
import { OfficeIcon } from "../../OfficeIcon.js";
import { processingStatus } from "../connection.js";
import type { CodeDeadline } from "./model.js";
import "./documents.css";

export const DOCUMENTS_PATH = "/chz-documents";
export const DOCUMENTS_QUERY = ["office", "chz-documents"];
export const codeOrderKey = (id: string) => ["office", "chz-order", id];

const phases = {
  pending: "active",
  ready: "done",
  registered: "done",
  rejected: "failed",
  reconcile: "attention",
  cancelled: "retired",
} as const satisfies Record<ChzDocumentRow["state"], TagPhase>;

export function registryStateLabel(
  t: TFunction,
  type: ChzDocumentRow["type"],
  state: ChzDocumentRow["state"],
): string {
  return t(
    type === "order" && (state === "ready" || state === "registered")
      ? `office.chzDocuments.orderState.${state}`
      : `office.chzDocuments.state.${state}`,
  );
}

export function ChzState({
  state,
  type,
  partial = false,
  reserved = false,
}: Pick<ChzDocumentRow, "state" | "type"> & { partial?: boolean; reserved?: boolean }) {
  const { t } = useTranslation();
  const label = partial
    ? t("office.chzDocuments.orderState.partial")
    : reserved
      ? t("office.chzDocuments.orderState.reserved")
      : registryStateLabel(t, type, state);
  return (
    <StatusChip phase={reserved ? "draft" : partial ? "active" : phases[state]} label={label} />
  );
}

export function Contour({
  environment,
  compact = false,
}: {
  environment: ChzEnvironment;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const label = compact
    ? t(`office.chz.${environment}`)
    : t(`office.chzDocuments.contour.${environment}`);
  return compact && environment === "production" ? (
    <span>{label}</span>
  ) : (
    <Badge tone={environment === "sandbox" ? "warn" : "steel"}>{label}</Badge>
  );
}

export function formatDate(value: string): string {
  return new Intl.DateTimeFormat("ru", {
    dateStyle: "short",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));
}

export function formatUpdated(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short" }).format(date)
    : value;
}

const COUNTS = new Intl.NumberFormat("ru");
export const count = (value: number) => COUNTS.format(value);

export function describeDeadline(t: TFunction, deadline: CodeDeadline): string {
  if (deadline.kind === "expired" && deadline.date !== undefined) {
    return t("office.chzDocuments.deadline.expiredDate", { date: formatDate(deadline.date) });
  }
  if ("remainingDays" in deadline) {
    return t(`office.chzDocuments.deadline.${deadline.kind}Date`, {
      date: formatDate(deadline.date),
    });
  }
  return t(`office.chzDocuments.deadline.${deadline.kind}`);
}

export function RegistryBack({
  fallbackTab,
}: {
  fallbackTab?: "order" | "aggregation" | undefined;
}) {
  const location = useLocation();
  const { t } = useTranslation();
  const state: unknown = location.state;
  const from = registryOrigin(state);
  return (
    <Link
      className="shift-card__back chz-documents__back"
      to={
        from?.href ??
        (fallbackTab === undefined ? DOCUMENTS_PATH : `${DOCUMENTS_PATH}?tab=${fallbackTab}`)
      }
      state={from?.rowId === undefined ? null : { chzRestoreRow: from.rowId }}
    >
      <OfficeIcon name="arrowLeft" size={18} />
      {t("office.chzDocuments.back")}
    </Link>
  );
}

function registryOrigin(state: unknown): { href: string; rowId?: string } | null {
  if (state === null || typeof state !== "object" || !("chzRegistry" in state)) return null;
  const href = state.chzRegistry;
  if (
    typeof href !== "string" ||
    (href !== DOCUMENTS_PATH && !href.startsWith(DOCUMENTS_PATH + "?"))
  ) {
    return null;
  }
  return "rowId" in state && typeof state.rowId === "string"
    ? { href, rowId: state.rowId }
    : { href };
}

export function NewOrderLink({
  to,
  state,
  children,
}: {
  to: To;
  state?: unknown;
  children: string;
}) {
  return (
    <Link className="chz-documents__primary-link" to={to} state={state}>
      <OfficeIcon name="plus" size={20} />
      {children}
    </Link>
  );
}

export function History({
  entries,
}: {
  entries: readonly {
    at: string;
    event: string;
    actor: string | null;
    remoteStatus?: string | null | undefined;
  }[];
}) {
  const { t } = useTranslation();
  if (entries.length === 0)
    return <p className="chz-documents__muted">{t("office.chzDocuments.historyEmpty")}</p>;
  return (
    <ol className="chz-documents__history">
      {entries.map((entry, index) => {
        const remote = entry.remoteStatus == null ? null : processingStatus(entry.remoteStatus);
        const failed =
          remote === "withErrors" ||
          remote === "processingError" ||
          entry.event === "sendRejected" ||
          entry.event === "rejected";
        const unknown = entry.event === "sendUnknown" || entry.event === "unknown";
        const confirmed =
          remote === "processed" ||
          [
            "submitted",
            "document_verified",
            "sendAccepted",
            "linkOrder",
            "saveBlock",
            "confirmReceive",
          ].includes(entry.event);
        const tone = failed ? "error" : unknown ? "warn" : confirmed ? "ok" : "neutral";
        const icon = failed ? "close" : unknown ? "warning" : confirmed ? "check" : "info";
        const key =
          entry.event === "status_changed" && remote !== null
            ? `office.chz.status.${remote}`
            : `office.chzDocuments.events.${entry.event}`;
        return (
          <li key={`${entry.at}-${entry.event}-${index}`}>
            <span className="chz-documents__history-icon" data-tone={tone} aria-hidden="true">
              <OfficeIcon name={icon} size={16} />
            </span>
            <div>
              <strong>{i18n.exists(key) ? t(key) : entry.event}</strong>
              {entry.actor !== null && <span>{entry.actor}</span>}
              <time className="font-mono" dateTime={entry.at}>
                {formatUpdated(entry.at)}
              </time>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
