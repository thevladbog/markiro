import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useBlocker } from "react-router";
import { Alert, Badge, Button, Checkbox, SidePanel, Textarea } from "@markiro/ui";

import {
  CATALOG_BATCH,
  catalogPhoto,
  lookupCatalog,
  type ImportResult,
} from "../../host/catalog-import.js";
import { catalogState } from "../chz/CatalogStatus.js";
import { HostError } from "../../host/client.js";
import type { OfficeProduct, ProductGroup } from "../../host/protocol.js";
import { catalogErrorText, readChzConnection, useChzConnectionKey } from "../chz/connection.js";
import { Contour } from "../chz/Contour.js";
import { useOfficeSession } from "../office-session.js";
import { useReportDirty } from "../dirty-guard.js";
import { officeKeys } from "../office-query.js";
import { useStoreRecord } from "../records.js";
import {
  detailKeys,
  detailText,
  parseList,
  proposal,
  type Proposal,
  type InputRow,
} from "./catalog-import.js";
import { CardStatus } from "./CatalogLookup.js";
import { encodePhoto } from "./photo-encode.js";
import { useSaveProductPhoto } from "./use-save-product-photo.js";

interface Props {
  products: readonly OfficeProduct[];
  groups: readonly ProductGroup[];
  onClose: () => void;
  onRefresh: () => void;
}

type Row = {
  gtin: string;
  issue?:
    | InputRow["issue"]
    | "notLoaded"
    | "noName"
    | "recipe"
    | "kit"
    | "missing"
    | "packaging"
    | "ambiguous";
  source?: Proposal;
};
type Outcome = "created" | "photoFailed" | "conflict" | "failed" | "unknown" | "stopped";

function buildRows(
  input: InputRow[],
  found: Map<string, ImportResult>,
  groups: Props["groups"],
  products: Props["products"],
): Row[] {
  return input.map(({ gtin, issue }) => {
    if (issue) return { gtin, issue };
    const row = found.get(gtin);
    if (!row) return { gtin, issue: "notLoaded" };
    const source = proposal(row, groups, products);
    if ("issue" in source) return { gtin, issue: source.issue };
    return source.create ? { gtin, source } : { gtin, issue: "noName" };
  });
}

