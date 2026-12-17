import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";

import { Alert, Badge, Button, Checkbox } from "@markiro/ui";

import {
  catalogPhoto,
  lookupCatalog,
  type ImportCard,
  type ImportResult,
} from "../../host/catalog-import.js";
import type { OfficeProduct, ProductGroup } from "../../host/protocol.js";
import { CatalogStatus, catalogState, useCatalogPreview } from "../chz/CatalogStatus.js";
import { catalogErrorText } from "../chz/connection.js";
import { Contour } from "../chz/Contour.js";
import { useChzAccess } from "../chz/access.js";
import { useOfficeSession } from "../office-session.js";
import {
  detailKeys,
  detailText,
  type CatalogDetails,
  proposal,
  recipeLabel,
  type Proposal,
  type CatalogChange,
} from "./catalog-import.js";
import { encodePhoto } from "./photo-encode.js";
import { usePhotoWritePending } from "./use-save-product-photo.js";
import "./catalog-import.css";

interface LookupProps {
  gtin: string;
  product: OfficeProduct | null;
  groups: readonly ProductGroup[];
  products?: readonly OfficeProduct[];
  name: string;
  group: string;
  details?: Record<keyof CatalogDetails, string>;
  recipe?: string;
  hasPhoto: boolean;
  submitting: boolean;
  keepEgais?: boolean;
  onApply: (change: CatalogChange) => void;
}

export function CardStatus({ card }: { card: ImportCard }) {
  const { t } = useTranslation();
  const status = catalogState(card);
  return (
    <Badge tone={status === "published" ? "ok" : status === "errors" ? "error" : "neutral"}>
      {t(`office.chzCatalog.status.${status}`)}
    </Badge>
  );
}

