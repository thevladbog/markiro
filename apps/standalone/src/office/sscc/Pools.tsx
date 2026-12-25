import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Alert, Button, Card, Input, Select, type TableColumn } from "@markiro/ui";
import type { OfficeShift } from "../../host/protocol.js";
import type { PoolDetail } from "../../host/pools.js";
import { poolOrderText } from "../../lib/pool-policy.js";
import { formTimeZone } from "../forms/render-form.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { LoadError, PageLoading } from "../page-state.js";
import { PagedTable } from "../paging/PagedTable.js";
import { searchableSelect } from "../select-search.js";
import { PoolIssueDrawer } from "./PoolIssueDrawer.js";
import { PoolCard } from "./PoolCard.js";
import {
  compatible,
  ownerName,
  poolName,
  requiredBoxes,
  type Pool,
  type Registry,
} from "./pool-model.js";
import "./pools.css";

export function Pools({ shift = null }: { shift?: OfficeShift | null }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<{ id: string; receipt: boolean } | null>(null);
  const [owner, setOwner] = useState("");
  const [scope, setScope] = useState("");
  const [stock, setStock] = useState("");
  const [search, setSearch] = useState("");
  const list = useOfficeQuery(officeKeys.pools, (api, token) => api.listPools(token), {
    refetchInterval: () => (detail || creating ? false : 15000),
  });
  const shifts = useOfficeQuery(officeKeys.shiftList(null), (api, token) => api.listShifts(token));
  const customers = useOfficeQuery(officeKeys.counterparties, (api, token) =>
    api.listCounterparties(token),
  );
  const numbering = useOfficeQuery(officeKeys.sscc, (api, token) => api.getSscc(token));
  const org = useOfficeQuery(officeKeys.org, (api, token) => api.getOrg(token));
  const reload = () => {
    for (const query of [list, numbering, customers, shifts, org]) void query.refetch();
  };
  const failure = [list, numbering, customers, shifts, org].find((q) => q.isError);
  if (failure) return <LoadError error={failure.error} onRetry={reload} />;
  if (!list.data || !customers.data || !numbering.data || !org.data || !shifts.data)
    return <PageLoading />;
  const registry: Registry = {
    customers: customers.data,
    state: numbering.data,
    shifts: shifts.data,
    devices: list.data.devices,
    orgName: org.data.name || t("office.pools.organization"),
  };
  const dedicated = shift?.ssccPool?.source === "shift";
  const boxesOnly = !!shift && !shift.palletsEnabled;
  const pools = list.data.pools.filter(
    (p) =>
      !shift ||
      (dedicated
        ? p.shiftId === shift.id
        : compatible(p, shift, registry, "box") || compatible(p, shift, registry, "pallet")),
  );
  const canIssue = !shift || (dedicated && shift.status !== "closed");
  const onIssued = (result: PoolDetail) => {
    setCreating(false);
    queryClient.setQueryData(officeKeys.pool(result.id), result);
    setDetail({ id: result.id, receipt: true });
    reload();
  };
  if (detail)
    return (
      <PoolCard
        key={detail.id}
        id={detail.id}
        receipt={detail.receipt}
        registry={registry}
        shift={shift}
        onBack={() => {
          setDetail(null);
          void list.refetch();
        }}
      />
    );
  const planned = requiredBoxes(shift);
  const boxCount = pools.reduce((n, p) => n + p.boxes - (p.unavailableBoxes ?? 0), 0);
  const freeBoxes = pools.reduce(
    (n, p) => n + (!shift || compatible(p, shift, registry, "box") ? p.freeBoxes : 0),
    0,
  );
  const freePallets = pools.reduce(
    (n, p) => n + (!shift || compatible(p, shift, registry, "pallet") ? p.freePallets : 0),
    0,
  );
  const date = new Intl.DateTimeFormat("ru", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: formTimeZone(org.data),
  });
  const columns: TableColumn<Pool>[] = [
    {
      key: "id",
      title: t("office.pools.pool"),
      render: (p) => (
        <div className="shift-cell">
          <span className="font-mono">{poolName(p)}</span>
          {p.shiftId && p.hasShiftLabel !== undefined && (
            <span className="shift-cell__quiet">
              {t(p.hasShiftLabel ? "office.pools.withShiftData" : "office.pools.ssccOnly")}
            </span>
          )}
        </div>
      ),
    },
    ...(!shift
      ? [
          {
            key: "owner",
            title: t("office.pools.owner"),
            wrap: true,
            render: (p: Pool) => ownerName(registry, p.counterpartyId),
          },
          {
            key: "scope",
            title: t("office.pools.scope"),
            render: (p: Pool) =>
              !p.shiftId ? (
                t("office.pools.general")
              ) : (
                <Link to={"/shifts?shift=" + p.shiftId + "&tab=pools"}>
                  {t("office.pools.shift", {
                    number: registry.shifts.find((s) => s.id === p.shiftId)?.number ?? "—",
                  })}
                </Link>
              ),
          },
        ]
      : []),
    {
      key: "box",
      title: t("office.pools.boxes") + " · " + t("office.pools.balance"),
      mono: true,
      render: (p) => p.freeBoxes + " / " + p.boxes,
    },
    ...(!boxesOnly
      ? [
          {
            key: "pallet",
            title: t("office.pools.pallets") + " · " + t("office.pools.balance"),
            mono: true,
            render: (p: Pool) => p.freePallets + " / " + p.pallets,
          },
        ]
      : []),
    { key: "used", title: t("office.pools.used"), mono: true, render: (p) => p.used },
    {
      key: "date",
      title: t("office.pools.issued"),
      render: (p) => date.format(new Date(p.createdAt)),
    },
    {
      key: "open",
      title: t("office.sscc.table.actions"),
      stickyEnd: true,
      render: (p) => (
        <Button
          variant="secondary"
          size="compact"
          aria-label={t("office.pools.open", { id: poolName(p) })}
          onClick={() => setDetail({ id: p.id, receipt: false })}
        >
          {t("office.pools.openShort")}
        </Button>
      ),
    },
  ];
  const filtered = pools.filter(
    (p) =>
      (!owner || (p.counterpartyId ?? "org") === owner) &&
      (!scope || (scope === "shift" ? !!p.shiftId : !p.shiftId)) &&
      (!stock ||
        (stock === "available"
          ? p.freeBoxes + p.freePallets > 0
          : p.freeBoxes + p.freePallets === 0)) &&
      (poolName(p).toLowerCase().includes(search.trim().toLowerCase()) ||
        p.id.includes(search.trim().toLowerCase()) ||
        p.issuerPrefix.includes(search.trim())),
  );
  const all = { value: "", label: t("office.pools.all") };
  return (
    <div className="office-stack">
      <div className="pool-line pool-line--split">
        <div>
          <strong>
            {shift ? t(dedicated ? "pool.shift" : "pool.general") : t("office.pools.title")}
          </strong>
          {shift?.ssccPool && (
            <p className="office-note">{poolOrderText(shift.ssccPool.order, t)}</p>
          )}
          {planned > 0 && (
            <p className="office-note">
              {t(boxesOnly ? "office.pools.plan" : "office.pools.planPallets", {
                boxes: planned,
                pallets: Math.ceil(planned / (shift?.palletBoxCapacity ?? 1)),
              })}
            </p>
          )}
        </div>
        <div className="pool-line">
          <Button size="compact" variant="secondary" onClick={reload}>
            {t("office.pools.reload")}
          </Button>
          {canIssue && (
            <Button onClick={() => setCreating(true)}>
              {t(
                !shift
                  ? "office.pools.create"
                  : pools.length
                    ? "office.pools.more"
                    : "office.pools.dedicated",
              )}
            </Button>
          )}
          {shift && !dedicated && <Link to="/shifts/pools">{t("pool.general")}</Link>}
        </div>
      </div>
      {!shift && (
        <div className="pool-fields">
          <Select
            {...searchableSelect(t)}
            label={t("office.pools.owner")}
            options={[
              all,
              { value: "org", label: registry.orgName },
              ...registry.customers
                .filter((c) => c.sscc || pools.some((p) => p.counterpartyId === c.id))
                .map((c) => ({ value: c.id, label: c.name })),
            ]}
            value={owner}
            onValueChange={setOwner}
          />
          <Select
            label={t("office.pools.scope")}
            options={[
              all,
              { value: "general", label: t("pool.general") },
              { value: "shift", label: t("pool.shift") },
            ]}
            value={scope}
            onValueChange={setScope}
          />
          <Select
            label={t("office.pools.balance")}
            options={[
              all,
              { value: "available", label: t("office.pools.available") },
              { value: "empty", label: t("office.pools.emptyStock") },
            ]}
            value={stock}
            onValueChange={setStock}
          />
          <Input
            label={t("office.pools.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      )}
      {shift && (
        <div className="pool-stats">
          <strong>{t("office.pools.stock", { boxes: freeBoxes })}</strong>
          {!boxesOnly && <strong>{t("office.pools.palletStock", { pallets: freePallets })}</strong>}
        </div>
      )}
      <Card>
        <PagedTable
          tableId="sscc-pools"
          resetKey={[search, owner, scope, stock].join("/")}
          rows={filtered}
          columns={columns}
          getRowKey={(p) => p.id}
          scrollLabel={t("office.pools.title")}
          empty={t(pools.length ? "office.pools.searchEmpty" : "office.pools.empty")}
        />
        {shift &&
          shift.status !== "closed" &&
          pools.length > 0 &&
          (!freeBoxes || (!boxesOnly && !freePallets)) && (
            <Alert tone="warn">{t("office.pools.noStock")}</Alert>
          )}
        <p className="office-note">
          {shift && dedicated
            ? t("office.pools.dedicatedOnly", { number: shift.number })
            : t("office.pools.scopeHint")}
        </p>
      </Card>
      {canIssue && creating && (
        <PoolIssueDrawer
          registry={registry}
          shift={shift}
          history={pools.length}
          issuedBoxes={boxCount}
          onClose={() => setCreating(false)}
          onIssued={onIssued}
          onReload={() => {
            setCreating(false);
            reload();
          }}
        />
      )}
    </div>
  );
}
