import { Alert, Button, Card, DefinitionGrid, PageHeader, Select } from "@markiro/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { decodeChzError } from "../../../host/chz-aggregation.js";
import { syncChzDocuments, type ChzSyncCursor } from "../../../host/chz-documents.js";
import { FormDialog } from "../../FormDialog.js";
import { useProductGroups } from "../../catalog-queries.js";
import { useOfficeQuery } from "../../office-query.js";
import { useOfficeSession } from "../../office-session.js";
import { LoadError, PageLoading } from "../../page-state.js";
import { orderErrorText, readChzConnection, useChzConnectionKey } from "../connection.js";
import { Contour, DOCUMENTS_QUERY, RegistryBack, formatUpdated } from "./shared.js";

export function ChzSyncButton() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const connection = readChzConnection(useChzConnectionKey());
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {t("office.chzSync.open")}
      </Button>
      {open && <SyncDialog close={() => setOpen(false)} connection={connection} />}
    </>
  );
}

function SyncDialog({
  connection,
  close,
}: {
  connection: ReturnType<typeof readChzConnection>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const session = useOfficeSession();
  const groups = useProductGroups();
  const [group, setGroup] = useState("");
  const [direction, setDirection] = useState<"incoming" | "outgoing">("outgoing");
  const [cursor, setCursor] = useState<ChzSyncCursor | null>(null);
  const [changed, setChanged] = useState<number>();
  const [error, setError] = useState<string>();
  const [syncing, setSyncing] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <FormDialog
      title={t("office.chzSync.open")}
      submitLabel={t(cursor === null ? "office.chzSync.load" : "office.chzSync.next")}
      submitDisabled={connection === null || group === "" || done}
      onClose={close}
      alert={error === undefined ? undefined : <Alert tone="error">{error}</Alert>}
      onSubmit={async () => {
        if (connection === null || done) return;
        setSyncing(true);
        setError(undefined);
        try {
          await session.call(async (officeToken) => {
            const result = await syncChzDocuments(
              officeToken,
              connection,
              group,
              direction,
              cursor,
            );
            setChanged((previous) => (previous ?? 0) + result.changed);
            void client.invalidateQueries({ queryKey: DOCUMENTS_QUERY });
            if (result.failure !== undefined) throw decodeChzError(result.failure);
            setCursor(result.next);
            setDone(result.next === null);
          });
        } catch (failure) {
          setError(orderErrorText(t, failure));
        } finally {
          setSyncing(false);
        }
      }}
    >
      {connection === null ? (
        <Alert tone="warn">{t("office.chzSync.configure")}</Alert>
      ) : (
        <>
          <div>
            <Contour environment={connection.environment} />
          </div>
          <Select
            label={t("office.chzSync.productGroup")}
            disabled={syncing}
            value={group}
            onValueChange={(value) => {
              setGroup(value);
              setCursor(null);
              setDone(false);
              setChanged(undefined);
              setError(undefined);
            }}
            options={[
              { value: "", label: t("office.chzSync.selectGroup") },
              ...(groups.data ?? [])
                .filter((item) => item.alias.length > 0)
                .map((item) => ({ value: item.alias, label: item.name })),
            ]}
          />
          <Select
            label={t("office.chzSync.direction")}
            disabled={syncing}
            value={direction}
            options={[
              { value: "outgoing", label: t("office.chzSync.outgoing") },
              { value: "incoming", label: t("office.chzSync.incoming") },
            ]}
            onValueChange={(value) => {
              if (value !== "incoming" && value !== "outgoing") return;
              setDirection(value);
              setCursor(null);
              setDone(false);
              setChanged(undefined);
              setError(undefined);
            }}
          />
          {groups.isError && (
            <LoadError error={groups.error} onRetry={() => void groups.refetch()} />
          )}
          {changed !== undefined && (
            <p role="status">{t("office.chzSync.changed", { count: changed })}</p>
          )}
        </>
      )}
    </FormDialog>
  );
}

export function ChzRemoteDocumentPage() {
  const { t } = useTranslation();
  const { id = "" } = useParams();
  const details = useOfficeQuery([...DOCUMENTS_QUERY, "remote", id], (api, token) =>
    api.getChzRemoteDocument(token, id),
  );
  if (details.isPending) return <PageLoading />;
  if (details.isError) {
    return (
      <>
        <RegistryBack />
        <LoadError error={details.error} onRetry={() => void details.refetch()} />
      </>
    );
  }
  const doc = details.data;
  return (
    <div className="chz-documents">
      <RegistryBack />
      <PageHeader title={t("office.chzSync.remoteDocument")} />
      <Card>
        <Contour environment={doc.environment} />
      </Card>
      <Card>
        <DefinitionGrid
          items={[
            { id: "number", term: t("office.chzSync.number"), description: doc.externalId },
            { id: "kind", term: t("office.chzSync.documentType"), description: doc.kind },
            { id: "group", term: t("office.chzSync.productGroup"), description: doc.productGroup },
            { id: "status", term: t("office.chzSync.status"), description: doc.status },
            {
              id: "date",
              term: t("office.chzSync.docDate"),
              description: formatUpdated(doc.createdAt),
            },
          ]}
        />
      </Card>
      {doc.errors.map((error, index) => (
        <Alert key={index} tone="error">
          {error}
        </Alert>
      ))}
    </div>
  );
}
