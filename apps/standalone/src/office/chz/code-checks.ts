import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { ChzEnvironment } from "../../host/chz-aggregation.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { useOfficeSession } from "../office-session.js";
import { useChzAccess } from "./access.js";
import { chzErrorCode, readChzConnection, useChzConnectionKey } from "./connection.js";

export const codeCheckQueryKey = ["office", "chz-code-checks"] as const;

export function useChzCodeCheckSummaries(ids: readonly string[], environment: ChzEnvironment) {
  return useOfficeQuery(
    [...codeCheckQueryKey, environment, "summaries", ids],
    (api, token) => api.getChzCodeCheckSummaries(token, ids, environment),
    { enabled: ids.length > 0, refetchInterval: 10_000 },
  );
}

export function useChzCodeCheckWorker() {
  const { api, call, user } = useOfficeSession();
  const { allowed } = useChzAccess();
  const key = useChzConnectionKey();
  const queries = useQueryClient();

  useEffect(() => {
    if (user.role !== "admin" || !allowed) return;
    let active = true;
    let busy = false;
    const run = async () => {
      const connection = readChzConnection(key);
      if (!active || busy || connection === null) return;
      busy = true;
      try {
        const ran = await call((token) => api.runChzCodeCheck(token, connection, null));
        if (ran && active) await queries.invalidateQueries({ queryKey: codeCheckQueryKey });
      } catch (error) {
        const code = chzErrorCode(error);
        if (code === "feature_disabled" && active) {
          await queries.invalidateQueries({ queryKey: officeKeys.license });
        } else if (code === "windows_required") {
          clearInterval(timer);
        } else if (active) {
          await queries.invalidateQueries({ queryKey: codeCheckQueryKey });
        }
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void run(), 20_000);
    void run();
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [allowed, api, call, key, queries, user.role]);
}

export function chzProblemsHref(id: string, number: string, environment: ChzEnvironment): string {
  return `/codes?${new URLSearchParams({ chz: "problems", shiftId: id, shift: number, environment })}`;
}
