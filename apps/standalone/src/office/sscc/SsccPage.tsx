import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Alert,
  Badge,
  Card,
  DataTabs,
  DefinitionGrid,
  PageHeader,
  StatusChip,
  type TableColumn,
} from "@markiro/ui";

import { Pools } from "./Pools.js";
import { RowActionBar } from "../list/RowActionBar.js";
import { PagedTable } from "../paging/PagedTable.js";
import type { SsccCounter, SsccState } from "../../host/protocol.js";
import { useCan } from "../access.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { LoadError, PageLoading } from "../page-state.js";
import { BlockSizesForm } from "./BlockSizesForm.js";
import { ExtensionsForm } from "./ExtensionsForm.js";
import { CounterDialog } from "./CounterDialog.js";
import { counterKindKey, isExhausted } from "./counter-kind.js";

/** The current GLN's counters first; the host already orders by prefix and extension. */
function orderedCounters(state: SsccState): SsccCounter[] {
  const current = state.counters.filter((each) => each.issuerPrefix === state.currentIssuerPrefix);
  const others = state.counters.filter((each) => each.issuerPrefix !== state.currentIssuerPrefix);
  const digits = state.extensions ?? { box: 0, pallet: 1 };
  const rank = ({ extension }: SsccCounter) =>
    extension === digits.box ? 0 : extension === digits.pallet ? 1 : 2;
  return [...current.sort((a, b) => rank(a) - rank(b)), ...others];
}

function replaceCounter(state: SsccState, updated: SsccCounter): SsccState {
  return {
    ...state,
    counters: state.counters.map((each) =>
      each.issuerPrefix === updated.issuerPrefix && each.extension === updated.extension
        ? { ...each, ...updated }
        : each,
    ),
  };
}

/** SSCC counters and block sizes (spec §4.3, §5.5): administrators change them, technologists read them. */
export function SsccPage() {
  const { t } = useTranslation();
  const canPlan = useCan("planShifts");
  const [params, setParams] = useSearchParams();
  const active = canPlan && params.get("tab") === "pools" ? "pools" : "settings";
  return (
    <>
      <PageHeader title={t("office.sscc.title")} description={t("office.sscc.subtitle")} />
      {canPlan && (
        <DataTabs
          label={t("office.sscc.title")}
          activeId={active}
          onChange={(id) => setParams(id === "pools" ? { tab: id } : {}, { replace: true })}
          items={[
            { id: "settings", label: t("office.pools.settings"), panelId: "sscc-panel" },
            { id: "pools", label: t("office.pools.title"), panelId: "sscc-panel" },
          ]}
        />
      )}
      <div id="sscc-panel" role="tabpanel" className="office-stack">
        {active === "pools" ? <Pools /> : <SsccContent />}
      </div>
    </>
  );
}

