import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useParams, useLocation } from "react-router";
import { Alert, Button, Input, SectionHeader, Textarea } from "@markiro/ui";
import { platformSupportChatContracts, type SupportEpisodeView } from "@markiro/platform-contracts";
import { IS_PLATFORM_ONLY } from "../../server-profile.js";
import { ServerProfileNotice } from "../../components/ServerProfileNotice.js";
import { PanelState } from "../../components/PanelState.js";
import { RecordIdentifier } from "../../components/RecordIdentifier.js";
import { useCommerceFormat } from "../commerce/format.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import {
  accessDenied,
  orderedMessages,
  SupportHistory,
  SyncChip,
  SyncNotice,
  syncStatus,
} from "./SupportHistory.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { getSupportEpisode, proposeSupportRequest, retrySupportSync } from "./api.js";

function Episode({ userId, episodeId }: { userId: string; episodeId: string }) {
  const { t } = useTranslation();
  const returnState: unknown = useLocation().state;
  const { date, time } = useCommerceFormat();
  const principal = usePlatformPrincipal();
  const client = useQueryClient();
  const canRead = principal.capabilities.includes("billing.read");
  const canRetrySync = principal.capabilities.includes("billing.write");
  const canPropose = !IS_PLATFORM_ONLY && principal.capabilities.includes("billing.write");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState<"sync" | "proposal" | null>(null);
  const [olderError, setOlderError] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState<"sync" | "proposal" | null>(null);
  const expanded = useRef(false);
  useNavigationGuard(
    canPropose && !denied && busy !== "proposal" && Boolean(title || summary),
    false,
  );
  const proposalIntent = useRef<{ title: string; summary: string; key: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      void client.cancelQueries({ queryKey: ["platform", "support", userId, episodeId] });
      client.removeQueries({ queryKey: ["platform", "support", userId, episodeId] });
    };
  }, [client, userId, episodeId]);
  const key = ["platform", "support", principal.userId, episodeId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getSupportEpisode(episodeId),
    enabled: canRead && !denied,
    gcTime: 0,
    retry: false,
  });
  function deny() {
    setDenied(true);
    void client.cancelQueries({ queryKey: key });
    client.removeQueries({ queryKey: key });
  }
  async function loadOlder() {
    const cursor = query.data?.nextCursor;
    if (!cursor || busy || olderBusy || denied || !canRead) return;
    setOlderBusy(true);
    setOlderError(false);
    try {
      const page = await getSupportEpisode(episodeId, cursor);
      if (!alive.current) return;
      expanded.current = true;
      client.setQueryData<SupportEpisodeView>(key, (old) => {
        if (!old) return old;
        const messages = orderedMessages([...page.messages, ...old.messages]);
        return {
          ...old,
          messages,
          nextCursor: page.nextCursor === cursor ? null : page.nextCursor,
        };
      });
    } catch (cause) {
      if (!alive.current) return;
      if (accessDenied(cause)) deny();
      else setOlderError(true);
    } finally {
      if (alive.current) setOlderBusy(false);
    }
  }
  async function propose() {
    if (
      !canPropose ||
      !title.trim() ||
      !summary.trim() ||
      busy ||
      olderBusy ||
      denied ||
      query.data?.request ||
      query.data?.proposal?.state === "accepted"
    )
      return;
    const intent =
      proposalIntent.current?.title === title && proposalIntent.current.summary === summary
        ? proposalIntent.current
        : { title, summary, key: crypto.randomUUID() };
    proposalIntent.current = intent;
    setBusy("proposal");
    setError(null);
    try {
      const proposal = await proposeSupportRequest(episodeId, {
        title: intent.title,
        summary: intent.summary,
        idempotencyKey: intent.key,
      });
      if (!alive.current) return;
      client.setQueryData<SupportEpisodeView>(key, (old) => (old ? { ...old, proposal } : old));
      setTitle("");
      setSummary("");
      proposalIntent.current = null;
    } catch (cause) {
      if (!alive.current) return;
      if (accessDenied(cause)) deny();
      else setError("proposal");
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  async function retry() {
    if (
      !canRetrySync ||
      busy ||
      denied ||
      olderBusy ||
      !query.data ||
      syncStatus(query.data.sync) !== "error"
    )
      return;
    setBusy("sync");
    setError(null);
    try {
      const result = await retrySupportSync(episodeId);
      if (!alive.current) return;
      client.setQueryData<SupportEpisodeView>(key, (old) =>
        old && expanded.current
          ? {
              ...result,
              messages: orderedMessages([...old.messages, ...result.messages]),
              nextCursor: old.nextCursor,
            }
          : result,
      );
    } catch (cause) {
      if (!alive.current) return;
      if (accessDenied(cause)) deny();
      else setError("sync");
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  const data = query.data;
  if (!canRead || denied || accessDenied(query.error))
    return <EpisodeUnavailable message={t("support.forbidden")} />;
  return (
    <section className="commerce-record support-detail">
      <header className="support-detail-heading">
        <div className="support-shortcuts">
          <Link className="commerce-link" to="/support" state={returnState}>
            <span aria-hidden="true">← </span>
            {t("support.back")}
          </Link>
          {data && !query.isError && (
            <a className="commerce-link support-jump" href="#support-info">
              {t("support.info")} <span aria-hidden="true">↓</span>
            </a>
          )}
        </div>
        <SectionHeader
          title={t(query.isError ? "support.loadError" : "support.episode")}
          actions={data && !query.isError && <SyncChip sync={data.sync} />}
        />
      </header>
      <PanelState
        loading={query.isPending}
        loadingText={t("support.loading")}
        error={query.error}
        empty={false}
        onRetry={() => void query.refetch()}
      >
        {data && (
          <>
            <ServerProfileNotice kind="support" />
            <div className="record-layout">
              <section className="record-main support-thread" aria-labelledby="thread-title">
                <header className="support-heading">
                  <h2 id="thread-title">{t("support.history")}</h2>
                  <span className="support-muted">{t("support.timezone")}</span>
                </header>
                <SupportHistory
                  messages={data.messages}
                  more={Boolean(data.nextCursor)}
                  loading={olderBusy}
                  error={olderError}
                  onOlder={() => void loadOlder()}
                  empty={t("support.historyEmpty")}
                />
              </section>
              <aside
                className="record-side"
                id="support-info"
                tabIndex={-1}
                aria-label={t("support.info")}
              >
                <section className="record-task support-info">
                  <h2>{t("support.info")}</h2>
                  <dl>
                    <div>
                      <dt>{t("support.chatId")}</dt>
                      <dd>
                        <RecordIdentifier value={data.id} label={t("support.copy")} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t("support.lastSyncMsk")}</dt>
                      <dd>
                        {data.sync.lastSyncedAt ? (
                          <time dateTime={data.sync.lastSyncedAt}>
                            {date(data.sync.lastSyncedAt)} · {time(data.sync.lastSyncedAt)}
                          </time>
                        ) : (
                          "—"
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("support.request")}</dt>
                      <dd>
                        {data.request ? (
                          <>
                            <Link
                              className="commerce-link"
                              to={"/billing-requests/" + data.request.id}
                            >
                              {data.request.number}
                            </Link>
                            {" · "}
                            {t("billingRequests.status." + data.request.status)}
                          </>
                        ) : (
                          t("support.unlinked")
                        )}
                      </dd>
                    </div>
                  </dl>
                  <SyncNotice sync={data.sync} />
                  {syncStatus(data.sync) === "error" && canRetrySync && (
                    <Button
                      disabled={Boolean(busy) || olderBusy}
                      loading={busy === "sync"}
                      onClick={() => void retry()}
                    >
                      {t("support.retrySync")}
                    </Button>
                  )}
                  {error === "sync" && <Alert tone="error">{t("support.syncRetryError")}</Alert>}
                </section>
                {data.proposal && (
                  <section className="support-proposal">
                    <span className="commerce-kicker">
                      {t("support.revision", { revision: data.proposal.revision })}
                    </span>
                    <h2>{data.proposal.title}</h2>
                    <p>{data.proposal.summary}</p>
                    <strong>{t("support.proposal." + data.proposal.state)}</strong>
                  </section>
                )}
                {data.proposal?.state !== "accepted" && canPropose && !data.request && (
                  <form
                    className="record-task support-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void propose();
                    }}
                  >
                    <h2>{t("support.propose")}</h2>
                    <Input
                      label={t("support.proposalTitle")}
                      maxLength={200}
                      disabled={Boolean(busy)}
                      value={title}
                      onChange={(event) => {
                        setTitle(event.target.value);
                        proposalIntent.current = null;
                      }}
                    />
                    <Textarea
                      label={t("support.proposalSummary")}
                      maxLength={4000}
                      disabled={Boolean(busy)}
                      value={summary}
                      onChange={(event) => {
                        setSummary(event.target.value);
                        proposalIntent.current = null;
                      }}
                    />
                    {error === "proposal" && <Alert tone="error">{t("support.actionError")}</Alert>}
                    <Button
                      disabled={Boolean(busy) || olderBusy || !title.trim() || !summary.trim()}
                      loading={busy === "proposal"}
                      type="submit"
                    >
                      {t("support.propose")}
                    </Button>
                  </form>
                )}
              </aside>
            </div>
          </>
        )}
      </PanelState>
    </section>
  );
}

export function SupportEpisodePage() {
  const principal = usePlatformPrincipal();
  const { t } = useTranslation();
  const params = platformSupportChatContracts.episode.params.safeParse({
    id: useParams().episodeId,
  });
  if (!principal.capabilities.includes("billing.read"))
    return <EpisodeUnavailable message={t("support.forbidden")} />;
  if (!params.success) return <EpisodeUnavailable message={t("support.invalidId")} />;
  return (
    <Episode
      key={principal.userId + ":" + params.data.id}
      userId={principal.userId}
      episodeId={params.data.id}
    />
  );
}

function EpisodeUnavailable({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <section className="registry-page">
      <Link to="/support" className="commerce-link">
        {t("support.back")}
      </Link>
      <SectionHeader title={t("support.episode")} />
      <Alert tone="error">{message}</Alert>
    </section>
  );
}
