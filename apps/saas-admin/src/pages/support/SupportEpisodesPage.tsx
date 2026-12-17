import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";
import { z } from "zod";
import { Alert, Button, Input, SectionHeader, Select, UiSymbol } from "@markiro/ui";
import { platformTenantIdSchema, platformUuidSchema } from "@markiro/platform-contracts";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import { RegistryTable } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { TenantFilter } from "../tenants/TenantFilter.js";
import { accessDenied, SyncChip, syncStatus } from "./SupportHistory.js";
import { listSupportEpisodes } from "./api.js";

const syncStates = ["healthy", "pending", "error", "review"] as const;
// Keep the server page on return without persisting message text or search terms.
const pageSchema = z.object({
  tenant: z.union([platformTenantIdSchema, z.literal("")]),
  manual: z.boolean(),
  cursors: z.array(platformUuidSchema),
  state: z.enum(["", ...syncStates]),
});
type Page = z.infer<typeof pageSchema>;
const first: Page = { tenant: "", manual: false, cursors: [], state: "" };

export function SupportEpisodesPage() {
  const principal = usePlatformPrincipal();
  if (!principal.capabilities.includes("billing.read")) return <SupportDenied />;
  return <Conversations key={principal.userId} userId={principal.userId} />;
}

function SupportDenied() {
  const { t } = useTranslation();
  return (
    <section className="registry-page">
      <SectionHeader title={t("support.title")} />
      <Alert tone="error">{t("support.forbidden")}</Alert>
    </section>
  );
}

