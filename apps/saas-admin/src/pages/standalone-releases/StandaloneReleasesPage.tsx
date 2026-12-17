import "./releases.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { StandaloneReleaseChannel, StandaloneReleaseList } from "@markiro/platform-contracts";
import {
  Alert,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Input,
  Select,
  SectionHeader,
  UiSymbol,
} from "@markiro/ui";

import { ApiRequestError } from "../../api/client.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import {
  listStandaloneReleases,
  registerStandaloneRelease,
  setStandaloneReleaseLatest,
  standaloneReleaseKeys,
} from "./api.js";
import { ChannelReleases, type PointerMove } from "./ChannelReleases.js";
import { releaseErrorMessage, type ReleaseErrorMessage } from "./errorMessages.js";
import { ReleaseError } from "./ReleaseError.js";
import { ReleaseUpload } from "./ReleaseUpload.js";

type Notice = { tone: "ok"; text: string } | { tone: "error"; message: ReleaseErrorMessage };

export function StandaloneReleasesPage() {
  const { t } = useTranslation();
  const principal = usePlatformPrincipal();
  const queryClient = useQueryClient();
  const canManage = principal.capabilities.includes("standaloneReleases.manage");
  const list = useQuery({
    queryKey: standaloneReleaseKeys.list(),
    queryFn: listStandaloneReleases,
    enabled: canManage,
  });
  const [uploadOpen, setUploadOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState("");
  const stale =
    list.error instanceof ApiRequestError &&
    (list.error.kind === "network" || (list.error.status !== null && list.error.status >= 500)) &&
    list.data?.configured;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [move, setMove] = useState<PointerMove | null>(null);
  const [moveError, setMoveError] = useState<ReleaseErrorMessage | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: standaloneReleaseKeys.all });
  const channelName = (channel: StandaloneReleaseChannel) =>
    t(`standaloneReleases.channel.${channel}`);

  const pointer = useMutation({
    mutationFn: (target: PointerMove) =>
      setStandaloneReleaseLatest(target.channel, {
        version: target.version,
        operationId: target.operationId,
        expectedRevision: target.expectedRevision,
        kind: target.direction === "rollback" ? "rollback" : "forward",
      }),
    onSuccess: (view, target) => {
      queryClient.setQueryData<StandaloneReleaseList>(standaloneReleaseKeys.list(), (current) =>
        current?.configured
          ? {
              ...current,
              channels: current.channels.map((entry) =>
                entry.channel === view.channel ? view : entry,
              ),
            }
          : current,
      );
      setMove(null);
      setNotice({
        tone: "ok",
        text: t("standaloneReleases.pointer.done", {
          channel: channelName(target.channel),
          version: target.version,
        }),
      });
      refresh();
    },
    onError: (error) => setMoveError(releaseErrorMessage("setLatest", error)),
  });

  const pending = useMutation({
    mutationFn: registerStandaloneRelease,
    onSuccess: (result) =>
      setNotice({
        tone: "ok",
        text: t(`standaloneReleases.upload.result.${result.outcome}`, {
          version: result.release.version,
          channel: channelName(result.release.channel),
        }),
      }),
    onError: (error) =>
      setNotice({
        tone: "error",
        message: releaseErrorMessage("register", error),
      }),
    onSettled: refresh,
  });

  const openMove = (next: PointerMove) => {
    setNotice(null);
    setMoveError(null);
    setMove(next);
  };

  const body = () => {
    if (!canManage) return <Alert tone="error">{t("standaloneReleases.forbidden")}</Alert>;
    if (list.data === undefined || (list.error && !stale)) {
      return (
        <PanelState
          loading={list.isPending}
          empty={false}
          error={list.error}
          onRetry={() => void list.refetch()}
          loadingText={t("standaloneReleases.loading")}
        >
          {null}
        </PanelState>
      );
    }
    const data = list.data;
    if (!data.configured) {
      return (
        <Card padding={0}>
          <EmptyState
            title={t("standaloneReleases.unconfigured.title")}
            hint={t("standaloneReleases.unconfigured.hint")}
          />
        </Card>
      );
    }
    return (
      <>
        {stale && <Alert tone="warn">{t("standaloneReleases.stale")}</Alert>}
        {notice?.tone === "ok" ? (
          <Alert tone="ok" role="status">
            {notice.text}
          </Alert>
        ) : null}
        {notice?.tone === "error" ? <ReleaseError message={notice.message} /> : null}
        <div className="record-layout">
          <div className="record-side" id="release-package" data-expanded={uploadOpen}>
            <ReleaseUpload onSettled={refresh} />
            <div className="releases-origin">
              <span className="commerce-kicker">{t("standaloneReleases.publicOrigin")}</span>
              <span>{data.publicOrigin}</span>
            </div>
          </div>
          <div className="record-main">
            <div className="registry-filters">
              <Input
                type="search"
                label={t("standaloneReleases.search")}
                placeholder={t("standaloneReleases.placeholder")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Select
                label={t("standaloneReleases.list.channel")}
                value={channelFilter}
                onValueChange={setChannelFilter}
                options={[
                  { value: "", label: t("standaloneReleases.list.all") },
                  ...data.channels.map(({ channel }) => ({
                    value: channel,
                    label: channelName(channel),
                  })),
                ]}
              />
            </div>
            {data.channels
              .filter((view) => !channelFilter || channelFilter === view.channel)
              .map((view) => (
                <ChannelReleases
                  key={view.channel}
                  view={view}
                  search={search.trim().toLowerCase()}
                  busy={pending.isPending || pointer.isPending || Boolean(stale)}
                  onMove={openMove}
                  onRegisterPending={(intentId) => {
                    setNotice(null);
                    pending.mutate({ intentId });
                  }}
                />
              ))}
          </div>
        </div>
      </>
    );
  };

  const promote = move?.direction === "promote";
  const moveParams = move
    ? { version: move.version, previous: move.previous ?? "", channel: channelName(move.channel) }
    : {};

  return (
    <section className="registry-page releases-page">
      <SectionHeader
        title={t("standaloneReleases.title")}
        description={t("standaloneReleases.description")}
        actions={
          canManage &&
          list.data &&
          (!list.error || stale) && (
            <div className="releases-tools">
              {list.data.configured && (
                <div className="releases-toggle">
                  <Button
                    variant={uploadOpen ? "secondary" : "primary"}
                    aria-expanded={uploadOpen}
                    aria-controls="release-package"
                    onClick={() => setUploadOpen((current) => !current)}
                  >
                    {t(
                      uploadOpen
                        ? "standaloneReleases.upload.collapse"
                        : "standaloneReleases.upload.title",
                    )}
                  </Button>
                </div>
              )}
              <Button
                variant="secondary"
                title={t("standaloneReleases.refresh")}
                aria-label={t("standaloneReleases.refresh")}
                disabled={list.isFetching}
                aria-busy={list.isFetching}
                onClick={() => void list.refetch()}
              >
                <UiSymbol name="sync" />{" "}
                <span className="releases-refresh-label">{t("standaloneReleases.refresh")}</span>
              </Button>
            </div>
          )
        }
      />
      {body()}
      <ConfirmDialog
        open={canManage && move !== null && !list.error}
        title={t(
          promote
            ? "standaloneReleases.pointer.promoteTitle"
            : "standaloneReleases.pointer.rollbackTitle",
          moveParams,
        )}
        description={t(
          promote
            ? move?.previous
              ? "standaloneReleases.pointer.promoteDescription"
              : "standaloneReleases.pointer.promoteDescriptionFirst"
            : "standaloneReleases.pointer.rollbackDescription",
          moveParams,
        )}
        confirmLabel={t(
          promote
            ? "standaloneReleases.pointer.promote"
            : "standaloneReleases.pointer.rollbackConfirm",
        )}
        cancelLabel={t("standaloneReleases.pointer.cancel")}
        busy={pointer.isPending}
        {...(moveError ? { error: t(moveError.key, moveError.params ?? {}) } : {})}
        onCancel={() => {
          setMove(null);
          setMoveError(null);
        }}
        onConfirm={() => {
          if (!move) return;
          setMoveError(null);
          pointer.mutate(move);
        }}
      />
    </section>
  );
}
