import { useState } from "react";
import { Alert, Button, Card, RowActions } from "@markiro/ui";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { chzCommand } from "../../host/chz-aggregation.js";
import { useOfficeSession } from "../office-session.js";
import { useChzAccess } from "./access.js";
import { orderErrorText, readChzConnection, useChzConnectionKey } from "./connection.js";
import { ChzDirectDialog } from "./documents/ChzDirectDocument.js";
import type { ChzDirectKind, ChzSource } from "../../host/chz-direct.js";
import { comparePackContents, packCis } from "./pack-contents.js";

export function PackReconciliation({
  sscc,
  codes,
  complete,
  source,
  disassembled,
}: {
  sscc: string;
  codes: readonly string[];
  complete: boolean;
  source?: { id: string; kind: Exclude<ChzSource, "shift"> };
  disassembled?: boolean;
}) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const connection = readChzConnection(useChzConnectionKey());
  const [operation, setOperation] = useState<ChzDirectKind>();
  const check = useMutation({
    mutationFn: async () => {
      if (connection === null) return null;
      return session.call((officeToken) =>
        chzCommand(
          "chz_pack_contents",
          { officeToken, sscc, ...connection },
          z.array(z.string()).nullable(),
        ),
      );
    },
  });
  const { allowed } = useChzAccess();
  if (!allowed || connection === null || session.user.role !== "admin") return null;
  const difference =
    check.data == null || !complete ? null : comparePackContents(codes, check.data);
  const same =
    difference !== null && difference.onlyLocal.length + difference.onlyRemote.length === 0;
  return (
    <Card title={t("office.chzPack.title")} titleAs="h2">
      <div className="office-stack">
        <div>
          <Button
            type="button"
            variant="secondary"
            loading={check.isPending}
            onClick={() => check.mutate()}
          >
            {t("office.chzPack.check")}
          </Button>
        </div>
        {check.isError && <Alert tone="error">{orderErrorText(t, check.error)}</Alert>}
        {check.isSuccess && check.data === null && (
          <Alert tone="warn">{t("office.chzPack.notFound")}</Alert>
        )}
        {check.data != null && !complete && (
          <Alert tone="warn">{t("office.chzPack.incomplete")}</Alert>
        )}
        {same && <Alert tone="ok">{t("office.chzPack.same", { count: check.data?.length })}</Alert>}
        {difference !== null && !same && (
          <div className="office-stack">
            <Alert tone="warn">{t("office.chzPack.different")}</Alert>
            <PackCodes title={t("office.chzPack.onlyLocal")} codes={difference.onlyLocal} />
            <PackCodes title={t("office.chzPack.onlyRemote")} codes={difference.onlyRemote} />
            {source !== undefined && check.data != null && (
              <RowActions>
                {difference.onlyLocal.length > 0 && (
                  <Button variant="secondary" onClick={() => setOperation("add_members")}>
                    {t("office.chzDirect.operation.add_members")}
                  </Button>
                )}
                {difference.onlyRemote.length > 0 &&
                  difference.onlyRemote.length < check.data.length && (
                    <Button variant="secondary" onClick={() => setOperation("remove_members")}>
                      {t("office.chzDirect.operation.remove_members")}
                    </Button>
                  )}
                {disassembled && codes.length === 0 && difference.onlyRemote.length > 0 && (
                  <Button variant="secondary" onClick={() => setOperation("disaggregation")}>
                    {t("office.chzDirect.operation.disaggregation")}
                  </Button>
                )}
              </RowActions>
            )}
          </div>
        )}
      </div>
      {operation !== undefined &&
        source !== undefined &&
        check.data != null &&
        difference !== null && (
          <ChzDirectDialog
            sourceKind={source.kind}
            sourceId={source.id}
            operation={operation}
            expectedMembers={check.data.map(packCis)}
            expectedLocalMembers={codes.map(packCis)}
            count={
              operation === "add_members"
                ? difference.onlyLocal.length
                : difference.onlyRemote.length
            }
            onClose={() => setOperation(undefined)}
          />
        )}
    </Card>
  );
}

function PackCodes({ title, codes }: { title: string; codes: readonly string[] }) {
  if (codes.length === 0) return null;
  return (
    <details>
      <summary>
        {title} · {codes.length}
      </summary>
      <ul className="font-mono">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
    </details>
  );
}
