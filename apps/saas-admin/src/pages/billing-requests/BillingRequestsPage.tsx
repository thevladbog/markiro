import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import {
  Alert,
  Button,
  Combobox,
  Input,
  SectionHeader,
  Select,
  Spinner,
  StatusChip,
  Textarea,
  type TagPhase,
} from "@markiro/ui";
import {
  platformCommercialContracts,
  type PlatformBillingRequestCommentDto,
  type PlatformBillingRequestLinkDto,
  type PlatformBillingRequestStatusMutationDto,
} from "@markiro/platform-contracts";

import { Facts, RecordHeader, Registry, registryPage } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { registryReturnTo } from "../commerce/registryReturnTo.js";
import { TenantFilter } from "../tenants/TenantFilter.js";
import { ApiRequestError } from "../../api/client.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { SupportTranscript } from "../support/SupportTranscript.js";
import { reviseOffer } from "../offers/api.js";
import {
  commentBillingRequest,
  getBillingRequest,
  linkBillingRequest,
  listBillingRequestLinkTargets,
  listBillingRequests,
  type BillingRequestLinkTarget,
  transitionBillingRequest,
} from "./api.js";

const listKey = ["platform", "billing", "requests"] as const;
const requestStatuses = [
  "new",
  "under_review",
  "clarification_required",
  "offer_prepared",
  "awaiting_payment",
  "in_progress",
  "completed",
  "cancelled",
] as const;
const requestTypes = [
  "renewal",
  "capacity_change",
  "additional_service",
  "documents",
  "other",
  "support",
] as const;
const linkTypes = ["offer", "invoice", "payment", "act", "ordered_service"] as const;

/**
 * Фактический union — `platformBillingRequestStatusSchema`
 * (`packages/platform-contracts/src/commercial.ts`): восемь значений. Раньше
 * `StatusChip` получал статический `status="neutral"` при подписи, зависящей
 * от `request.status` — все восемь заявок выглядели одинаково-архивными.
 * `offer_prepared`/`awaiting_payment`/`in_progress` — мяч на стороне другой
 * стороны или идёт работа (`running`), симметрично `sent`→`running` у
 * договоров. `clarification_required` буквально требует ответа —
 * `attention`.
 */
export const BILLING_REQUEST_STATUS_TO_PHASE = {
  new: "planned",
  under_review: "running",
  clarification_required: "attention",
  offer_prepared: "running",
  awaiting_payment: "running",
  in_progress: "running",
  completed: "done",
  cancelled: "retired",
} as const satisfies Record<(typeof requestStatuses)[number], TagPhase>;

export function BillingRequestsPage() {
  const { t } = useTranslation();
  const principal = usePlatformPrincipal();
  if (!principal.capabilities.includes("billing.read")) {
    return (
      <section className="catalog-page">
        <h1>{t("billingRequests.forbiddenTitle")}</h1>
        <Alert tone="error">{t("billingRequests.forbiddenBody")}</Alert>
      </section>
    );
  }
  return <BillingRequestsWorkspace writable={principal.capabilities.includes("billing.write")} />;
}

function BillingRequestsWorkspace({ writable }: { writable: boolean }) {
  const { requestId } = useParams();
  return requestId ? (
    <RequestDetail key={requestId} requestId={requestId} writable={writable} />
  ) : (
    <RequestList />
  );
}