function Conversations({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const { date, time } = useCommerceFormat();
  const client = useQueryClient();
  const navigate = useNavigate();
  const page = pageSchema.safeParse(useLocation().state).data ?? first;
  const { tenant, manual, cursors, state } = page;
  const cursor = cursors.at(-1);
  const [search, setSearch] = useState("");
  const [tenantId, setTenantId] = useState(tenant);
  const update = (patch: Partial<Page>) =>
    void navigate("/support", { replace: true, state: { ...page, ...patch } });
  function reset() {
    setSearch("");
    setTenantId("");
    update(first);
  }
  const query = useQuery({
    queryKey: ["platform", "support", userId, "list", tenant, cursor],
    queryFn: () => listSupportEpisodes(cursor, tenant || undefined),
    retry: false,
    gcTime: 0,
  });
  useEffect(
    () => () => {
      const queryKey = ["platform", "support", userId, "list"];
      void client.cancelQueries({ queryKey });
      client.removeQueries({ queryKey });
    },
    [client, userId],
  );
  if (accessDenied(query.error)) return <SupportDenied />;
  const next = query.data?.nextCursor;
  const needle = search.trim().toLowerCase();
  const filtered = Boolean(needle || state || tenant);
  const rows = (query.data?.items ?? []).filter(
    (row) =>
      (!state || syncStatus(row.sync) === state) &&
      (!needle ||
        [row.id, row.request?.number, row.proposal?.title ?? t("support.question")].some((value) =>
          value?.toLowerCase().includes(needle),
        )),
  );
  return (
    <section className="registry-page support-registry">
      <SectionHeader
        title={t("support.title")}
        description={t("support.description")}
        actions={
          <Button
            variant="secondary"
            disabled={query.isFetching}
            aria-busy={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <span className="support-refresh">
              <UiSymbol name="sync" />
              {t("support.refresh")}
            </span>
          </Button>
        }
      />
      <div className="registry-filters" role="group" aria-label={t("support.filters")}>
        <Input
          type="search"
          label={t("support.search")}
          placeholder={t("support.searchHint")}
          value={search}
          maxLength={200}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="support-tenant">
          {manual ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const id = tenantId.trim();
                setTenantId(id);
                update({ tenant: id, cursors: [] });
              }}
            >
              <Input
                label={t("support.tenant")}
                maxLength={128}
                value={tenantId}
                onChange={(event) => setTenantId(event.target.value)}
              />
              <Button type="submit" variant="secondary">
                {t("support.filter")}
              </Button>
            </form>
          ) : (
            <TenantFilter
              label={t("billingRequests.fields.tenant")}
              value={tenant}
              onChange={(value) => {
                setTenantId(value);
                update({ tenant: value, cursors: [] });
              }}
            />
          )}
          <Button
            variant="plain"
            aria-label={t(manual ? "support.byName" : "support.byId")}
            title={t(manual ? "support.byName" : "support.byId")}
            onClick={() => {
              setTenantId(tenant);
              update({ manual: !manual });
            }}
          >
            {t(manual ? "support.list" : "support.id")}
          </Button>
        </div>
        <Select
          label={t("support.syncTitle")}
          value={state}
          onValueChange={(value) => update({ state: value })}
          options={[
            { value: "", label: t("support.all") },
            ...syncStates.map((value) => ({ value, label: t("support.sync." + value) })),
          ]}
        />
      </div>
      <section className="registry-body" aria-labelledby="support-list-title">
        <header className="support-heading">
          <h2 id="support-list-title">{t("support.dialogs")}</h2>
          {filtered ? (
            <Button variant="ghost" size="compact" onClick={reset}>
              {t("commerce.reset")}
            </Button>
          ) : (
            <span className="support-muted">{t("support.timezone")}</span>
          )}
        </header>
        <PanelState
          loading={query.isPending}
          loadingText={t("support.listLoading")}
          error={query.error}
          empty={false}
          onRetry={() => void query.refetch()}
        >
          {rows.length ? (
            <RegistryTable
              name={t("support.dialogs")}
              rows={rows}
              columns={[
                {
                  key: "company",
                  title: t("support.subject"),
                  wrapTitle: true,
                  render: (row) => (
                    <>
                      <Link
                        aria-describedby={"episode-" + row.id}
                        to={"/support/" + row.id}
                        state={page}
                      >
                        {row.proposal?.title ?? t("support.question")}
                      </Link>
                      <small id={"episode-" + row.id} title={row.id}>
                        ID · {row.id.slice(-8)}
                      </small>
                    </>
                  ),
                },
                {
                  key: "request",
                  title: t("support.request"),
                  wrapTitle: true,
                  render: (row) =>
                    row.request ? (
                      <>
                        <Link to={"/billing-requests/" + row.request.id}>{row.request.number}</Link>
                        <small>{t("billingRequests.status." + row.request.status)}</small>
                      </>
                    ) : (
                      <span className="support-muted">{t("support.unlinked")}</span>
                    ),
                },
                {
                  key: "decision",
                  title: t("support.decision"),
                  wrapTitle: true,
                  render: (row) =>
                    row.proposal ? t("support.proposal." + row.proposal.state) : "—",
                },
                {
                  key: "synced",
                  title: t("support.lastSync"),
                  wrapTitle: true,
                  render: (row) =>
                    row.sync.lastSyncedAt ? (
                      <time dateTime={row.sync.lastSyncedAt}>
                        {date(row.sync.lastSyncedAt)}
                        <small>{time(row.sync.lastSyncedAt)}</small>
                      </time>
                    ) : (
                      "—"
                    ),
                },
                {
                  key: "status",
                  title: t("support.status"),
                  wrapTitle: true,
                  render: (row) => <SyncChip sync={row.sync} />,
                },
              ]}
            />
          ) : (
            <div role="status" className="registry-empty">
              {t(
                needle || state
                  ? "support.noMatch"
                  : tenant
                    ? "support.emptyTenant"
                    : "support.empty",
              )}
            </div>
          )}
        </PanelState>
        <footer className="registry-footer">
          <span aria-live="polite">
            {query.isSuccess &&
              t("support.shown", { count: rows.length, total: query.data.items.length })}
          </span>
          {(cursors.length > 0 || next) && (
            <nav aria-label={t("support.pagination")}>
              <Button
                variant="ghost"
                disabled={!cursors.length || query.isFetching}
                aria-label={t("support.previous")}
                onClick={() => update({ cursors: cursors.slice(0, -1) })}
              >
                {t("commerce.previous")}
              </Button>
              <span>{t("support.page", { page: cursors.length + 1 })}</span>
              <Button
                variant="ghost"
                aria-label={t("support.more")}
                disabled={!next || query.isFetching}
                onClick={() => {
                  if (next) update({ cursors: [...cursors, next] });
                }}
              >
                {t("commerce.next")} <span aria-hidden="true">→</span>
              </Button>
            </nav>
          )}
        </footer>
      </section>
    </section>
  );
}
