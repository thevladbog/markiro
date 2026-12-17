import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { rollPositions, type RollPosition } from "@markiro/domain";
import { Alert, Badge, Button, Card, Input, RowActions, type TableColumn } from "@markiro/ui";

import { PoolPrint } from "./PoolPrint.js";
import type { RollDelivery } from "./pool-print.js";
import type { PoolAction, PoolDetail } from "../../host/pools.js";
import type { OfficeShift } from "../../host/protocol.js";
import { officeKeys, useOfficeMutation, useOfficeQuery } from "../office-query.js";
import { LoadError, PageLoading } from "../page-state.js";
import { PagedTable } from "../paging/PagedTable.js";
import { useOfficeFiles } from "../exports/office-files-context.js";
import { saveRoll } from "../exports/sscc-roll.js";
import type { SavedFolder } from "../exports/office-files.js";
import { deviceName, poolName, ownerName, printable, type Registry } from "./pool-model.js";
import { PoolAssignment, PoolExport, PoolProgress, PoolSpoil, SavedRoll } from "./PoolActions.js";

interface PoolCardProps {
  id: string;
  registry: Registry;
  receipt: boolean;
  shift: OfficeShift | null;
  onBack: () => void;
}
type Dialog =
  | { kind: "assign" | "progress" }
  | { kind: "verify" | "spoil" | "repeat"; label: RollPosition }
  | { kind: "export"; from: number }
  | { kind: "print"; from: number; repeat: RollPosition | null };