function Details({ card }: { card: ImportCard }) {
  const { t } = useTranslation();
  const published = catalogState(card) === "published";
  return (
    <>
      <div className="nk-heading">
        <strong>{card.name}</strong>
        <CardStatus card={card} />
      </div>
      {published && card.detailedStatuses.includes("draft") && (
        <small>{t("office.chzCatalog.draftChanges")}</small>
      )}
      <div className="nk-facts">
        {card.brand && <span>{card.brand}</span>}
        {card.producer && <span>{card.producer}</span>}
        {card.inn && <span>{t("office.catalogImport.inn", { inn: card.inn })}</span>}
        {card.categories.map((category) => (
          <span key={category}>{category}</span>
        ))}
      </div>
      {card.canIssue != null && (
        <small>
          {t(card.canIssue ? "office.chzCatalog.canIssue" : "office.chzCatalog.cannotIssue")}
        </small>
      )}
      {card.canIntroduce != null && (
        <small>
          {t(
            published && card.canIntroduce
              ? "office.chzCatalog.canIntroduce"
              : "office.chzCatalog.cannotIntroduce",
          )}
        </small>
      )}
      {card.attributes.length > 0 && (
        <details>
          <summary>{t("office.catalogImport.details")}</summary>
          <dl className="nk-attributes">
            {card.attributes.map(({ name, value, unit }, index) => (
              <div key={index}>
                <dt>{name}</dt>
                <dd>
                  {value} {unit}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </>
  );
}

function Compare({
  fields,
  source,
  onDone,
}: {
  fields: LookupProps;
  source: Proposal;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const { card, group, name, recipe } = source;
  const editing = fields.product !== null;
  const photoWriting = usePhotoWritePending(fields.product?.id);
  const [useName, setName] = useState(!editing && !fields.name.trim());
  const [useGroup, setGroup] = useState(!editing && !fields.group);
  const [useRecipe, setRecipe] = useState(!editing && !fields.recipe);
  const [selected, setSelected] = useState<Partial<Record<keyof CatalogDetails, boolean>>>({});
  const [usePhoto, setPhoto] = useState(!editing && !fields.hasPhoto);
  const url = card.photo;
  const photo = useQuery({
    queryKey: ["office", "nk-photo", fields.gtin, url],
    enabled: !!url,
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      if (!url) throw new Error("chz_invalid_response");
      return encodePhoto(await session.call((token) => catalogPhoto(token, url)));
    },
  });
  const newRecipe = recipe ? recipeLabel(recipe) : undefined;
  const differentName = name !== undefined && name !== fields.name.trim();
  const differentGroup =
    group !== undefined && String(group.code) !== fields.group && fields.recipe === undefined;
  const differentRecipe = recipe !== null && newRecipe !== fields.recipe;
  const selectGroup = differentGroup && !fields.keepEgais;
  const currentGroup =
    fields.groups.find((g) => String(g.code) === fields.group)?.name ?? fields.group;
  const difference = (current: string | undefined, next: string) =>
    current ? current + " → " + next : next;
  const change: CatalogChange = {};
  if (differentName && useName) change.name = name;
  if (selectGroup && useGroup) change.group = group.code;
  if (differentRecipe && useRecipe) change.recipe = recipe;
  if (photo.data && usePhoto) change.photo = photo.data;
  const sameGroup =
    group && String(group.code) === (change.group ? String(change.group) : fields.group);
  const choices =
    fields.details && sameGroup
      ? detailKeys.filter(
          (key) =>
            source.details[key] && detailText(source.details, key, t) !== fields.details?.[key],
        )
      : [];
  const checked = (key: keyof CatalogDetails) =>
    selected[key] ?? (!editing && !fields.details?.[key]);
  for (const key of choices) {
    if (checked(key)) change.details = { ...change.details, [key]: source.details[key] };
  }
  const differences =
    choices.length > 0 || differentName || selectGroup || differentRecipe || !!photo.data;
  return (
    <>
      {!name && <small>{t("office.catalogImport.noName")}</small>}
      {!group && <small>{t("office.catalogImport.noGroup")}</small>}
      {differentGroup && fields.keepEgais && (
        <Alert tone="warn">{t("office.catalogImport.keepEgais")}</Alert>
      )}
      <div className="nk-options">
        {differentName && (
          <Checkbox
            label={t("office.products.fields.name")}
            aria-label={t("office.catalogImport.takeName")}
            hint={difference(fields.name, name)}
            checked={useName}
            onCheckedChange={setName}
          />
        )}
        {selectGroup && (
          <Checkbox
            label={t("office.products.fields.group")}
            aria-label={t("office.catalogImport.takeGroup")}
            hint={difference(currentGroup, group.name)}
            checked={useGroup}
            onCheckedChange={setGroup}
          />
        )}
        {choices.map((key) => (
          <Checkbox
            key={key}
            label={t(
              key === "shelfLifeDays"
                ? "office.products.fields.shelfLifeDays"
                : "office.chzDirect." + key,
            )}
            hint={difference(fields.details?.[key], detailText(source.details, key, t))}
            checked={checked(key)}
            onCheckedChange={(value) => setSelected((prev) => ({ ...prev, [key]: value }))}
          />
        ))}
        {differentRecipe && (
          <Checkbox
            label={t("office.products.sets.composition")}
            hint={difference(fields.recipe, newRecipe ?? "")}
            checked={useRecipe}
            onCheckedChange={setRecipe}
          />
        )}
        {url && photo.isFetching && (
          <span role="status">{t("office.catalogImport.loadingPhoto")}</span>
        )}
        {url && photo.isError && <small>{t("office.catalogImport.noPhoto")}</small>}
        {photo.data && (
          <div className="nk-heading">
            <Checkbox
              label={t(
                fields.hasPhoto
                  ? "office.catalogImport.replacePhoto"
                  : "office.catalogImport.takePhoto",
              )}
              checked={usePhoto}
              onCheckedChange={setPhoto}
            />
            <img
              className="nk-photo"
              alt={t("office.catalogImport.photo")}
              src={`data:${photo.data.mediaType};base64,${photo.data.dataBase64}`}
            />
          </div>
        )}
      </div>
      {!differences && !photo.isFetching && (
        <span role="status">{t("office.catalogImport.same")}</span>
      )}
      {differences && (
        <div className="nk-heading">
          <Button
            type="button"
            size="compact"
            disabled={
              fields.submitting ||
              Object.keys(change).length === 0 ||
              (usePhoto && photo.isFetching) ||
              (change.photo !== undefined && photoWriting)
            }
            onClick={() => {
              fields.onApply(change);
              onDone();
            }}
          >
            {t(editing ? "office.catalogImport.apply" : "office.catalogImport.fill")}
          </Button>
          <small>{t("office.catalogImport.saveHint")}</small>
        </div>
      )}
    </>
  );
}

// The parent keys lookup by the normalized GTIN. A late reply cannot reach
// the form after its barcode changes, even when the previous call succeeds.
export function CatalogLookup(fields: LookupProps) {
  const access = useChzAccess();
  const session = useOfficeSession();
  if (session.user.role !== "admin" || fields.product?.demo || access.pending) return null;
  return access.allowed ? <LicensedLookup {...fields} /> : access.notice;
}

function LicensedLookup(fields: LookupProps) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const { connection, remember } = useCatalogPreview(fields.gtin);
  const [result, setResult] = useState<ImportResult>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [applied, setApplied] = useState(false);
  if (!connection)
    return fields.product ? (
      <CatalogStatus gtin={fields.gtin} />
    ) : (
      <Link to="/chz">{t("office.chzCatalog.configure")}</Link>
    );
  const lookup = async () => {
    setBusy(true);
    setFailure("");
    setApplied(false);
    setResult(undefined);
    try {
      const checkedAt = new Date().toISOString();
      const [row] = await session.call((token) => lookupCatalog(token, connection, [fields.gtin]));
      if (row && "card" in row) remember(row.card, checkedAt);
      else if (row && row.issue !== "notLoaded") remember(null, checkedAt);
      setResult(row);
    } catch (error) {
      setFailure(catalogErrorText(t, error));
    } finally {
      setBusy(false);
    }
  };
  const button = (
    <Button
      type="button"
      variant="secondary"
      size="compact"
      loading={busy}
      disabled={fields.submitting}
      onClick={() => void lookup()}
    >
      {t(fields.product ? "office.catalogImport.update" : "office.catalogImport.load")}
    </Button>
  );
  const source = result && proposal(result, fields.groups, fields.products ?? []);
  const wrongKind =
    result && "card" in result && result.card.isSet !== (fields.recipe !== undefined);
  return (
    <div className="nk-lookup">
      {fields.product && !result ? (
        <CatalogStatus gtin={fields.gtin} action={button} />
      ) : (
        <div className="nk-heading">
          {button}
          <Contour environment={connection.environment} />
        </div>
      )}
      {failure && <Alert tone="error">{failure}</Alert>}
      {result && source && (
        <section className="nk-preview" aria-label={t("office.chzCatalog.title")}>
          {"card" in result && <Details card={result.card} />}
          {wrongKind ? (
            <Alert tone="warn">
              {t(
                fields.recipe === undefined
                  ? "office.catalogImport.openSet"
                  : "office.catalogImport.openProduct",
              )}
            </Alert>
          ) : "issue" in source ? (
            <Alert tone="warn">{t(`office.catalogImport.${source.issue}`)}</Alert>
          ) : applied ? (
            <span role="status">{t("office.catalogImport.applied")}</span>
          ) : (
            <Compare fields={fields} source={source} onDone={() => setApplied(true)} />
          )}
        </section>
      )}
    </div>
  );
}