function SsccContent() {
  const { t } = useTranslation();
  const canEdit = useCan("editReference");
  const queryClient = useQueryClient();
  const sscc = useOfficeQuery(officeKeys.sscc, (api, token) => api.getSscc(token), {
    // Planning and closing shifts on another workstation changes editability.
    refetchInterval: (state) => (canEdit && state?.extensionsLocked !== undefined ? 15_000 : false),
  });
  const [editing, setEditing] = useState<SsccCounter | null>(null);
  const [saved, setSaved] = useState<"counter" | "blocks" | "extensions" | null>(null);

  if (sscc.isPending) return <PageLoading />;
  const failure = sscc.isError ? (
    <LoadError error={sscc.error} onRetry={() => void sscc.refetch()} />
  ) : null;
  if (sscc.data === undefined) return failure;

  // A read already in flight can contain the revision from before the write.
  function publish(
    update: SsccState | ((current: SsccState | undefined) => SsccState | undefined),
  ) {
    void queryClient.cancelQueries({ queryKey: officeKeys.sscc, exact: true });
    queryClient.setQueryData<SsccState>(officeKeys.sscc, update);
  }

  const state = sscc.data;
  const kindOf = (counter: SsccCounter) =>
    t(counterKindKey(counter, state.extensions), { extension: counter.extension });
  const columns: TableColumn<SsccCounter>[] = [
    {
      key: "prefix",
      title: t("office.sscc.table.prefix"),
      mono: true,
      render: (counter) => (
        <>
          {counter.issuerPrefix}
          {counter.issuerPrefix === state.currentIssuerPrefix && (
            <>
              {" "}
              <Badge tone="info">{t("office.sscc.current")}</Badge>
            </>
          )}
        </>
      ),
    },
    {
      key: "digit",
      title: t("office.sscc.digit"),
      mono: true,
      render: (counter) => String(counter.extension),
    },
    { key: "kind", title: t("office.sscc.table.kind"), render: kindOf },
    {
      key: "next",
      title: t("office.sscc.table.next"),
      mono: true,
      align: "right",
      // A counter past its last serial (`sscc_exhausted` once a block is asked for)
      // has no next number to show or to set.
      render: (counter) =>
        isExhausted(counter) ? (
          <StatusChip phase="attention" label={t("office.sscc.exhausted")} />
        ) : (
          String(counter.nextSerial)
        ),
    },
    {
      key: "max",
      title: t("office.sscc.table.max"),
      mono: true,
      align: "right",
      render: (counter) => String(counter.maxSerial),
    },
  ];
  if (canEdit) {
    columns.push({
      key: "actions",
      stickyEnd: true,
      title: t("office.sscc.table.actions"),
      render: (counter) =>
        isExhausted(counter) || counter.counterpartyLocked ? null : (
          <RowActionBar
            actions={[
              {
                key: "edit",
                label: t("office.sscc.editNamed", {
                  kind: kindOf(counter),
                  prefix: counter.issuerPrefix,
                }),
                icon: "pencil",
                onSelect: () => {
                  setSaved(null);
                  setEditing(counter);
                },
              },
            ]}
          />
        ),
    });
  }

  return (
    <>
      {failure}
      {state.extensions && state.extensionsRev !== undefined && (
        <Card title={t("office.sscc.extensionsTitle")} titleAs="h2">
          {saved === "extensions" && <Alert tone="ok">{t("office.common.saved")}</Alert>}
          {state.extensionsLocked ? (
            <p className="office-note">{t("office.sscc.extensionsLocked")}</p>
          ) : (
            canEdit && <p className="office-note">{t("office.sscc.extensionsIntro")}</p>
          )}
          {canEdit && state.extensionsLocked === false ? (
            <ExtensionsForm
              key={state.extensionsRev}
              digits={state.extensions}
              rev={state.extensionsRev}
              onReload={() => void sscc.refetch()}
              onSubmitStart={() => setSaved(null)}
              onSaved={(next) => {
                publish(next);
                setSaved("extensions");
              }}
            />
          ) : (
            <DefinitionGrid
              layout="rows"
              items={[
                {
                  id: "box",
                  term: t("office.sscc.boxDigit"),
                  description: String(state.extensions.box),
                  mono: true,
                },
                {
                  id: "pallet",
                  term: t("office.sscc.palletDigit"),
                  description: String(state.extensions.pallet),
                  mono: true,
                },
              ]}
            />
          )}
        </Card>
      )}
      <Card title={t("office.sscc.countersTitle")} titleAs="h2">
        {saved === "counter" && <Alert tone="ok">{t("office.common.saved")}</Alert>}
        <p className="office-note">{t("office.sscc.countersIntro")}</p>
        <PagedTable
          tableId="sscc"
          columns={columns}
          rows={orderedCounters(state)}
          getRowKey={(counter) => `${counter.issuerPrefix}-${counter.extension}`}
          empty={t("office.sscc.noCounters")}
          scrollLabel={t("office.sscc.countersTitle")}
        />
      </Card>
      <Card title={t("office.sscc.blocksTitle")} titleAs="h2">
        {saved === "blocks" && <Alert tone="ok">{t("office.common.saved")}</Alert>}
        <p className="office-note">{t("office.sscc.blocksIntro")}</p>
        {canEdit ? (
          <BlockSizesForm
            key={state.blockSizesRev}
            state={state}
            onSaved={(next) => {
              publish(next);
              setSaved("blocks");
            }}
            onSubmitStart={() => setSaved(null)}
            onReload={() => void sscc.refetch()}
          />
        ) : (
          <>
            <DefinitionGrid
              layout="rows"
              items={[
                {
                  id: "box",
                  term: t("office.sscc.boxBlock"),
                  description: String(state.boxBlockSize),
                  mono: true,
                },
                {
                  id: "pallet",
                  term: t("office.sscc.palletBlock"),
                  description: String(state.palletBlockSize),
                  mono: true,
                },
              ]}
            />
            <p className="office-note">{t("office.common.readOnly")}</p>
          </>
        )}
      </Card>
      {canEdit && editing && (
        <CounterDialog
          counter={editing}
          extensions={state.extensions}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            publish((current) => (current ? replaceCounter(current, updated) : current));
            setEditing(null);
            setSaved("counter");
          }}
          onReload={() => {
            setEditing(null);
            void sscc.refetch();
          }}
        />
      )}
    </>
  );
}
