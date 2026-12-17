import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useSearchParams } from "react-router";

import {
  Alert,
  Button,
  EmptyState,
  Input,
  SectionHeader,
  Select,
  Spinner,
  StatusChip,
  type SelectOption,
  type TableColumn,
  type TagPhase,
} from "@markiro/ui";

import { platformTenantContracts } from "@markiro/platform-contracts";
import { RegistryTable, RegistryPager } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { IS_PLATFORM_ONLY } from "../../server-profile.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { listTenants, type TenantListItem, type TenantSubscriptionStatus } from "./api.js";

type StatusFilter = "all" | TenantSubscriptionStatus;

/**
 * `superseded` и `cancelled` были одинаково серыми (`neutral`), хотя оба —
 * вывод из оборота человеком/системой: обе получают `retired`. `unmanaged`
 * был жёлтым наравне с `pending_activation`, хотя это не ожидание активации,
 * а отсутствие управляемой подписки — `none`.
 */
export const SUBSCRIPTION_STATUS_TO_PHASE = {
  pending_activation: "planned",
  scheduled: "planned",
  trial: "active",
  active: "active",
  expired: "retired",
  superseded: "retired",
  cancelled: "retired",
  unmanaged: "none",
} as const satisfies Record<TenantSubscriptionStatus, TagPhase>;