export function CatalogImportDrawer({ products, groups, onClose, onRefresh }: Props) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const connection = readChzConnection(useChzConnectionKey());
  const store = useStoreRecord<OfficeProduct>(officeKeys.products);
  const writePhoto = useSaveProductPhoto();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[]>();
  const [selected, setSelected] = useState(new Set<string>());
  const [photos, setPhotos] = useState(false);
  const [progress, setProgress] = useState("");
  const [failure, setFailure] = useState("");
  const [outcomes, setOutcomes] = useState<Map<string, Outcome>>();
  const locked = useRef(false);
  const stopRequested = useRef(false);
  const [stopping, setStopping] = useState(false);
  const [limit, setLimit] = useState(50);
  const busy = progress !== "";
  useReportDirty(busy);
  // Keep the stop control and per-row outcomes available on route changes.
  // Session expiry can still tear down the office during a host request.
  useBlocker(busy);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (session.user.role !== "admin") return null;
  const eligible = (rows ?? []).filter((row) => row.source !== undefined);
  const created = Array.from(outcomes?.values() ?? []).filter(
    (status) => status === "created" || status === "photoFailed",
  ).length;

  async function search() {
    if (!connection || locked.current) return;
    const input = parseList(text, products);
    if (!input.length) return;
    locked.current = true;
    setFailure("");
    setOutcomes(undefined);
    const gtins = input.filter((row) => !row.issue).map((row) => row.gtin);
    const found = new Map<string, ImportResult>();
    try {
      for (let offset = 0; mounted.current && offset < gtins.length; offset += CATALOG_BATCH) {
        setProgress(t("office.catalogImport.searching", { count: offset, total: gtins.length }));
        const batch = gtins.slice(offset, offset + CATALOG_BATCH);
        const result = await session.call((token) => lookupCatalog(token, connection, batch));
        for (const row of result) found.set(row.gtin, row);
        const interrupted = result.find((row) => "reason" in row);
        if (interrupted) {
          setFailure(catalogErrorText(t, new Error(interrupted.reason)));
          break;
        }
      }
    } catch (error) {
      setFailure(catalogErrorText(t, error));
    } finally {
      const review = buildRows(input, found, groups, products);
      setRows(review);
      setSelected(
        new Set(
          review
            .filter((r) => r.source && catalogState(r.source.card) !== "archived")
            .map((r) => r.gtin),
        ),
      );
      setProgress("");
      locked.current = false;
    }
  }

  async function create() {
    if (!connection || locked.current || !selected.size || outcomes) return;
    locked.current = true;
    stopRequested.current = false;
    setStopping(false);
    const results = new Map<string, Outcome>();
    let stop = false;
    try {
      for (const row of eligible) {
        if (!mounted.current) break;
        const { gtin, source } = row;
        if (!selected.has(gtin) || !source?.create) continue;
        if (stop || stopRequested.current) {
          results.set(gtin, "stopped");
          continue;
        }
        setProgress(
          t("office.catalogImport.creating", { count: results.size, total: selected.size }),
        );
        const input = source.create;
        let saved: OfficeProduct;
        try {
          saved = await session.call((token) => session.api.createProduct(token, input));
        } catch (error) {
          if (error instanceof HostError && error.code === "conflict") {
            results.set(gtin, "conflict");
          } else if (error instanceof HostError && error.code === "validation_failed") {
            results.set(gtin, "failed");
          } else {
            // A lost reply can mean the host already created this GTIN.
            // Never replay writes automatically after a connection loss.
            results.set(gtin, "unknown");
            stop = true;
          }
          continue;
        }
        let status: Outcome = "created";
        const url = source.card.photo;
        if (mounted.current && photos && url) {
          try {
            const photo = await encodePhoto(
              await session.call((token) => catalogPhoto(token, url)),
            );
            if (mounted.current) saved = await writePhoto(saved, photo);
          } catch {
            status = "photoFailed";
          }
        }
        // The session's products list survives a role change that closes this
        // drawer. Commit the acknowledged row, but start no further work.
        store(saved);
        if (!mounted.current) return;
        results.set(gtin, status);
      }
      if (!mounted.current) return;
      setLimit(50);
      setOutcomes(results);
      if (stop || [...results.values()].includes("conflict")) onRefresh();
    } finally {
      setProgress("");
      locked.current = false;
    }
  }

  const reset = () => {
    setLimit(50);
    setRows(undefined);
    setOutcomes(undefined);
    setFailure("");
    setSelected(new Set());
  };
  return (
    <SidePanel
      open
      size="complex"
      title={t("office.catalogImport.bulk")}
      busy={busy}
      onClose={() => {
        if (!locked.current) onClose();
      }}
      closeLabel={t("office.common.close")}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("office.common.close")}
          </Button>
          {connection &&
            (rows === undefined ? (
              <Button
                loading={busy}
                disabled={!text.trim() || !/[^\s,;]/u.test(text)}
                onClick={() => void search()}
              >
                {t("office.catalogImport.search")}
              </Button>
            ) : (
              <>
                <Button disabled={busy} variant="secondary" onClick={reset}>
                  {t("office.catalogImport.back")}
                </Button>
                {!outcomes && (
                  <Button loading={busy} disabled={!selected.size} onClick={() => void create()}>
                    {t("office.catalogImport.create", { count: selected.size })}
                  </Button>
                )}
              </>
            ))}
        </>
      }
    >
      {!connection ? (
        <Link to="/chz">{t("office.chzCatalog.configure")}</Link>
      ) : (
        <div className="nk-import">
          <div className="nk-heading">
            <strong>{t("office.chzCatalog.title")}</strong>
            <Contour environment={connection.environment} />
          </div>
          {!rows && (
            <Textarea
              label={t("office.catalogImport.list")}
              aria-describedby="catalog-list-hint"
              rows={9}
              value={text}
              disabled={busy}
              onChange={(event) => setText(event.target.value)}
            />
          )}
          {!rows && (
            <small className="office-note" id="catalog-list-hint">
              {t("office.catalogImport.listHint")}
            </small>
          )}
          {failure && <Alert tone="error">{failure}</Alert>}
          {busy && (
            <div className="nk-heading">
              <span role="status">{progress}</span>
              {rows && (
                <Button
                  variant="secondary"
                  size="compact"
                  disabled={stopping}
                  onClick={() => {
                    stopRequested.current = true;
                    setStopping(true);
                  }}
                >
                  {t(stopping ? "office.catalogImport.stopping" : "office.catalogImport.stop")}
                </Button>
              )}
            </div>
          )}
          {outcomes && (
            <Alert
              tone={Array.from(outcomes.values()).every((v) => v === "created") ? "ok" : "warn"}
            >
              {t("office.catalogImport.summary", { count: created, total: selected.size })}
            </Alert>
          )}
          {rows && (
            <>
              {!outcomes && <p className="office-note">{t("office.catalogImport.hint")}</p>}
              {!outcomes && eligible.length > 0 && (
                <div className="nk-heading">
                  <Checkbox
                    checked={selected.size === eligible.length}
                    disabled={busy}
                    onCheckedChange={(all) =>
                      setSelected(new Set(all ? eligible.map((row) => row.gtin) : []))
                    }
                    label={t("office.catalogImport.all", { count: eligible.length })}
                  />
                  {eligible.some((row) => row.source?.card.photo) && (
                    <Checkbox
                      label={t("office.catalogImport.withPhotos")}
                      checked={photos}
                      onCheckedChange={setPhotos}
                      disabled={busy}
                    />
                  )}
                </div>
              )}
              <ol className="nk-list">
                {rows.slice(0, limit).map(({ gtin, issue, source }, index) => {
                  const status = source && outcomes?.get(gtin);
                  return (
                    <li key={index}>
                      <div className="nk-heading">
                        {source && !outcomes ? (
                          <Checkbox
                            aria-label={t("office.catalogImport.select", { gtin })}
                            checked={selected.has(gtin)}
                            disabled={busy}
                            label={<strong>{source.name}</strong>}
                            onCheckedChange={(checked) => {
                              const next = new Set(selected);
                              if (checked) next.add(gtin);
                              else next.delete(gtin);
                              setSelected(next);
                            }}
                          />
                        ) : (
                          source && <strong>{source.name}</strong>
                        )}
                        <code>{gtin}</code>
                        {issue && (
                          <Badge
                            tone={
                              issue === "invalid" || issue === "ambiguous" || issue === "notLoaded"
                                ? "warn"
                                : "neutral"
                            }
                          >
                            {t("office.catalogImport.skipped")}
                          </Badge>
                        )}
                        {source && !outcomes && <CardStatus card={source.card} />}
                      </div>
                      {issue ? (
                        <small>{t(`office.catalogImport.${issue}`)}</small>
                      ) : outcomes ? (
                        <strong>{t(`office.catalogImport.${status ?? "unselected"}`)}</strong>
                      ) : (
                        <small>
                          {source?.group?.name ?? t("office.catalogImport.noGroup")}
                          {source?.recipe && " · " + t("office.products.sets.type")}
                          {source &&
                            detailKeys
                              .filter((key) => source.details[key])
                              .map((key) => (
                                <span key={key}>
                                  {" · " +
                                    t(
                                      key === "shelfLifeDays"
                                        ? "office.products.fields.shelfLifeDays"
                                        : "office.chzDirect." + key,
                                    ) +
                                    " " +
                                    detailText(source.details, key, t)}
                                </span>
                              ))}
                        </small>
                      )}
                    </li>
                  );
                })}
              </ol>
              {rows.length > limit && (
                <Button variant="secondary" onClick={() => setLimit(limit + 50)}>
                  {t("office.catalogImport.more", { shown: limit, total: rows.length })}
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </SidePanel>
  );
}