function RequestList() {
  const { t } = useTranslation();
  const [search, setSearch] = useSearchParams();
  const location = useLocation();
  const { date, time } = useCommerceFormat();
  const parsed = platformCommercialContracts.billingRequests.list.query.safeParse(
    Object.fromEntries(
      [...search].filter(([key, value]) => ["tenantId", "status", "type"].includes(key) && value),
    ),
  );
  const query = parsed.data ?? {};
  const requests = useQuery({
    queryKey: [...listKey, query],
    queryFn: () => listBillingRequests(query),
    enabled: parsed.success,
  });
  const updateFilter = (name: string, value: string) => {
    const next = new URLSearchParams(search);
    next.delete("page");
    if (value) next.set(name, value);
    else next.delete(name);
    // Commit URL-controlled inputs before the next keystroke or filter change.
    setSearch(next, { replace: name !== "page", flushSync: true });
  };
  const text = search.get("search") ?? "";
  const needle = text.trim().toLowerCase();
  const n = Number(search.get("page"));
  const page = registryPage(
    (requests.data?.items ?? []).filter((row) =>
      [row.number, row.tenantName, row.description].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    ),
    Number.isSafeInteger(n) && n > 0 ? n - 1 : 0,
    (index) => updateFilter("page", index === 0 ? "" : String(index + 1)),
  );
  const reset = () => setSearch({});
  return (
    <section className="registry-page requests-registry">
      <SectionHeader
        title={t("billingRequests.title")}
        description={t("billingRequests.description")}
      />
      <form
        className="registry-filters"
        aria-label={t("billingRequests.filters.title")}
        onSubmit={(event) => event.preventDefault()}
      >
        <Input
          label={t("tenants.filters.search")}
          value={text}
          placeholder={t("operationsUI.requestSearch")}
          maxLength={200}
          onChange={(event) => updateFilter("search", event.target.value)}
        />
        <TenantFilter
          label={t("billingRequests.fields.tenant")}
          value={query.tenantId ?? ""}
          onChange={(value) => updateFilter("tenantId", value)}
        />
        <Select
          native
          label={t("billingRequests.fields.type")}
          value={query.type ?? ""}
          options={[
            { value: "", label: t("billingRequests.filters.all") },
            ...requestTypes.map((value) => ({ value, label: t("billingRequests.type." + value) })),
          ]}
          onValueChange={(value) => updateFilter("type", value)}
        />
        <Select
          native
          label={t("billingRequests.fields.status")}
          value={query.status ?? ""}
          options={[
            { value: "", label: t("billingRequests.filters.all") },
            ...requestStatuses.map((value) => ({
              value,
              label: t("billingRequests.status." + value),
            })),
          ]}
          onValueChange={(value) => updateFilter("status", value)}
        />
      </form>
      {!parsed.success ? (
        <Alert tone="error">
          {t("operationsUI.invalid")}{" "}
          <Button variant="ghost" onClick={reset}>
            {t("commerce.reset")}
          </Button>
        </Alert>
      ) : requests.isPending ? (
        <Spinner label={t("shell.routeLoading")} />
      ) : requests.error ? (
        <Alert tone="error">
          {t("billingRequests.loadError")}{" "}
          <Button variant="ghost" onClick={() => void requests.refetch()}>
            {t("offerWorkspace.retry")}
          </Button>
        </Alert>
      ) : (
        <>
          {requests.data.truncated && <Alert tone="warn">{t("billingRequests.truncated")}</Alert>}
          <Registry
            name={t("billingRequests.title")}
            page={page}
            empty={t("billingRequests.empty")}
            reset={needle || query.status || query.type || query.tenantId ? reset : undefined}
            columns={[
              {
                key: "number",
                width: 138,
                mono: true,
                title: t("billingRequests.fields.number"),
                render: (row) => (
                  <>
                    <Link
                      to={"/billing-requests/" + row.id}
                      state={{ returnTo: "/billing-requests" + location.search }}
                    >
                      {row.number}
                    </Link>
                    <small>{date(row.createdAt)}</small>
                  </>
                ),
              },
              {
                key: "company",
                title: t("billingRequests.fields.tenant"),
                render: (row) => <Link to={"/tenants/" + row.tenantId}>{row.tenantName}</Link>,
              },
              {
                key: "type",
                width: 158,
                title: t("billingRequests.fields.type"),
                render: (row) => t("billingRequests.type." + row.type),
              },
              {
                key: "responsible",
                width: 110,
                title: t("operationsUI.responsible"),
                render: (row) => t("billingRequests.side." + row.responsibleSide),
              },
              {
                key: "latestEvent",
                width: "18%",
                title: t("billingRequests.fields.latestEvent"),
                render: (row) =>
                  row.latestEvent ? (
                    <>
                      {t("billingRequests.event." + row.latestEvent.kind)}
                      <small>
                        {date(row.latestEvent.createdAt)} · {time(row.latestEvent.createdAt)}
                      </small>
                    </>
                  ) : (
                    t("billingRequests.none")
                  ),
              },
              {
                key: "status",
                width: 155,
                title: t("billingRequests.fields.status"),
                render: (row) => (
                  <StatusChip
                    phase={BILLING_REQUEST_STATUS_TO_PHASE[row.status]}
                    label={t("billingRequests.status." + row.status)}
                  />
                ),
              },
            ]}
          />
        </>
      )}
    </section>
  );
}