export function TenantsPage() {
  const { t, i18n } = useTranslation();
  const principal = usePlatformPrincipal();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const search = params.get("search") ?? "";
  const { money, date } = useCommerceFormat();
  const parsed = platformTenantContracts.list.query.safeParse({
    page: params.get("page") ?? 1,
    status: params.get("status") ?? undefined,
  });
  const {
    page,
    limit,
    status: filter,
  } = parsed.success ? parsed.data : { page: 1, limit: 50, status: undefined };
  const status: StatusFilter = filter ?? "all";
  function change(key: "search" | "status" | "page", value: string) {
    const next = new URLSearchParams(params);
    if (key === "status") next.delete("page");
    if (value) next.set(key, value);
    else next.delete(key);
    // Commit URL-controlled inputs before the next keystroke or page change.
    setParams(next, { replace: key === "search", flushSync: true });
  }
  const tenants = useQuery({
    enabled: parsed.success,
    queryKey: ["platform", "tenants", page, status],
    queryFn: () => listTenants({ page, limit, ...(status === "all" ? {} : { status }) }),
  });
  const normalizedSearch = search.trim().toLocaleLowerCase(i18n.resolvedLanguage ?? "ru");
  const visibleItems = useMemo(
    () =>
      (tenants.data?.items ?? []).filter((item) => {
        if (!normalizedSearch) return true;
        return `${item.name} ${item.slug}`
          .toLocaleLowerCase(i18n.resolvedLanguage ?? "ru")
          .includes(normalizedSearch);
      }),
    [i18n.resolvedLanguage, normalizedSearch, tenants.data?.items],
  );
  const canCreate =
    principal.role !== "accountant" && principal.capabilities.includes("tenants.write");
  const financialVisible = principal.role !== "support";
  const language = i18n.resolvedLanguage?.startsWith("en") ? "en" : "ru";
  const columns: TableColumn<TenantListItem>[] = [
    {
      key: "number",
      title: t("tenants.columns.tenant"),
      render: (item) => (
        <>
          <Link to={`/tenants/${item.id}`} state={{ returnTo: "/tenants" + location.search }}>
            <span>{item.name}</span>
          </Link>
          <small>
            {item.slug}
            {item.cabinetAccess === "none" && (
              <>
                {" "}
                · <span>{t("tenants.cabinet.none")}</span>
              </>
            )}
          </small>
        </>
      ),
    },
    {
      key: "plan",
      title: t("tenants.columns.plan"),
      render: (item) => {
        const plan = item.subscription?.planVersion;
        if (!plan?.id || !plan.version) return t("tenants.noPlan");
        const name = language === "en" ? plan.nameEn : plan.nameRu;
        return (
          <>
            <span>{name ?? t("tenants.unknownPlan")}</span>
            <small>{t("tenants.version", { version: plan.version })}</small>
          </>
        );
      },
    },
    {
      key: "date",
      width: 115,
      title: t("tenants.columns.endsAt"),
      mono: true,
      render: (item) => (item.subscription?.endsAt ? date(item.subscription.endsAt) : "—"),
    },
    ...(financialVisible
      ? [
          {
            key: "total",
            width: 138,
            title: t("tenants.columns.price"),
            align: "right" as const,
            mono: true,
            render: (item: TenantListItem) => {
              const price = item.subscription?.planVersion.unitPrice;
              return price ? money(price) : "—";
            },
          },
        ]
      : []),
    {
      key: "status",
      width: 173,
      title: t("tenants.columns.status"),
      render: (item) => (
        <StatusChip
          phase={SUBSCRIPTION_STATUS_TO_PHASE[item.subscriptionStatus]}
          label={t(`tenants.status.${item.subscriptionStatus}`)}
        />
      ),
    },
  ];
  const statusOptions: SelectOption<StatusFilter>[] = [
    { value: "all", label: t("tenants.filters.all") },
    ...(
      [
        "pending_activation",
        "trial",
        "active",
        "scheduled",
        "expired",
        "superseded",
        "cancelled",
        "unmanaged",
      ] as const
    ).map((value) => ({ value, label: t(`tenants.status.${value}`) })),
  ];
  const pageCount = Math.max(1, Math.ceil((tenants.data?.total ?? 0) / limit));

  const canOnboard = status === "all" && tenants.data?.total === 0;
  return (
    <section className="registry-page tenants-registry">
      <SectionHeader
        title={t("tenants.title")}
        description={t("tenants.description")}
        actionsLabel={t("tenants.actions")}
        actions={
          canCreate ? (
            <Link className="commerce-primary" to="/tenants/new">
              {t("tenants.create")}
            </Link>
          ) : undefined
        }
      />
      <div>
        <div className="registry-filters" role="group" aria-label={t("tenants.filters.label")}>
          <Input
            label={t("tenants.filters.search")}
            value={search}
            placeholder={t("tenants.filters.placeholder")}
            onChange={(event) => change("search", event.target.value)}
          />
          <Select
            label={t("tenants.filters.status")}
            options={statusOptions}
            value={status}
            onValueChange={(value) => change("status", value === "all" ? "" : value)}
          />
        </div>
        <p className="document-note tenant-scope">
          <span>{t("tenants.filters.pageScope")}</span>
          <span>{t("tenants.registryEyebrow")}</span>
        </p>
      </div>
      <section
        className="registry-body"
        aria-label={t("tenants.registry")}
        aria-busy={tenants.isFetching}
      >
        {!parsed.success ? (
          <Alert tone="error">
            {t("operationsUI.invalid")}{" "}
            <Button variant="ghost" onClick={() => setParams({})}>
              {t("commerce.reset")}
            </Button>
          </Alert>
        ) : tenants.isPending ? (
          <div className="tenant-list-state" role="status">
            <Spinner label={t("tenants.loading")} />
          </div>
        ) : tenants.error ? (
          <Alert tone="error">
            {t("tenants.loadError")}{" "}
            <Button variant="ghost" onClick={() => void tenants.refetch()}>
              {t("offerWorkspace.retry")}
            </Button>
          </Alert>
        ) : (
          <>
            {tenants.data.items.length === 0 && tenants.data.total === 0 ? (
              <EmptyState
                title={t(canOnboard ? "tenants.empty.title" : "tenants.filteredEmpty.title")}
                hint={t(
                  !canOnboard
                    ? "tenants.filteredEmpty.hint"
                    : !canCreate
                      ? "tenants.empty.readOnly"
                      : IS_PLATFORM_ONLY
                        ? "tenants.empty.offline"
                        : "tenants.empty.hint",
                )}
              />
            ) : visibleItems.length === 0 ? (
              <div role="status" className="registry-empty">
                <p>{t("tenants.noMatchesOnPage")}</p>
                <Button variant="secondary" onClick={() => setParams({})}>
                  {t("commerce.reset")}
                </Button>
              </div>
            ) : (
              <RegistryTable
                name={t("tenants.registry")}
                scrollLabel={t("tenants.tableRegion")}
                columns={columns}
                rows={visibleItems}
              />
            )}

            <RegistryPager
              section="tenants"
              page={page}
              pages={pageCount}
              onChange={(n) => change("page", n === 1 ? "" : String(n))}
              summary={t("tenants.filters.result", {
                count: visibleItems.length,
                pageCount: tenants.data.items.length,
                total: tenants.data.total,
              })}
            />
          </>
        )}
      </section>
    </section>
  );
}
