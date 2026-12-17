import {
  Alert,
  Button,
  Input,
  Select,
  SectionHeader,
  Spinner,
  type TableColumn,
} from "@markiro/ui";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { RegistryTable } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { TenantFilter, useTenantFilterPage } from "../tenants/TenantFilter.js";
import { listServicePeriods, type ServicePeriodList } from "./api.js";
import { ServicePeriodDrawer, PeriodStatus } from "./ServicePeriodDrawer.js";

type Row = ServicePeriodList["items"][number];

export function ServicePeriodsPage() {
  const { t, i18n } = useTranslation();
  const { date } = useCommerceFormat();
  const principal = usePlatformPrincipal();
  const [state, setState] = useState<"" | Row["state"]>("");
  const [tenant, setTenant] = useState<{ id: string; name: string } | null>(null);
  const tenantId = tenant?.id ?? "";
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Row | null>(null);
  const filters = { ...(state ? { state } : {}), ...(tenantId ? { tenantId } : {}), limit: 50 };
  const periods = useInfiniteQuery({
    queryKey: ["platform", "service-periods", filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listServicePeriods({ ...filters, ...(pageParam ? { cursor: pageParam } : {}) }),
    getNextPageParam: (page) => page.nextCursor,
  });
  // Periods only include tenant IDs. Reuse the filter directory without a detail request per row.
  const directory = useTenantFilterPage(1);
  const names = new Map(directory.data?.items.map((tenant) => [tenant.id, tenant.name]));
  const tenantName = (id: string) => names.get(id) ?? (tenant?.id === id ? tenant.name : id);
  const rows = periods.data?.pages.flatMap((page) => page.items) ?? [];
  const needle = search.trim().toLowerCase();
  const visible = needle
    ? rows.filter((row) =>
        [row.nameRu, row.nameEn, tenantName(row.tenantId), row.tenantId].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      )
    : rows;
  const filtered = !!(needle || tenantId || state);
  const reset = () => {
    setSearch("");
    setTenant(null);
    setState("");
  };
  const columns: TableColumn<Row>[] = [
    {
      key: "company",
      title: t("servicePeriods.columns.name"),
      render: (row) => (
        <div id={"service-" + row.id}>
          <strong>{i18n.language.startsWith("ru") ? row.nameRu : row.nameEn}</strong>
          <small>{tenantName(row.tenantId)}</small>
        </div>
      ),
    },
    {
      key: "period",
      width: 126,
      title: t("servicePeriods.columns.period"),
      mono: true,
      render: (row) => (
        <span id={"period-" + row.id}>
          {date(row.startsAt)} — {date(row.endsAt)}
        </span>
      ),
    },
    {
      key: "balance",
      width: 136,
      title: t("servicePeriods.columns.balance"),
      mono: true,
      align: "right",
      render: ({ balance }) => (
        <>
          {balance.consumed} / {balance.included + balance.externallyApproved}
        </>
      ),
    },
    {
      key: "remaining",
      width: 114,
      title: t("servicePeriods.remaining"),
      mono: true,
      align: "right",
      render: (row) => (
        <strong>{t("servicePeriods.minutes", { count: row.balance.remaining })}</strong>
      ),
    },
    {
      key: "state",
      width: 150,
      title: t("servicePeriods.columns.state"),
      render: (row) => <PeriodStatus state={row.state} />,
    },
    {
      key: "actions",
      width: 124,
      title: t("servicePeriods.columns.actions"),
      align: "right",
      render: (row) => (
        <Button
          variant="ghost"
          aria-describedby={"service-" + row.id + " period-" + row.id}
          onClick={() => setSelected(row)}
        >
          {t("servicePeriods.open")} <span aria-hidden="true">→</span>
        </Button>
      ),
    },
  ];
  return (
    <section className="registry-page periods-registry">
      <SectionHeader
        title={t("servicePeriods.title")}
        description={t("servicePeriods.description")}
      />
      <div className="registry-filters" role="group" aria-label={t("servicePeriods.filters")}>
        <Input
          type="search"
          label={t("tenants.filters.search")}
          value={search}
          placeholder={t("servicePeriods.search")}
          onChange={(event) => setSearch(event.target.value)}
        />
        <TenantFilter
          label={t("billingRequests.fields.tenant")}
          value={tenantId}
          onChange={(id, name) => setTenant(id ? { id, name } : null)}
        />
        <Select
          label={t("servicePeriods.stateFilter")}
          value={state}
          onValueChange={setState}
          options={[
            { value: "", label: t("servicePeriods.allStates") },
            { value: "active", label: t("servicePeriods.state.active") },
            { value: "upcoming", label: t("servicePeriods.state.upcoming") },
            { value: "expired", label: t("servicePeriods.state.expired") },
          ]}
        />
      </div>
      <div className="registry-body" aria-busy={periods.isFetching}>
        {periods.isPending ? (
          <div className="catalog-state" role="status">
            <Spinner label={t("servicePeriods.loading")} />
          </div>
        ) : null}
        {periods.isError ? (
          <Alert tone="error">
            {t("servicePeriods.loadError")}{" "}
            <Button
              variant="ghost"
              onClick={() =>
                void (periods.isFetchNextPageError ? periods.fetchNextPage() : periods.refetch())
              }
            >
              {t("offerWorkspace.retry")}
            </Button>
          </Alert>
        ) : null}
        {periods.data ? (
          <>
            {periods.hasNextPage && <p className="document-note">{t("servicePeriods.partial")}</p>}
            {visible.length ? (
              <RegistryTable
                name={t("servicePeriods.title")}
                columns={columns}
                rows={visible}
                onRowClick={setSelected}
              />
            ) : (
              <div role="status" className="registry-empty">
                {filtered ? (
                  <>
                    <p>{t("commerce.noResults")}</p>
                    <Button variant="secondary" onClick={reset}>
                      {t("commerce.reset")}
                    </Button>
                  </>
                ) : (
                  t("servicePeriods.empty")
                )}
              </div>
            )}
            <footer className="registry-footer">
              <span aria-live="polite">
                {t("servicePeriods.count", { visible: visible.length, total: rows.length })}
              </span>
              {periods.hasNextPage && !periods.isError ? (
                <Button
                  variant="secondary"
                  disabled={periods.isFetching}
                  loading={periods.isFetchingNextPage}
                  onClick={() => void periods.fetchNextPage()}
                >
                  {t("servicePeriods.more")}
                </Button>
              ) : null}
            </footer>
          </>
        ) : null}
      </div>
      {selected ? (
        <ServicePeriodDrawer
          key={selected.id}
          periodId={selected.id}
          tenantName={tenantName(selected.tenantId)}
          canWriteUsage={principal.capabilities.includes("services.write")}
          canApprove={principal.capabilities.includes("billing.write")}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </section>
  );
}
