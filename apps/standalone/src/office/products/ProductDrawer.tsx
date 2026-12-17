import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";

import { Checkbox, Input, Select } from "@markiro/ui";

import { certificateKinds, type OfficeProduct } from "../../host/protocol.js";
import { productCreate, productUpdate, type ProductInput } from "../../host/requests.js";
import { gtinRule, toGroupCode, toGtin14 } from "../../lib/rules.js";
import { usePalletSheets, useProductGroups, useTemplates } from "../catalog-queries.js";
import { searchableSelect } from "../select-search.js";
import { useFieldError, writeFailure, type AlertFailure } from "../form-errors.js";
import { EntityDrawer } from "../EntityDrawer.js";
import { officeKeys, useOfficeMutation, useOfficeQuery } from "../office-query.js";
import { WriteFailureAlert } from "../page-state.js";
import { ProductPhotoField } from "./ProductPhotoField.js";
import { useSaveProductPhoto, useStagedProductPhoto } from "./use-save-product-photo.js";
import { CatalogLookup } from "./CatalogLookup.js";
import { activeFirstByName } from "../records.js";
import { recordLabel } from "../shifts/shift-list.js";
import { sheetChoices } from "../sheet-choice.js";
import { templateOptions } from "../template-options.js";
import {
  documentFields,
  gtinOwner,
  PRODUCT_CONFLICTS,
  PRODUCT_FIELDS,
  PRODUCT_STALE_FIELDS,
  productFields,
  egaisPrintsOnSheet,
  productFieldsSchema,
  showsEgais,
  staysDraft,
  toProductInput,
  type GtinOwner,
  type ProductFields,
} from "./product-form.js";

/** Group names in Russian order, with numbers by value. */
const GROUP_NAMES = new Intl.Collator("ru", { numeric: true });

/** What a save sends: the product's fields, and for an edit its `archived` flag. */
interface ProductWrite {
  input: ProductInput;
  archived: boolean;
}

export interface ProductDrawerProps {
  /** `null` adds a product. */
  product: OfficeProduct | null;
  onClose: () => void;
  /**
   * `photoFailed` when a product was saved but the photo picked with it
   * was not (the product exists; the photo is added from its drawer).
   */
  onSaved: (product: OfficeProduct, photoFailed: boolean) => void;
  /**
   * The product changed on the host, or a template it names was deleted:
   * close and load the list again.
   */
  onReload: () => void;
}

/**
 * Adds a product, or changes one, in a drawer from the right (owner decision
 * after beta 3): the photo on top, then the fields. A new product's photo
 * and a photo imported from ЧЗ are saved after the product, while manual
 * photo changes on a saved product take effect immediately. The host takes
 * the full record with its loaded revision, including `archived`. The GTIN
 * may change too. Once it is valid, the dialog shows the 14 digits it is saved
 * as and whose GS1 prefix it has; neither blocks a save. The two default
 * templates offer what fits the product's group, keep a preference that no
 * longer fits as a marked choice, and are left as they are, never cleared,
 * while the template list does not load. The pallet's A4 sheet sits beside
 * the pallet template, on a par with it (a pallet prints one or the other, by
 * the station printer's paper): the enabled sheets, a held one that is off or
 * gone kept as a marked choice, and left as it is while the sheets do not load.
 * The EGAIS code shows only for ЧЗ group 15 (plan ТОВ) and is sent only then;
 * the default counterparty offers those in use, keeps one the product names
 * that is archived (or missing) as a marked choice, and is left as it is while
 * the counterparties do not load.
 */
