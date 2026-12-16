import { Badge, Button } from "@markiro/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { z } from "zod";

import type { ImportCard } from "../../host/catalog-import.js";
import { chzCommand, type ChzEnvironment } from "../../host/chz-aggregation.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { Contour } from "./Contour.js";
import { useOfficeSession } from "../office-session.js";
import { catalogErrorText, readChzConnection, useChzConnectionKey } from "./connection.js";

const catalogCard = z.object({
  status: z.string(),
  detailedStatuses: z.array(z.string()),
  canIssue: z.boolean().nullable(),
  canIntroduce: z.boolean().nullable(),
  name: z.string().nullable(),
});
const cachedResult = z.object({
  checkedAt: z.iso.datetime(),
  card: catalogCard.nullable(),
});
type Result = z.infer<typeof cachedResult>;

function readResult(key: string): Result | undefined {
  try {
    return cachedResult.safeParse(JSON.parse(localStorage.getItem(key) ?? "null")).data;
  } catch {
    return undefined;
  }
}

function persistResult(key: string, result: Result): void {
  try {
    const current = readResult(key);
    if (current === undefined || result.checkedAt >= current.checkedAt) {
      localStorage.setItem(key, JSON.stringify(result));
    }
  } catch {
    // The current check remains available in the query cache.
  }
}

const statuses = ["published", "errors", "moderation", "notsigned", "archived", "draft"] as const;

export function catalogState(card: { status: string; detailedStatuses: string[] }) {
  return (
    statuses.find((status) => card.detailedStatuses.includes(status)) ??
    statuses.find((status) => status === card.status) ??
    "unknown"
  );
}

function useCatalogTarget(gtin: string, environment?: ChzEnvironment) {
  const settingsKey = useChzConnectionKey();
  const saved = readChzConnection(settingsKey);
  const target = environment ?? saved?.environment;
  const org = useOfficeQuery(officeKeys.org, (api, token) => api.getOrg(token), {
    enabled: saved !== null,
  });
  const inn = org.data?.inn;
  const identity =
    saved !== null && target !== undefined && inn
      ? [
          settingsKey,
          "catalog",
          target,
          inn,
          saved.thumbprint,
          saved.usePowerOfAttorney,
          gtin,
        ].join(".")
      : null;
  return { saved, target, org, inn, identity };
}

// Only persist the same status fields as a manual check, never the source
// attributes, composition, manufacturer or photo URL.
export function useCatalogPreview(gtin: string) {
  const cache = useQueryClient();
  const { saved, identity } = useCatalogTarget(gtin);
  function remember(source: ImportCard | null, checkedAt: string) {
    if (!identity) return;
    const card = source && {
      name: source.name ?? null,
      status: source.status,
      detailedStatuses: source.detailedStatuses,
      canIssue: source.canIssue ?? null,
      canIntroduce: source.canIntroduce ?? null,
    };
    const data = { card, checkedAt };
    persistResult(identity, data);
    cache.setQueryData<Result>(["office", "chz-catalog", identity], (previous) =>
      previous && previous.checkedAt > checkedAt ? previous : data,
    );
  }
  return { connection: saved, remember };
}

export function CatalogStatus({
  gtin,
  environment,
  inOrder = false,
  action,
}: {
  gtin: string;
  environment?: ChzEnvironment;
  inOrder?: boolean;
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const { saved, target, org, inn, identity } = useCatalogTarget(gtin, environment);
  const interactive = useRef(false);
  const result = useQuery({
    queryKey: ["office", "chz-catalog", identity],
    enabled: inOrder && session.user.role === "admin" && identity !== null,
    retry: false,
    staleTime: 15 * 60_000,
    initialData: () => (identity === null ? undefined : readResult(identity)),
    initialDataUpdatedAt: () => {
      const cached = identity === null ? undefined : readResult(identity);
      return cached === undefined ? undefined : Date.parse(cached.checkedAt);
    },
    queryFn: async ({ client, queryKey }) => {
      if (identity === null || saved === null || target === undefined) {
        throw new Error("invalid_inn");
      }
      const checkedAt = new Date().toISOString();
      // A newer lookup can populate the same query while this check is pending.
      // Neither its old answer nor its late error should replace that result.
      const newerResult = () => {
        const current = client.getQueryData<Result>(queryKey);
        return current && current.checkedAt > checkedAt ? current : undefined;
      };
      try {
        const card = await session.call((officeToken) =>
          chzCommand(
            "chz_catalog_card",
            { ...saved, gtin, environment: target, officeToken, silent: !interactive.current },
            catalogCard.nullable(),
          ),
        );
        const data = newerResult() ?? { card, checkedAt };
        persistResult(identity, data);
        return data;
      } catch (error) {
        const current = newerResult();
        if (current) return current;
        throw error;
      }
    },
  });
  if (session.user.role !== "admin" || (inOrder && saved === null)) return null;
  const card = result.data?.card;
  const current =
    card === null ? "unavailable" : card === undefined ? "unchecked" : catalogState(card);
  const ready = current === "published" && card?.canIntroduce === true;
  return (
    <section className="chz-catalog-status" aria-label={t("office.chzCatalog.title")}>
      <div className="chz-catalog-status__header">
        <strong>{t("office.chzCatalog.title")}</strong>
        {!inOrder && saved && <Contour environment={saved.environment} />}
        <Badge tone={current === "published" ? "ok" : current === "errors" ? "error" : "neutral"}>
          {t(`office.chzCatalog.status.${current}`)}
        </Badge>
      </div>
      {card?.name && !inOrder && <span>{card.name}</span>}
      {current === "published" && card?.detailedStatuses.includes("draft") === true && !inOrder && (
        <small>{t("office.chzCatalog.draftChanges")}</small>
      )}
      {card?.canIssue === false && <small>{t("office.chzCatalog.cannotIssue")}</small>}
      {card?.canIssue === true && !inOrder && <small>{t("office.chzCatalog.canIssue")}</small>}
      {card?.canIntroduce !== null && card?.canIntroduce !== undefined && !inOrder && (
        <small>
          {t(ready ? "office.chzCatalog.canIntroduce" : "office.chzCatalog.cannotIntroduce")}
        </small>
      )}
      {result.data !== undefined && (
        <small>
          {t("office.chzCatalog.checked", {
            at: new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short" }).format(
              new Date(result.data.checkedAt),
            ),
          })}
        </small>
      )}
      {result.isError && <p role="status">{catalogErrorText(t, result.error)}</p>}
      {saved !== null && org.isSuccess && !inn && (
        <small>{t("office.chzCatalog.missingInn")}</small>
      )}
      {saved !== null && org.isError && <small>{t("office.chzCatalog.profileUnavailable")}</small>}
      {saved === null ? (
        <Link to="/chz">{t("office.chzCatalog.configure")}</Link>
      ) : (
        <div className="chz-catalog-status__header">
          <Button
            type="button"
            size="compact"
            variant="secondary"
            disabled={identity === null || result.isFetching}
            onClick={() => {
              interactive.current = true;
              void result.refetch().finally(() => {
                interactive.current = false;
              });
            }}
          >
            {t(result.isFetching ? "office.chzCatalog.checking" : "office.chzCatalog.check")}
          </Button>
          {action}
        </div>
      )}
    </section>
  );
}
