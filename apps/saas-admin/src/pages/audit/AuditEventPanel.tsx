import { RecordIdentifier } from "../../components/RecordIdentifier.js";
import { useTranslation } from "react-i18next";
import { DefinitionGrid, SidePanel, StatusChip, type TagPhase } from "@markiro/ui";
import type { AuditEvent } from "./api.js";

export function AuditEventPanel({
  event,
  phase,
  onClose,
}: {
  event: AuditEvent;
  phase: TagPhase;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SidePanel open title={t("audit.event")} closeLabel={t("audit.close")} onClose={onClose}>
      <div className="audit-event">
        <div className="audit-heading">
          <h3>{event.action}</h3>
          <StatusChip phase={phase} label={t(`audit.outcomes.${event.outcome}`)} />
        </div>
        <DefinitionGrid
          layout="rows"
          items={[
            {
              id: "id",
              term: t("audit.eventId"),
              description: <RecordIdentifier value={event.id} label={t("audit.copyId")} />,
            },
            {
              id: "time",
              term: t("audit.utc"),
              description: <time dateTime={event.createdAt}>{event.createdAt}</time>,
            },
            { id: "code", term: t("audit.resultCode"), description: event.outcome, mono: true },
            {
              id: "actor",
              term: t("audit.role"),
              description: event.actorRole ? t(`roles.${event.actorRole}`) : "—",
            },
            {
              id: "actorId",
              term: t("audit.actorId"),
              description: event.actorPlatformUserId ?? "—",
              mono: true,
            },
            {
              id: "tenant",
              term: t("audit.tenantId"),
              description: event.tenantId ?? "—",
              mono: true,
            },
            { id: "target", term: t("audit.target"), description: event.targetType },
            {
              id: "targetId",
              term: t("audit.targetId"),
              description: event.targetId ?? "—",
              mono: true,
            },
            {
              id: "request",
              term: t("audit.request"),
              description: event.requestId ?? "—",
              mono: true,
            },
            { id: "reason", term: t("audit.reason"), description: event.reason ?? "—" },
          ]}
        />
        {(["before", "after"] as const).map(
          (key) =>
            event[key] !== null && (
              <section key={key}>
                <h3>{t(`audit.${key}`)}</h3>
                <pre>{JSON.stringify(event[key], null, 2)}</pre>
              </section>
            ),
        )}
      </div>
    </SidePanel>
  );
}