export function ProductDrawer({ product, onClose, onSaved, onReload }: ProductDrawerProps) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const [failure, setFailure] = useState<AlertFailure | null>(null);
  const groups = useProductGroups();
  const templates = useTemplates();
  const sheets = usePalletSheets();
  const org = useOfficeQuery(officeKeys.org, (api, token) => api.getOrg(token));
  const counterparties = useOfficeQuery(officeKeys.counterparties, (api, token) =>
    api.listCounterparties(token),
  );
  const save = useOfficeMutation((api, token, { input, archived }: ProductWrite) =>
    product === null
      ? api.createProduct(token, productCreate(input))
      : api.updateProduct(token, product.id, productUpdate(input, archived, product.rev)),
  );
  const writePhoto = useSaveProductPhoto(product?.id);
  const {
    register,
    setValue,
    control,
    handleSubmit,
    setError,
    trigger,
    watch,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<ProductFields>({
    resolver: zodResolver(productFieldsSchema),
    defaultValues: productFields(product),
  });
  const [typedGtin, group, boxCapacity, palletBoxCapacity, egaisCode, isArchived] = watch([
    "gtin14",
    "chzProductGroupCode",
    "boxCapacity",
    "palletBoxCapacity",
    "egaisCode",
    "archived",
  ]);

  const { keys: productionKeys, certificate } = documentFields(group);
  const production = watch("production");
  const gtin = gtinRule.safeParse(typedGtin);
  const gtin14 = gtin.success ? toGtin14(gtin.data) : null;
  const { stagedPhoto, setStagedPhoto } = useStagedProductPhoto(gtin14);
  // Absent while either list loads or when one did not load.
  const owner =
    gtin14 !== null && org.isSuccess && counterparties.isSuccess
      ? gtinOwner(gtin14, org.data.gs1Prefixes, counterparties.data)
      : null;
  const ownerText = (found: GtinOwner) => {
    switch (found.kind) {
      case "own":
        return t("office.products.owner.own");
      case "counterparty": {
        const { name, archived } = found.counterparty;
        return t("office.products.owner.counterparty", {
          name: archived ? t("office.common.archivedName", { name }) : name,
        });
      }
      case "unknown":
        return t("office.products.owner.unknown");
    }
  };

  const groupOptions: { value: string; label: string }[] = [
    { value: "", label: t("office.products.fields.noGroup") },
    ...[...(groups.data ?? [])]
      .sort((a, b) => GROUP_NAMES.compare(a.name, b.name))
      .map((each) => ({ value: String(each.code), label: each.name })),
  ];
  // The product's own group stays a choice when the lookup lacks it or did not load.
  const ownGroup = product?.chzProductGroupCode ?? null;
  if (ownGroup !== null && !groupOptions.some((option) => option.value === String(ownGroup))) {
    groupOptions.push({
      value: String(ownGroup),
      label: groups.isSuccess
        ? t("office.products.groupMissing", { code: ownGroup })
        : t("office.products.unknownGroup", { code: ownGroup }),
    });
  }

  const templatesHint = templates.isSuccess
    ? t("office.products.fields.templateHint")
    : templates.isError
      ? t("office.products.templatesUnavailable")
      : t("office.products.templatesLoading");

  // Those in use by name; the product's own and the chosen one stay choices, marked.
  const counterpartyOptions: { value: string; label: string }[] = [
    { value: "", label: t("office.products.fields.counterpartyNone") },
    ...activeFirstByName(counterparties.data ?? [])
      .filter((each) => !each.archived)
      .map((each) => ({ value: each.id, label: each.name })),
  ];
  for (const id of [product?.defaultCounterpartyId ?? "", watch("defaultCounterpartyId")]) {
    if (id !== "" && !counterpartyOptions.some((option) => option.value === id)) {
      counterpartyOptions.push({
        value: id,
        label: recordLabel("counterparty", counterparties.data, id, t),
      });
    }
  }

  const sheetsHint = sheets.isSuccess
    ? t("office.products.fields.palletSheetHint")
    : sheets.isError
      ? t("office.products.sheetsUnavailable")
      : t("office.products.sheetsLoading");

  const submit = handleSubmit(async (values) => {
    setFailure(null);
    const write: ProductWrite = { input: toProductInput(values), archived: values.archived };
    let saved: OfficeProduct;
    try {
      saved = await save.mutateAsync(write);
    } catch (error) {
      const outcome = writeFailure(error, PRODUCT_FIELDS, PRODUCT_CONFLICTS, PRODUCT_STALE_FIELDS);
      if (outcome.kind === "field") {
        setError(outcome.field, { type: "server", message: outcome.message });
      } else {
        setFailure(outcome);
      }
      return;
    }
    let photoFailed = false;
    if (stagedPhoto !== null) {
      try {
        saved = await writePhoto(saved, stagedPhoto);
      } catch {
        photoFailed = true;
      }
    }
    onSaved(saved, photoFailed);
  });

  return (
    <EntityDrawer
      errorCount={Object.keys(errors).length}
      dirty={isDirty || stagedPhoto !== null}
      title={
        product === null
          ? t("office.products.createTitle")
          : t("office.products.editTitle", { name: product.name })
      }
      submitLabel={product === null ? t("office.products.create") : t("office.common.save")}
      submitDisabled={product !== null && !isDirty && !stagedPhoto}
      top={
        <ProductPhotoField
          productId={product?.id ?? null}
          productName={product?.name ?? ""}
          staged={stagedPhoto}
          onStage={setStagedPhoto}
        />
      }
      onSubmit={submit}
      onClose={onClose}
      alert={<WriteFailureAlert failure={failure} onReload={onReload} />}
    >
      <div className="product-gtin">
        <Input
          label={t("office.products.fields.gtin")}
          hint={t(
            isArchived
              ? "office.products.fields.gtinArchivedHint"
              : "office.products.fields.gtinHint",
          )}
          inputMode="numeric"
          mono
          {...fieldError(errors.gtin14?.message)}
          {...register("gtin14")}
        />
        <div className="product-gtin__notes" aria-live="polite">
          {gtin14 !== null && gtin14 !== typedGtin.trim() && (
            <p className="office-note">{t("office.products.gtinSavedAs", { gtin14 })}</p>
          )}
          {owner !== null && <p className="office-note">{ownerText(owner)}</p>}
        </div>
      </div>
      {gtin14 && (!product || gtin14 === product.gtin14) && (
        <CatalogLookup
          key={gtin14}
          gtin={gtin14}
          product={product}
          groups={groups.data ?? []}
          name={watch("name")}
          group={group}
          details={{
            tnved: production.tnved ?? "",
            alcoholVolume: production.alcoholVolume ?? "",
            shelfLifeDays: watch("shelfLifeDays"),
            certificate: [
              watch("certificateKind")
                ? t("office.chzDirect.certificateKind." + watch("certificateKind"))
                : "",
              watch("certificateNumber"),
              watch("certificateDate").split("-").reverse().join("."),
            ]
              .filter(Boolean)
              .join(" · "),
          }}
          submitting={isSubmitting}
          hasPhoto={!!stagedPhoto || !!product?.photoChecksum}
          keepEgais={showsEgais(group) && !!egaisCode.trim()}
          onApply={(change) => {
            const options = { shouldDirty: true, shouldValidate: true };
            if (change.name) setValue("name", change.name, options);
            if (change.group) setValue("chzProductGroupCode", String(change.group), options);
            if (change.details) {
              const { tnved, alcoholVolume, shelfLifeDays, certificate: doc } = change.details;
              if (tnved) setValue("production.tnved", tnved, options);
              if (alcoholVolume) setValue("production.alcoholVolume", alcoholVolume, options);
              if (shelfLifeDays) setValue("shelfLifeDays", shelfLifeDays, options);
              if (doc) {
                setValue("certificateKind", doc.kind, options);
                setValue("certificateNumber", doc.number, options);
                setValue("certificateDate", doc.date, options);
              }
            }
            if (change.photo) setStagedPhoto(change.photo, gtin14);
          }}
        />
      )}
      <Input
        label={t("office.products.fields.name")}
        {...fieldError(errors.name?.message)}
        {...register("name")}
      />
      <Input
        label={t("office.products.fields.printName")}
        hint={t("office.products.fields.printNameHint")}
        {...fieldError(errors.printName?.message)}
        {...register("printName")}
      />
      <Controller
        control={control}
        name="chzProductGroupCode"
        render={({ field }) => (
          <Select
            {...searchableSelect(t)}
            label={t("office.products.fields.group")}
            options={groupOptions}
            value={field.value}
            onValueChange={field.onChange}
            disabled={!groups.isSuccess}
            {...(groups.isError ? { hint: t("office.products.groupsUnavailable") } : {})}
            {...fieldError(errors.chzProductGroupCode?.message)}
          />
        )}
      />
      {showsEgais(group) && (
        <div className="product-gtin">
          <Input
            label={t("office.products.fields.egaisCode")}
            hint={t("office.products.fields.egaisHint")}
            inputMode="numeric"
            mono
            {...fieldError(errors.egaisCode?.message)}
            {...register("egaisCode")}
          />
          <div className="product-gtin__notes" aria-live="polite">
            {!egaisPrintsOnSheet(egaisCode) && (
              <p className="office-note">{t("office.products.fields.egaisNotOnSheet")}</p>
            )}
          </div>
        </div>
      )}
      <Input
        label={t("office.products.fields.boxCapacity")}
        hint={t("office.products.fields.optional")}
        inputMode="numeric"
        mono
        {...fieldError(errors.boxCapacity?.message)}
        {...register("boxCapacity")}
      />
      <Input
        label={t("office.products.fields.palletBoxCapacity")}
        hint={t("office.products.fields.palletBoxCapacityHint")}
        inputMode="numeric"
        mono
        {...fieldError(errors.palletBoxCapacity?.message)}
        {...register("palletBoxCapacity")}
      />
      {staysDraft({ chzProductGroupCode: group, boxCapacity, palletBoxCapacity }) && (
        <p className="office-note">{t("office.products.draftHint")}</p>
      )}
      <Input
        label={t("office.products.fields.shelfLifeDays")}
        hint={t("office.products.fields.optional")}
        inputMode="numeric"
        mono
        {...fieldError(errors.shelfLifeDays?.message)}
        {...register("shelfLifeDays")}
      />
      {productionKeys.length > 0 && (
        <>
          <strong>{t("office.chzDirect.productSection")}</strong>
          <p className="office-note">{t("office.chzDirect.productHint")}</p>
          {productionKeys.map((key) => {
            if (
              (key === "kpp" && org.data?.inn?.length === 12 && !production.kpp) ||
              (key === "fiasId" && org.data?.inn?.length === 10 && !production.fiasId)
            )
              return null;
            return (
              <Input
                key={key}
                label={t("office.chzDirect." + key)}
                type={key === "licenceDate" ? "date" : "text"}
                {...(key === "kpp" || key === "tnved"
                  ? { inputMode: "numeric", maxLength: key === "kpp" ? 9 : 10 }
                  : key === "alcoholVolume"
                    ? { inputMode: "decimal" }
                    : { maxLength: 255 })}
                {...(key === "wellNumber" ? { hint: t("office.chzDirect.groundwater") } : {})}
                {...fieldError(errors.production?.[key]?.message)}
                {...register(`production.${key}`)}
              />
            );
          })}
        </>
      )}
      {certificate && (
        <Controller
          control={control}
          name="certificateKind"
          render={({ field }) => (
            <Select
              label={t("office.chzDirect.certificate")}
              value={field.value}
              onValueChange={field.onChange}
              options={[
                { value: "", label: t("office.chzDirect.noCertificate") },
                ...certificateKinds.map((value) => ({
                  value,
                  label: t(`office.chzDirect.certificateKind.${value}`),
                })),
              ]}
              {...fieldError(errors.certificateKind?.message)}
            />
          )}
        />
      )}
      {certificate && watch("certificateKind") !== "" && (
        <>
          <Input
            label={t("office.chzDirect.certificateNumber")}
            maxLength={255}
            {...fieldError(errors.certificateNumber?.message)}
            {...register("certificateNumber")}
          />
          <Input
            type="date"
            label={t("office.chzDirect.certificateDate")}
            {...fieldError(errors.certificateDate?.message)}
            {...register("certificateDate")}
          />
        </>
      )}
      {(
        [
          ["defaultBoxTemplateId", "box", "office.products.fields.boxTemplate"],
          ["defaultPalletTemplateId", "pallet", "office.products.fields.palletTemplate"],
        ] as const
      ).map(([name, purpose, label]) => (
        <Controller
          key={name}
          control={control}
          name={name}
          render={({ field }) => (
            <Select
              {...searchableSelect(t)}
              label={t(label)}
              hint={templatesHint}
              options={templateOptions(
                templates.data,
                purpose,
                toGroupCode(group),
                [product?.[name] ?? "", field.value],
                t,
              )}
              value={field.value}
              onValueChange={field.onChange}
              disabled={!templates.isSuccess}
            />
          )}
        />
      ))}
      <Controller
        control={control}
        name="defaultPalletSheetId"
        render={({ field }) => (
          <Select
            {...searchableSelect(t)}
            label={t("office.products.fields.palletSheet")}
            hint={sheetsHint}
            options={sheetChoices(
              sheets.data,
              [product?.defaultPalletSheetId ?? "", field.value],
              t("office.sheetChoice.none"),
              t,
            )}
            value={field.value}
            onValueChange={field.onChange}
            disabled={!sheets.isSuccess}
          />
        )}
      />
      <Controller
        control={control}
        name="defaultCounterpartyId"
        render={({ field }) => (
          <Select
            {...searchableSelect(t)}
            label={t("office.products.fields.counterparty")}
            hint={
              counterparties.isError
                ? t("office.products.fields.counterpartiesUnavailable")
                : t("office.products.fields.counterpartyHint")
            }
            options={counterpartyOptions}
            value={field.value}
            onValueChange={field.onChange}
            disabled={!counterparties.isSuccess}
            {...fieldError(errors.defaultCounterpartyId?.message)}
          />
        )}
      />
      {product !== null && (
        <Controller
          control={control}
          name="archived"
          render={({ field }) => (
            <Checkbox
              label={t("office.products.fields.archived")}
              checked={field.value}
              onCheckedChange={(checked) => {
                field.onChange(checked);
                // The GTIN is checked only while the product is in use: the refusal on
                // it follows the mark, both ways.
                if (errors.gtin14 !== undefined || checked === false) void trigger("gtin14");
              }}
            />
          )}
        />
      )}
    </EntityDrawer>
  );
}
