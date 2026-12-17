import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Alert,
  Badge,
  Button,
  DataTabs,
  Input,
  Select,
  SectionHeader,
  Spinner,
  StatusChip,
  type TableColumn,
  type TagPhase,
} from "@markiro/ui";

import { RegistryPager, RegistryTable } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { IS_PLATFORM_ONLY } from "../../server-profile.js";
import { ServerProfileNotice } from "../../components/ServerProfileNotice.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import { getDefaultDemoPlan, listCatalogVersions, type CatalogVersionDto } from "./api.js";
import { CatalogVersionPanel } from "./CatalogVersionPanel.js";
import { CatalogCreatePanel } from "./CatalogCreatePanel.js";
import { CatalogDrawer } from "./CatalogDrawer.js";
import { OfflineGrantPoliciesPanel } from "./OfflineGrantPoliciesPanel.js";

type CatalogKind = CatalogVersionDto["kind"];

const CATALOG_PAGE_SIZE = 50;

export const CATALOG_STATUS_TO_PHASE = {
  draft: "draft",
  published: "active",
  retired: "retired",
} as const satisfies Record<string, TagPhase>;

export function CatalogPage() {
  const { t, i18n } = useTranslation();
  const { money } = useCommerceFormat();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"" | CatalogVersionDto["status"]>("");
  const nameOf = (item: CatalogVersionDto) =>
    i18n.language.startsWith("en") ? item.nameEn : item.nameRu;
  const principal = usePlatformPrincipal();
  const [activeKind, setActiveKind] = useState<CatalogKind>("plan");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [policiesOpen, setPoliciesOpen] = useState(false);
  const [drawerDirty, setDrawerDirty] = useState(false);
  const pageGuard = useNavigationGuard(drawerDirty, false);
  const catalog = useQuery({
    queryKey: ["platform", "catalog"],
    queryFn: listCatalogVersions,
  });
  const defaultDemo = useQuery({
    queryKey: ["platform", "settings", "demo-plan"],
    queryFn: getDefaultDemoPlan,
  });
  const items = catalog.data?.items ?? [];
  const term = search.trim().toLowerCase();
  const visibleItems = useMemo(
    () =>
      items.filter(
        (item) =>
          item.kind === activeKind &&
          (!status || item.status === status) &&
          (!term ||
            [item.nameRu, item.nameEn, item.catalogItemCode].some((value) =>
              value.toLowerCase().includes(term),
            )),
      ),
    [items, activeKind, status, term],
  );
  function reset() {
    setPage(1);
    setSearch("");
    setStatus("");
  }
  const pageCount = Math.max(1, Math.ceil(visibleItems.length / CATALOG_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pagedItems = visibleItems.slice(
    (currentPage - 1) * CATALOG_PAGE_SIZE,
    currentPage * CATALOG_PAGE_SIZE,
  );
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const isSupport = principal.role === "support";

  const openVersion = (item: CatalogVersionDto) => {
    pageGuard.requestProtectedAction(() => {
      setCreating(false);
      setPoliciesOpen(false);
      setDrawerDirty(false);
      setSelectedId(item.id);
    });
  };
  const columns: TableColumn<CatalogVersionDto>[] = [
    {
      key: "company",
      title: t("catalog.columns.name"),
      render: (item) => (
        <>
          <button
            type="button"
            className="registry-trigger"
            aria-label={t("catalog.openVersion", { name: nameOf(item), version: item.version })}
            onClick={() => openVersion(item)}
          >
            {nameOf(item)}
          </button>
          <small>{item.catalogItemCode}</small>
          {item.offlineAvailable && <Badge tone="teal">{t("catalog.offline.badge")}</Badge>}
          {item.id === defaultDemo.data?.catalogVersionId && item.status === "published" && (
            <small>{t("catalog.registry.demo")}</small>
          )}
        </>
      ),
    },
    {
      key: "version",
      width: 92,
      title: t("catalog.columns.version"),
      mono: true,
      render: (item) => item.version,
    },
    {
      key: "unit",
      width: "17%",
      title: t(activeKind === "service" ? "catalog.monthlyService.type" : "catalog.form.period"),
      render: (item) =>
        item.kind === "service" ? (
          item.billingMode === "recurring" ? (
            <>
              {t("catalog.monthlyService.recurring")}
              <small>{t("servicePeriods.minutes", { count: item.service.includedMinutes })}</small>
            </>
          ) : (
            t("catalog.monthlyService.oneTime")
          )
        ) : item.billingPeriod ? (
          t("catalog.units." + item.billingPeriod)
        ) : (
          "—"
        ),
    },
    ...(isSupport
      ? []
      : [
          {
            key: "total",
            width: 132,
            title: t("catalog.columns.price"),
            align: "right" as const,
            mono: true,
            render: (item: CatalogVersionDto) => (item.unitPrice ? money(item.unitPrice) : "—"),
          },
        ]),
    {
      key: "status",
      width: 176,
      title: t("catalog.columns.status"),
      render: (item) => (
        <StatusChip
          phase={CATALOG_STATUS_TO_PHASE[item.status]}
          label={t("catalog.status." + item.status)}
        />
      ),
    },
  ];

  if (catalog.isPending || defaultDemo.isPending) {
    return (
      <section className="registry-page catalog-registry">
        <SectionHeader title={t("catalog.title")} description={t("catalog.description")} />
        <div className="catalog-state" role="status">
          <Spinner label={t("catalog.loading")} />
          <span>{t("catalog.loading")}</span>
        </div>
      </section>
    );
  }

  if (catalog.error || defaultDemo.error) {
    return (
      <section className="registry-page catalog-registry">
        <SectionHeader title={t("catalog.title")} description={t("catalog.description")} />
        <Alert tone="error">
          {t("catalog.loadError")}{" "}
          <Button
            variant="ghost"
            onClick={() => {
              void catalog.refetch();
              void defaultDemo.refetch();
            }}
          >
            {t("offerWorkspace.retry")}
          </Button>
        </Alert>
      </section>
    );
  }

  const tabs: Array<{ kind: CatalogKind; label: string }> = [
    { kind: "plan", label: t("catalog.tabs.plan") },
    { kind: "addon", label: t("catalog.tabs.addon") },
    { kind: "service", label: t("catalog.tabs.service") },
  ];

  return (
    <section className="registry-page catalog-registry">
      <SectionHeader
        title={t("catalog.title")}
        description={t("catalog.description")}
        actionsLabel={t("catalog.actionsLabel")}
        actions={
          <>
            {IS_PLATFORM_ONLY ? null : (
              <Button
                variant="secondary"
                onClick={() =>
                  pageGuard.requestProtectedAction(() => {
                    setSelectedId(null);
                    setCreating(false);
                    setDrawerDirty(false);
                    setPoliciesOpen(true);
                  })
                }
              >
                {t("catalog.offlinePolicies.open")}
              </Button>
            )}
            {principal.capabilities.includes("catalog.write") ? (
              <Button
                onClick={() =>
                  pageGuard.requestProtectedAction(() => {
                    setSelectedId(null);
                    setPoliciesOpen(false);
                    setDrawerDirty(false);
                    setCreating(true);
                  })
                }
              >
                {t("catalog.create")}
              </Button>
            ) : null}
          </>
        }
      />
      <section className="catalog-list" aria-label={t("catalog.registryTitle")}>
        <DataTabs<CatalogKind>
          className="catalog-data-tabs"
          label={t("catalog.groupLabel")}
          activeId={activeKind}
          items={tabs.map((tab) => ({
            id: tab.kind,
            label: tab.label,
            count: items.filter((item) => item.kind === tab.kind).length,
          }))}
          onChange={(id) =>
            pageGuard.requestProtectedAction(() => {
              setActiveKind(id);
              reset();
              setCreating(false);
              setDrawerDirty(false);
              setSelectedId(null);
            })
          }
        />
        <div className="registry-filters" role="group" aria-label={t("catalog.groupLabel")}>
          <Input
            type="search"
            label={t("catalog.registry.search")}
            placeholder={t("catalog.registry.placeholder")}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <Select
            label={t("catalog.registry.status")}
            options={[
              { value: "", label: t("catalog.registry.all") },
              ...(["draft", "published", "retired"] as const).map((value) => ({
                value,
                label: t("catalog.status." + value),
              })),
            ]}
            value={status}
            onValueChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
          />
        </div>
        <div className="registry-body">
          {pagedItems.length ? (
            <>
              <RegistryTable
                name={t("catalog.registryTitle")}
                scrollLabel={t("catalog.title")}
                columns={columns}
                rows={pagedItems}
                onRowClick={openVersion}
              />
              <RegistryPager
                section="catalog"
                page={currentPage}
                pages={pageCount}
                onChange={setPage}
                summary={t("catalog.registry.range", {
                  start: (currentPage - 1) * CATALOG_PAGE_SIZE + 1,
                  end: (currentPage - 1) * CATALOG_PAGE_SIZE + pagedItems.length,
                  total: visibleItems.length,
                })}
              />
            </>
          ) : (
            <div role="status" className="registry-empty">
              {term || status ? (
                <>
                  <p>{t("commerce.noResults")}</p>
                  <Button variant="secondary" onClick={reset}>
                    {t("commerce.reset")}
                  </Button>
                </>
              ) : (
                t("catalog.empty")
              )}
            </div>
          )}
        </div>
      </section>
      <ServerProfileNotice kind="grants" />
      {selected ? (
        <CatalogDrawer
          title={t("catalog.panelLabel", { version: selected.version, name: nameOf(selected) })}
          dirty={drawerDirty}
          busy={false}
          closeLabel={t("catalog.closePanel")}
          onClose={() => {
            setSelectedId(null);
            setDrawerDirty(false);
          }}
        >
          <CatalogVersionPanel
            key={selected.id}
            item={selected}
            canWrite={principal.capabilities.includes("catalog.write")}
            isSupport={isSupport}
            defaultDemoId={defaultDemo.data?.catalogVersionId ?? null}
            onClose={() => setSelectedId(null)}
            onVersionCreated={(created) => setSelectedId(created.id)}
            onDirtyChange={setDrawerDirty}
          />
        </CatalogDrawer>
      ) : null}
      {creating ? (
        <CatalogDrawer
          title={t("catalog.createTitle")}
          description={t("catalog.tabs." + activeKind)}
          dirty={drawerDirty}
          busy={false}
          closeLabel={t("catalog.close")}
          onClose={() => {
            setCreating(false);
            setDrawerDirty(false);
          }}
        >
          <CatalogCreatePanel
            kind={activeKind}
            onClose={() => setCreating(false)}
            onCreated={(created) => setSelectedId(created.id)}
            onDirtyChange={setDrawerDirty}
          />
        </CatalogDrawer>
      ) : null}
      {!IS_PLATFORM_ONLY && policiesOpen ? (
        <CatalogDrawer
          title={t("catalog.offlinePolicies.title")}
          dirty={drawerDirty}
          busy={false}
          closeLabel={t("catalog.offlinePolicies.close")}
          onClose={() => {
            setPoliciesOpen(false);
            setDrawerDirty(false);
          }}
        >
          <OfflineGrantPoliciesPanel
            canWrite={principal.capabilities.includes("catalog.write")}
            canActivate={principal.capabilities.includes("offlineGrants.activate")}
            currentUserId={principal.userId}
            onDirtyChange={setDrawerDirty}
          />
        </CatalogDrawer>
      ) : null}
    </section>
  );
}
