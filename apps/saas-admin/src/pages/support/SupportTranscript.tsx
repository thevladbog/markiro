import { useEffect, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert } from "@markiro/ui";
import { getPlatformTranscript } from "./api.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import { accessDenied, orderedMessages, SupportHistory, SyncNotice } from "./SupportHistory.js";

export function SupportTranscript({ requestId }: { requestId: string }) {
  const principal = usePlatformPrincipal();
  if (!principal.capabilities.includes("billing.read")) return null;
  return (
    <Transcript
      key={principal.userId + ":" + requestId}
      userId={principal.userId}
      requestId={requestId}
    />
  );
}

function Transcript({ userId, requestId }: { userId: string; requestId: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [denied, setDenied] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ["platform", "support", userId, "transcript", requestId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => getPlatformTranscript(requestId, pageParam),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: !denied,
    retry: false,
    gcTime: 0,
  });
  const forbidden = accessDenied(query.error);
  useEffect(() => {
    if (forbidden) setDenied(true);
  }, [forbidden]);
  useEffect(() => {
    const clear = () => {
      const queryKey = ["platform", "support", userId, "transcript", requestId];
      void client.cancelQueries({ queryKey });
      client.removeQueries({ queryKey });
    };
    if (denied) clear();
    return clear;
  }, [client, userId, requestId, denied]);
  if (denied || forbidden) return <Alert tone="error">{t("support.forbidden")}</Alert>;
  const current = query.data?.pages[0];
  return (
    <section className="support-transcript" aria-labelledby="support-transcript-title">
      <header className="support-heading">
        <h2 id="support-transcript-title">{t("support.transcript")}</h2>
        <span className="support-muted">{t("support.timezone")}</span>
      </header>
      <PanelState
        loading={query.isPending}
        empty={false}
        loadingText={t("support.loading")}
        error={query.isFetchNextPageError ? null : query.error}
        onRetry={() => void query.refetch()}
      >
        {current && <SyncNotice sync={current.sync} />}
        <SupportHistory
          messages={orderedMessages(query.data?.pages.flatMap((page) => page.items) ?? [])}
          more={query.hasNextPage}
          loading={query.isFetchingNextPage}
          error={query.isFetchNextPageError}
          onOlder={() => void query.fetchNextPage()}
          empty={t("support.transcriptEmpty")}
        />
      </PanelState>
    </section>
  );
}
