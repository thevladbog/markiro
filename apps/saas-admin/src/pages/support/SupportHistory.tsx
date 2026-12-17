import { useTranslation } from "react-i18next";
import { Alert, Button, StatusChip } from "@markiro/ui";
import type { SupportEpisodeView, SupportMessage } from "@markiro/platform-contracts";
import { ApiRequestError } from "../../api/client.js";
import { useCommerceFormat } from "../commerce/format.js";
import "./support.css";

type Sync = SupportEpisodeView["sync"];
export function accessDenied(error: unknown) {
  return error instanceof ApiRequestError && (error.status === 403 || error.status === 401);
}
export function syncStatus(sync: Sync) {
  return sync.errorCode === "consent_notice_unknown" ? "review" : sync.state;
}

export function SyncChip({ sync }: { sync: Sync }) {
  const { t } = useTranslation();
  const phase = {
    healthy: "done",
    pending: "running",
    error: "failed",
    review: "attention",
  } as const;
  const state = syncStatus(sync);
  return <StatusChip phase={phase[state]} label={t("support.sync." + state)} />;
}

export function SyncNotice({ sync }: { sync: Sync }) {
  const { t } = useTranslation();
  const state = syncStatus(sync);
  if (state === "healthy") return null;
  return (
    <Alert tone={state === "error" ? "error" : "warn"}>
      {t(
        state === "review"
          ? "support.noticeReview"
          : state === "error"
            ? "support.syncError"
            : "support.syncPending",
      )}
    </Alert>
  );
}

export function orderedMessages(messages: SupportMessage[]) {
  return Array.from(new Map(messages.map((message) => [message.id, message])).values()).sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.id.localeCompare(b.id),
  );
}

export function SupportHistory({
  messages,
  more,
  loading,
  error,
  onOlder,
  empty,
}: {
  messages: SupportMessage[];
  more: boolean;
  loading: boolean;
  error: boolean;
  onOlder: () => void;
  empty: string;
}) {
  const { t } = useTranslation();
  const { date, time } = useCommerceFormat();
  return (
    <div className="support-history">
      {error ? (
        <Alert tone="error">
          {t("support.olderError")}{" "}
          <Button size="compact" variant="secondary" disabled={loading} onClick={onOlder}>
            {t("support.retryOlder")}
          </Button>
        </Alert>
      ) : (
        more && (
          <Button variant="secondary" loading={loading} disabled={loading} onClick={onOlder}>
            {t("support.older")}
          </Button>
        )
      )}
      {messages.length === 0 ? (
        <p className="support-muted">{empty}</p>
      ) : (
        <ol className="support-messages">
          {messages.map((message) => (
            <li data-side={message.direction} key={message.id}>
              <header>
                <strong>{t("support.side." + message.direction)}</strong>
                <time dateTime={message.occurredAt}>
                  {date(message.occurredAt)} · {time(message.occurredAt)}
                </time>
              </header>
              <p dir="auto">{message.text}</p>
              {message.delivery !== "sent" && (
                <StatusChip
                  phase={
                    message.delivery === "failed"
                      ? "failed"
                      : message.delivery === "pending"
                        ? "planned"
                        : "attention"
                  }
                  label={t("support.delivery." + message.delivery)}
                />
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