function RequestDetail({ requestId, writable }: { requestId: string; writable: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { date, time } = useCommerceFormat();
  const timestamp = (value: string) =>
    date(value) + " · " + time(value) + " " + t("agreements.deal.msk");
  const returnTo = registryReturnTo("/billing-requests", useLocation().state);
  const client = useQueryClient();
  const [comment, setComment] = useState("");
  const [commentAttempt, setCommentAttempt] = useState<PlatformBillingRequestCommentDto | null>(
    null,
  );
  const [transitionAttempt, setTransitionAttempt] =
    useState<PlatformBillingRequestStatusMutationDto | null>(null);
  const [linkType, setLinkType] = useState<PlatformBillingRequestLinkDto["type"]>("offer");
  const [targetId, setTargetId] = useState("");
  const [linkSearch, setLinkSearch] = useState("");
  const [debouncedLinkSearch, setDebouncedLinkSearch] = useState("");
  const [selectedTarget, setSelectedTarget] = useState<BillingRequestLinkTarget | null>(null);
  const [linkAttempt, setLinkAttempt] = useState<PlatformBillingRequestLinkDto | null>(null);
  const [reviseAttempt, setReviseAttempt] = useState<{
    offerId: string;
    idempotencyKey: string;
  } | null>(null);
  const detailKey = [...listKey, requestId] as const;
  const detail = useQuery({ queryKey: detailKey, queryFn: () => getBillingRequest(requestId) });
  useEffect(() => {
    const normalized = linkSearch.trim().replace(/\s+/g, " ");
    if (!normalized) {
      setDebouncedLinkSearch("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedLinkSearch(normalized), 250);
    return () => window.clearTimeout(timer);
  }, [linkSearch]);
  const linkTargets = useQuery({
    queryKey: [
      "platform",
      "billing",
      "requests",
      requestId,
      "link-targets",
      linkType,
      debouncedLinkSearch,
    ],
    queryFn: ({ signal }) =>
      listBillingRequestLinkTargets(requestId, { type: linkType, q: debouncedLinkSearch }, signal),
    enabled: writable && debouncedLinkSearch.length > 0,
    staleTime: 60_000,
  });
  const linkTargetOptions = useMemo(() => {
    const candidates = linkTargets.data?.items ?? [];
    const targets = selectedTarget
      ? [selectedTarget, ...candidates.filter((candidate) => candidate.id !== selectedTarget.id)]
      : candidates;
    return targets.map((target) => ({ value: target.id, label: target.label }));
  }, [linkTargets.data?.items, selectedTarget]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: listKey }),
      client.invalidateQueries({ queryKey: detailKey }),
    ]);
  };
  const commentMutation = useMutation({
    mutationFn: (input: PlatformBillingRequestCommentDto) =>
      commentBillingRequest(requestId, input),
    onSuccess: async () => {
      setComment("");
      setCommentAttempt(null);
      await refresh();
    },
    onError: async (error) => {
      if (!retryable(error)) {
        setCommentAttempt(null);
        await refresh();
      }
    },
  });
  const transition = useMutation({
    mutationFn: (input: PlatformBillingRequestStatusMutationDto) =>
      transitionBillingRequest(requestId, input),
    onSuccess: async () => {
      setTransitionAttempt(null);
      await refresh();
    },
    onError: async (error) => {
      if (!retryable(error)) {
        setTransitionAttempt(null);
        await refresh();
      }
    },
  });
  const link = useMutation({
    mutationFn: (input: PlatformBillingRequestLinkDto) => linkBillingRequest(requestId, input),
    onSuccess: async () => {
      setTargetId("");
      setLinkSearch("");
      setDebouncedLinkSearch("");
      setSelectedTarget(null);
      setLinkAttempt(null);
      await refresh();
    },
    onError: async (error) => {
      if (!retryable(error)) {
        setLinkAttempt(null);
        await refresh();
      }
    },
  });
  const revise = useMutation({
    mutationFn: (attempt: { offerId: string; idempotencyKey: string }) =>
      reviseOffer(attempt.offerId, attempt.idempotencyKey),
    onSuccess: async (offer) => {
      setReviseAttempt(null);
      await refresh();
      void navigate(`/offers?selected=${offer.id}`);
    },
    onError: async (error) => {
      if (!retryable(error)) {
        setReviseAttempt(null);
        await refresh();
      }
    },
  });
  if (detail.isPending) return <Spinner label={t("shell.routeLoading")} />;
  if (detail.error) {
    const forbidden = detail.error instanceof ApiRequestError && detail.error.status === 403;
    return (
      <section className="catalog-page">
        <h1>{forbidden ? t("billingRequests.forbiddenTitle") : t("billingRequests.title")}</h1>
        <Alert tone="error">
          {forbidden ? t("billingRequests.forbiddenBody") : t("billingRequests.loadError")}
        </Alert>
      </section>
    );
  }
  const request = detail.data;
  if (!request) return null;
  const offerAction = request.offerAction;
  const retainedAction = commentAttempt
    ? "comment"
    : transitionAttempt
      ? "transition"
      : linkAttempt
        ? "link"
        : reviseAttempt
          ? "revise"
          : null;
  const actionPending =
    commentMutation.isPending || transition.isPending || link.isPending || revise.isPending;
  const submitComment = () => {
    if (retainedAction && retainedAction !== "comment") return;
    const attempt = commentAttempt ?? { message: comment, idempotencyKey: crypto.randomUUID() };
    setCommentAttempt(attempt);
    commentMutation.mutate(attempt);
  };
  const submitTransition = (status: PlatformBillingRequestStatusMutationDto["status"]) => {
    if (retainedAction && retainedAction !== "transition") return;
    const attempt =
      transitionAttempt?.status === status
        ? transitionAttempt
        : { status, idempotencyKey: crypto.randomUUID() };
    setTransitionAttempt(attempt);
    transition.mutate(attempt);
  };
  const submitLink = () => {
    if (retainedAction && retainedAction !== "link") return;
    const attempt = linkAttempt ?? {
      type: linkType,
      targetId,
      idempotencyKey: crypto.randomUUID(),
    };
    setLinkAttempt(attempt);
    link.mutate(attempt);
  };
  const submitRevision = (offerId: string) => {
    if (retainedAction && retainedAction !== "revise") return;
    const attempt = reviseAttempt ?? { offerId, idempotencyKey: crypto.randomUUID() };
    setReviseAttempt(attempt);
    revise.mutate(attempt);
  };
  return (
    <section className="commerce-record request-record">
      <RecordHeader
        title={request.number}
        back={{ to: returnTo, label: t("billingRequests.back") }}
        subtitle={<Link to={"/tenants/" + request.tenantId}>{request.tenantName}</Link>}
        status={
          <StatusChip
            phase={BILLING_REQUEST_STATUS_TO_PHASE[request.status]}
            label={t("billingRequests.status." + request.status)}
          />
        }
      />
      <div className="record-layout">
        <aside className="record-side" aria-label={t("billingRequests.actions")}>
          {writable ? (
            <>
              <section className="record-task">
                <span className="commerce-kicker">{t("billingRequests.actions")}</span>
                <h2>{t("operationsUI.documents")}</h2>
                {offerAction?.canCreateInvoice && !retainedAction ? (
                  <Link
                    className="commerce-primary"
                    to="/invoices/new"
                    state={{
                      sourceOfferId: offerAction.offerId,
                      sourceRequestId: request.id,
                    }}
                  >
                    {t("billingRequests.createInvoice")}
                  </Link>
                ) : null}
                {offerAction?.canRevise ? (
                  <Button
                    disabled={
                      actionPending ||
                      (retainedAction !== null && retainedAction !== "revise") ||
                      (revise.isError && !retryable(revise.error))
                    }
                    loading={revise.isPending}
                    onClick={() => submitRevision(offerAction.offerId)}
                  >
                    {t("billingRequests.reviseOffer")}
                  </Button>
                ) : null}
                {!retainedAction ? (
                  <Link
                    className={
                      offerAction?.canCreateInvoice || offerAction?.canRevise
                        ? "operation-secondary"
                        : "commerce-primary"
                    }
                    to={`/billing-requests/${request.id}/offers/new`}
                  >
                    {t("billingRequests.createOffer")}
                  </Link>
                ) : null}
                {!retainedAction ? (
                  <Link
                    className="operation-secondary"
                    to={`/billing-acts/new?tenantId=${encodeURIComponent(request.tenantId)}&requestId=${request.id}`}
                  >
                    {t("billingRequests.issueAct")}
                  </Link>
                ) : null}

                {request.allowedTransitions.length > 0 && (
                  <>
                    <h3>{t("operationsUI.changeStatus")}</h3>
                    {request.allowedTransitions.map((status) => (
                      <Button
                        key={status}
                        variant="secondary"
                        disabled={
                          actionPending ||
                          (retainedAction !== null &&
                            (retainedAction !== "transition" ||
                              transitionAttempt?.status !== status)) ||
                          (transition.isError && !retryable(transition.error))
                        }
                        onClick={() => submitTransition(status)}
                      >
                        {t(`billingRequests.status.${status}`)}
                      </Button>
                    ))}
                  </>
                )}
                {transition.error || revise.error ? (
                  <Alert tone="error">{t("billingRequests.actionError")}</Alert>
                ) : null}
              </section>
              <section className="request-form">
                <h2>{t("operationsUI.attach")}</h2>
                <div className="billing-request-link-form">
                  <Select
                    label={t("billingRequests.links.type")}
                    options={linkTypes.map((type) => ({
                      value: type,
                      label: t(`billingRequests.links.${type}`),
                    }))}
                    value={linkType}
                    disabled={retainedAction !== null}
                    onValueChange={(type) => {
                      setLinkType(type);
                      setTargetId("");
                      setLinkSearch("");
                      setDebouncedLinkSearch("");
                      setSelectedTarget(null);
                      setLinkAttempt(null);
                      link.reset();
                    }}
                  />
                  <Combobox
                    label={t("billingRequests.links.target")}
                    options={linkTargetOptions}
                    value={targetId}
                    placeholder={t("billingRequests.links.placeholder")}
                    searchPlaceholder={t("billingRequests.links.searchPlaceholder")}
                    emptyText={t("billingRequests.links.empty")}
                    loadingText={t("billingRequests.links.loading")}
                    loading={linkTargets.isFetching}
                    disabled={retainedAction !== null}
                    {...(linkTargets.error ? { error: t("billingRequests.links.loadError") } : {})}
                    onSearchChange={setLinkSearch}
                    onValueChange={(value) => {
                      setTargetId(value);
                      setSelectedTarget(
                        linkTargets.data?.items.find((candidate) => candidate.id === value) ?? null,
                      );
                      setLinkAttempt(null);
                      link.reset();
                    }}
                  />
                  <Button
                    variant="secondary"
                    disabled={
                      !targetId ||
                      actionPending ||
                      (retainedAction !== null && retainedAction !== "link") ||
                      (link.isError && !retryable(link.error))
                    }
                    onClick={submitLink}
                  >
                    {link.isError && retryable(link.error)
                      ? t("billingRequests.retry")
                      : t("billingRequests.links.add")}
                  </Button>
                  {link.error && <Alert tone="error">{t("billingRequests.actionError")}</Alert>}
                </div>
              </section>
            </>
          ) : (
            <Alert tone="info">{t("billingRequests.readOnly")}</Alert>
          )}
        </aside>
        <div className="record-main">
          <section>
            <h2>{t("operationsUI.description")}</h2>
            <p className="request-description">{request.description}</p>
            <Facts
              rows={[
                [t("billingRequests.fields.type"), t("billingRequests.type." + request.type)],
                [
                  t("billingRequests.fields.responsible"),
                  t("billingRequests.side." + request.responsibleSide),
                ],
                [t("operationsUI.created"), timestamp(request.createdAt)],
                ...(request.desiredAt
                  ? ([[t("operationsUI.desired"), timestamp(request.desiredAt)]] as const)
                  : []),
              ]}
            />
          </section>
          {request.type === "support" && <SupportTranscript requestId={request.id} />}
          <section aria-labelledby="request-links-title">
            <h2 id="request-links-title">{t("billingRequests.links.title")}</h2>
            {request.links.length ? (
              <ul className="request-relations">
                {request.links.map((item) => (
                  <li key={item.id}>
                    <span>{t("billingRequests.links." + item.type)}</span>
                    <Link className="commerce-link" to={item.targetHref}>
                      {item.targetLabel ?? t("billingRequests.links.unnamed")}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="document-note">{t("operationsUI.noLinks")}</p>
            )}
          </section>
          <section aria-labelledby="request-events-title">
            <h2 id="request-events-title">{t("billingRequests.history")}</h2>
            {writable && (
              <div
                className="billing-request-comment-form"
                role="group"
                aria-label={t("billingRequests.comment")}
              >
                <Textarea
                  rows={3}
                  maxLength={2000}
                  label={t("billingRequests.comment")}
                  value={comment}
                  disabled={retainedAction !== null}
                  onChange={(event) => {
                    setComment(event.target.value);
                    setCommentAttempt(null);
                    commentMutation.reset();
                  }}
                />
                <Button
                  variant="secondary"
                  disabled={
                    !comment.trim() ||
                    actionPending ||
                    (retainedAction !== null && retainedAction !== "comment") ||
                    (commentMutation.isError && !retryable(commentMutation.error))
                  }
                  loading={commentMutation.isPending}
                  onClick={submitComment}
                >
                  {commentMutation.isError && retryable(commentMutation.error)
                    ? t("billingRequests.retry")
                    : t("billingRequests.addComment")}
                </Button>
                {commentMutation.error && (
                  <Alert tone="error">{t("billingRequests.actionError")}</Alert>
                )}
              </div>
            )}
            <ol className="billing-request-events">
              {request.events.map((item) => (
                <li key={item.id}>
                  <strong>{t(`billingRequests.event.${item.kind}`)}</strong>
                  <span>
                    {t(`billingRequests.actor.${item.actorKind}`)} ·{" "}
                    <time dateTime={item.createdAt}>{timestamp(item.createdAt)}</time>
                  </span>
                  {item.fromStatus && item.toStatus && (
                    <span>
                      {t("billingRequests.status." + item.fromStatus)} →{" "}
                      {t("billingRequests.status." + item.toStatus)}
                    </span>
                  )}
                  {item.message ? <p>{item.message}</p> : null}
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </section>
  );
}

function retryable(error: unknown): boolean {
  return error instanceof ApiRequestError && (error.status === null || error.status >= 500);
}