type Notice = { delivery: RollDelivery } | { message: string } | { saved: SavedFolder };
export function PoolCard({ id, registry, receipt, shift, onBack }: PoolCardProps) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const files = useOfficeFiles();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [notice, setNotice] = useState<Notice | null>(
    receipt ? { message: "office.pools.receipt" } : null,
  );
  const [search, setSearch] = useState("");
  const query = useOfficeQuery(officeKeys.pool(id), (api, token) => api.getPool(token, id), {
    refetchInterval: () => (dialog ? false : 15000),
  });
  const update = useOfficeMutation(
    (api, token, body: PoolAction) => api.changePool(token, id, body),
    { gcTime: 0 },
  );
  const [failure, setFailure] = useState<unknown>(null);
  const pool = query.data;
  const positions = useMemo(() => {
    if (!pool) return [];
    try {
      return rollPositions(pool.items, pool.copies);
    } catch {
      return [];
    }
  }, [pool]);
  const byCode = useMemo(() => new Map(pool?.items.map((i) => [i.sscc, i])), [pool]);
  function open(next: Dialog) {
    setNotice(null);
    setFailure(null);
    setDialog(next);
  }
  const close = () => setDialog(null);
  const publish = (result: PoolDetail) => {
    void cache.cancelQueries({ queryKey: officeKeys.pool(id) });
    cache.setQueryData(officeKeys.pool(id), result);
    void cache.invalidateQueries({ queryKey: officeKeys.pools });
  };
  const apply = async (action: PoolAction) => {
    setFailure(null);
    try {
      const result = await update.mutateAsync(action);
      publish(result);
      if (action.action === "reprint") {
        const saved = await saveRoll(files, result, "pdf", { sscc: action.sscc });
        setNotice({ saved });
      } else
        setNotice({
          message: action.action === "assign" ? "office.pools.assigned" : "office.common.saved",
        });
      close();
    } catch (error) {
      setFailure(error);
    }
  };
  const back = (
    <Button variant="secondary" size="compact" onClick={onBack}>
      {t("office.pools.back")}
    </Button>
  );
  if (query.isPending) return <PageLoading />;
  if (query.isError || !pool)
    return (
      <>
        {back}
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      </>
    );
  if (!positions.length)
    return (
      <>
        {back}
        <Alert tone="error">{t("office.pools.mismatch")}</Alert>
      </>
    );
  const withPallets = pool.pallets > 0;
  const name = t("office.pools.poolNamed", { id: poolName(pool) });
  const owner = ownerName(registry, pool.counterpartyId);
  const relevant = shift ?? registry.shifts.find((s) => s.id === pool.shiftId);
  const assignedShift = pool.shiftId ? relevant : shift;
  const canAssign =
    (!pool.shiftId || !!assignedShift) &&
    assignedShift?.status !== "closed" &&
    pool.freeBoxes + pool.freePallets > 0;
  const columns: TableColumn<RollPosition>[] = [
    { key: "position", title: t("office.pools.position"), mono: true, render: (p) => p.position },
    ...(withPallets
      ? [
          {
            key: "kit",
            title: t("office.pools.kit"),
            mono: true,
            render: (p: RollPosition) => p.kit,
          },
          {
            key: "kind",
            title: t("office.pools.package"),
            render: (p: RollPosition) => t("pool." + p.kind),
          },
          {
            key: "copy",
            title: t("office.pools.copy"),
            mono: true,
            render: (p: RollPosition) => p.copy,
          },
        ]
      : []),
    { key: "sscc", title: t("office.sscc.title"), mono: true, render: (p) => p.sscc },
    {
      key: "status",
      title: t("office.pools.status"),
      wrap: true,
      render: (p) => {
        const item = byCode.get(p.sscc);
        if (!item) return null;
        const device = registry.devices.find((d) => d.id === item.deviceId);
        return (
          <div className="shift-cell">
            <Badge tone={item.status === "free" ? "info" : "steel"}>
              {t("office.pools.statuses." + item.status)}
            </Badge>
            {item.deviceId && (
              <span className="shift-cell__quiet">
                {device ? deviceName(device, registry.devices) : t("office.pools.unknownDevice")}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: "tools",
      title: t("office.sscc.table.actions"),
      render: (label) => {
        const item = byCode.get(label.sscc);
        if (item?.status === "held" && label.copy === 1)
          return (
            <Button
              size="compact"
              variant="secondary"
              onClick={() => open({ kind: "verify", label })}
            >
              {t("office.pools.verify")}
            </Button>
          );
        if (!item || !printable(item) || label.copy > 1) return null;
        return (
          <RowActions>
            <Button
              variant="secondary"
              size="compact"
              aria-label={t("office.pools.repeatNamed", { sscc: label.sscc })}
              onClick={() => open({ kind: "repeat", label })}
            >
              {t("office.pools.repeat")}
            </Button>
            {item.status === "free" && (
              <Button
                variant="secondary"
                size="compact"
                aria-label={t("office.pools.spoilNamed", { sscc: label.sscc })}
                onClick={() => open({ kind: "spoil", label })}
              >
                {t("office.pools.spoil")}
              </Button>
            )}
          </RowActions>
        );
      },
    },
  ];
  const options = { onClose: close, apply, failure };
  const rows = search.trim() ? positions.filter((p) => p.sscc.includes(search.trim())) : positions;
  return (
    <div className="office-stack">
      <div className="pool-line pool-line--split">
        {back}
        <Button size="compact" variant="secondary" onClick={() => void query.refetch()}>
          {t("office.pools.reload")}
        </Button>
      </div>
      <div className="pool-line">
        <strong>{name}</strong>
        <Badge tone="info">
          {pool.shiftId
            ? t("office.pools.shift", { number: relevant?.number ?? "—" })
            : t("office.pools.general")}
        </Badge>
        <span>{owner}</span>
        <span>{t("office.pools.prefix", { prefix: pool.issuerPrefix })}</span>
        {pool.boxes > 0 && <span>{t("office.pools.boxDigit", { digit: pool.boxExtension })}</span>}
        {withPallets && (
          <span>{t("office.pools.palletDigit", { digit: pool.palletExtension })}</span>
        )}
      </div>
      {notice &&
        ("delivery" in notice ? (
          <Alert tone={notice.delivery.stoppedAt ? "warn" : "ok"}>
            {t("office.pools.queued", { sent: notice.delivery.sent })}{" "}
            {notice.delivery.stoppedAt &&
              t(notice.delivery.uncertain ? "office.pools.uncertain" : "office.pools.stopped", {
                position: notice.delivery.stoppedAt,
              })}
          </Alert>
        ) : "saved" in notice ? (
          <SavedRoll saved={notice.saved} />
        ) : (
          <Alert tone="ok">{t(notice.message)}</Alert>
        ))}
      <div className="pool-stats">
        {pool.boxes > 0 && <strong>{t("office.pools.stock", { boxes: pool.freeBoxes })}</strong>}
        {withPallets && (
          <strong>{t("office.pools.palletStock", { pallets: pool.freePallets })}</strong>
        )}
        <span>
          {t("office.pools.used")} · {pool.used}
        </span>
        <span>{t("office.pools.printed", { done: pool.printed, total: positions.length })}</span>
      </div>
      <div className="pool-line">
        {pool.printed < positions.length && (
          <Button variant="secondary" onClick={() => open({ kind: "progress" })}>
            {t("office.pools.markPrinted")}
          </Button>
        )}
        {canAssign && (
          <Button variant="secondary" onClick={() => open({ kind: "assign" })}>
            {t("office.pools.assign")}
          </Button>
        )}
        {pool.printed > 0 && pool.printed < positions.length && (
          <Button onClick={() => open({ kind: "export", from: pool.printed + 1 })}>
            {t("office.pools.resume", { from: pool.printed + 1 })}
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={!pool.items.some(printable)}
          onClick={() => open({ kind: "export", from: 1 })}
        >
          {t("office.pools.export")}
        </Button>
        <Button
          disabled={!pool.items.some(printable)}
          onClick={() =>
            open({
              kind: "print",
              from: pool.printed < positions.length ? pool.printed + 1 : 1,
              repeat: null,
            })
          }
        >
          {t("office.pools.print")}
        </Button>
      </div>
      <Card title={t("office.pools.order")}>
        <Input
          label={t("office.pools.find")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          inputMode="numeric"
        />
        <PagedTable
          tableId="pool-positions"
          columns={columns}
          rows={rows}
          resetKey={search}
          getRowKey={(p) => String(p.position)}
          scrollLabel={t("office.pools.order")}
          empty={t("office.pools.searchEmpty")}
        />
      </Card>
      {dialog?.kind === "print" && (
        <PoolPrint
          pool={pool}
          positions={positions}
          from={dialog.from}
          repeat={dialog.repeat}
          onClose={close}
          onDelivered={(delivery) => {
            setNotice({ delivery });
            close();
          }}
        />
      )}
      {dialog?.kind === "progress" && (
        <PoolProgress {...options} pool={pool} positions={positions} />
      )}
      {dialog?.kind === "assign" && canAssign && (
        <PoolAssignment
          {...options}
          pool={pool}
          registry={registry}
          shift={assignedShift ?? null}
        />
      )}
      {dialog?.kind === "verify" && <PoolSpoil {...options} label={dialog.label} verify />}
      {dialog?.kind === "spoil" && <PoolSpoil {...options} label={dialog.label} />}
      {(dialog?.kind === "export" || dialog?.kind === "repeat") && (
        <PoolExport
          {...options}
          pool={pool}
          positions={positions}
          from={dialog.kind === "export" ? dialog.from : 1}
          repeat={dialog.kind === "repeat" ? dialog.label : null}
          onPrint={() =>
            open({
              kind: "print",
              from: dialog.kind === "export" ? dialog.from : 1,
              repeat: dialog.kind === "repeat" ? dialog.label : null,
            })
          }
          onSaved={(saved) => {
            setNotice({ saved });
            close();
          }}
        />
      )}
    </div>
  );
}
