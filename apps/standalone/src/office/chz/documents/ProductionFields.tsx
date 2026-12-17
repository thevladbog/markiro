import { addCalendarDays, shelfLifeExpiryDate } from "@markiro/domain";
import { Input, Select } from "@markiro/ui";
import { useTranslation } from "react-i18next";

import type { ChzDirectPreview, ChzSubmissionParameters } from "../../../host/chz-direct.js";
import {
  certificateKinds,
  chzCertificateSchema,
  productionValues,
} from "../../../host/protocol.js";
import { civilDaysBetween, civilToday, isCivilDate } from "../../../lib/civil-date.js";
import { validDocumentDate } from "../../products/product-form.js";

const locations = ["beer", "softdrinks", "nabeer"];
const veterinary = ["milk", "seafood", "petfood", "conserve", "sweets", "meat", "frozen"];
const noCertificate = ["bio", "vetpharma"];
const guid = /^(?!0{8}-0{4}-0{4}-0{4}-0{12}$)[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const validNumber = (text: string) => chzCertificateSchema.shape.number.safeParse(text).success;
const validDate = (text: string) => validDocumentDate("STATE_REGISTRATION_CERTIFICATE", text);

const emptyDraft = {
  productionDate: "",
  expirationDate: "",
  expirationTime: "",
  alcoholVolume: "",
  kpp: "",
  fiasId: "",
  documentNumber: "",
  documentDate: "",
  tnved: "",
  batchNumber: "",
  vsdNumber: "",
  wellNumber: "",
  licenceNumber: "",
  licenceDate: "",
};
export type Draft = typeof emptyDraft & {
  certificate?: NonNullable<ChzSubmissionParameters["certificate"]>;
};

export function productionDraft(data?: ChzDirectPreview, reportedDate?: string): Draft {
  const productionDate = reportedDate ?? data?.productionDate ?? "";
  return {
    ...emptyDraft,
    ...productionValues(data?.defaults),
    productionDate,
    expirationDate: data?.shelfLifeDays
      ? shelfLifeExpiryDate(productionDate, data.shelfLifeDays)
      : "",
  };
}

// True API §4.1.4.1 permits tomorrow. SUZ §4.4.11.1 only accepts today or earlier.
function dateLimits(application: boolean, today: string) {
  return application
    ? { min: "0001-01-01", max: today }
    : {
        min: String(Number(today.slice(0, 4)) - 20) + today.slice(4),
        max: addCalendarDays(today, 1),
      };
}

function needsBatch(start: string, end: string) {
  if (!isCivilDate(start)) return false;
  return (
    start >= "2027-03-01" ||
    (start >= "2026-11-01" && isCivilDate(end) && civilDaysBetween(start, end) >= 40)
  );
}

function validBatch(batch: string, productionDate: string) {
  return !(
    !/^\d{20}[0-9A-Za-z/.,-]{1,12}$/u.test(batch) ||
    batch.slice(14, 20) !== productionDate.slice(2).replaceAll("-", "")
  );
}

/** Send only fields relevant to this operation and this shift's original group. */
export function productionParameters(
  data: ChzDirectPreview,
  application: boolean,
  draft: Draft,
  today = civilToday("Europe/Moscow"),
): ChzSubmissionParameters | null {
  const { group } = data;
  const { productionDate } = draft;
  const { min, max } = dateLimits(application, today);
  if (!isCivilDate(productionDate) || productionDate < min || productionDate > max) return null;
  if (application) {
    if (data.flow === "external_application") return null;
    const { expirationDate, expirationTime, kpp, fiasId, documentDate } = draft;
    if (!isCivilDate(expirationDate) || expirationDate < productionDate) return null;
    if (group === "chemistry" && expirationDate <= today) return null;
    const result: ChzSubmissionParameters = { productionDate, expirationDate };
    if (group === "beer" || group === "chemistry") {
      const alcohol = draft.alcoholVolume.trim().replace(",", ".");
      if (!/^\d{1,2}(?:\.\d)?$/u.test(alcohol)) return null;
      result.alcoholVolume = alcohol;
    }
    if (locations.includes(group)) {
      if (data.inn.length === 10) {
        if (!/^\d{9}$/u.test(kpp)) return null;
        result.kpp = kpp;
      } else {
        if (!guid.test(fiasId)) return null;
        result.fiasId = fiasId;
      }
    }
    if (group === "beer") {
      if (!validNumber(draft.documentNumber) || !validDate(documentDate)) return null;
      result.documentNumber = draft.documentNumber.trim();
      result.documentDate = documentDate;
    }
    if (group === "milk") {
      if (expirationTime) result.expirationTime = expirationTime;
      const batch = draft.batchNumber.trim();
      if (batch || needsBatch(productionDate, expirationDate)) {
        if (!validBatch(batch, productionDate)) return null;
        result.batchNumber = batch;
      }
    }
    return result;
  }
  if (data.flow === "automatic" || !/^\d{10}$/u.test(draft.tnved)) return null;
  const result: ChzSubmissionParameters = { productionDate, tnved: draft.tnved };
  const cert = draft.certificate ?? data.certificate;
  if (!noCertificate.includes(group) && cert?.kind) {
    if (!validNumber(cert.number) || !validDocumentDate(cert.kind, cert.date)) return null;
    result.certificate = { ...cert, number: cert.number.trim() };
  }
  if (veterinary.includes(group) && draft.vsdNumber.trim()) {
    if (!guid.test(draft.vsdNumber.trim())) return null;
    result.vsdNumber = draft.vsdNumber.trim().toLowerCase();
  }
  if (group === "water" && (draft.wellNumber || draft.licenceNumber || draft.licenceDate)) {
    if (
      !validNumber(draft.wellNumber) ||
      !validNumber(draft.licenceNumber) ||
      !validDate(draft.licenceDate)
    )
      return null;
    result.wellNumber = draft.wellNumber.trim();
    result.licenceNumber = draft.licenceNumber.trim();
    result.licenceDate = draft.licenceDate;
  }
  return result;
}

export function ProductionFields({
  data,
  application,
  draft,
  reportedDate,
  onChange,
}: {
  data: ChzDirectPreview;
  application: boolean;
  draft: Draft;
  reportedDate: string | undefined;
  onChange: (value: Draft) => void;
}) {
  const { t } = useTranslation();
  const { group } = data;
  const today = civilToday("Europe/Moscow");
  const limits = dateLimits(application, today);
  function errorFor(key: keyof typeof emptyDraft) {
    const value = draft[key];
    if (
      key === "productionDate" &&
      (!isCivilDate(value) || value < limits.min || value > limits.max)
    )
      return application ? "invalidReportDate" : "invalidIntroDate";
    if (!value) return;
    if (key === "tnved" && !/^\d{10}$/u.test(value)) return "invalidTnved";
    if (key === "kpp" && !/^\d{9}$/u.test(value)) return "invalidKpp";
    if ((key === "vsdNumber" || key === "fiasId") && !guid.test(value.trim())) return "invalidId";
    if (key === "alcoholVolume" && !/^\d{1,2}(?:[.,]\d)?$/u.test(value.trim()))
      return "invalidVolume";
    if (key === "expirationDate" && group === "chemistry" && value <= today)
      return "expiredChemistry";
    if (key === "expirationDate" && value < draft.productionDate) return "invalidExpiration";
    if (key === "batchNumber" && !validBatch(value.trim(), draft.productionDate))
      return "invalidBatch";
    if ((key === "documentDate" || key === "licenceDate") && !validDate(value))
      return "invalidDate";
  }
  const input = (key: keyof typeof emptyDraft) => ({
    label: t("office.chzDirect." + key),
    value: draft[key],
    ...(errorFor(key) ? { error: t("office.chzDirect." + errorFor(key)) } : {}),
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      onChange({ ...draft, [key]: event.target.value }),
  });
  const productionInput = (
    <Input
      type="date"
      {...limits}
      {...input("productionDate")}
      hint={t(application ? "office.chzDirect.dateReportHint" : "office.chzDirect.dateIntroHint")}
      onChange={(event) => {
        const productionDate = event.target.value;
        const days = data.shelfLifeDays;
        const recalculate =
          days && draft.expirationDate === shelfLifeExpiryDate(draft.productionDate, days);
        onChange({
          ...draft,
          productionDate,
          ...(recalculate ? { expirationDate: shelfLifeExpiryDate(productionDate, days) } : {}),
        });
      }}
    />
  );
  if (application)
    return (
      <div className="chz-production-fields">
        <p className="office-note">
          {t(group === "beer" ? "office.chzDirect.beerHelp" : "office.chzDirect.applyHelp")}
        </p>
        {productionInput}
        <Input
          type="date"
          min={group === "chemistry" ? addCalendarDays(today, 1) : draft.productionDate}
          {...input("expirationDate")}
        />
        {group === "milk" && (
          <>
            <Input type="time" {...input("expirationTime")} hint={t("office.chzDirect.timeHint")} />
            <Input
              maxLength={32}
              {...input("batchNumber")}
              hint={t(
                needsBatch(draft.productionDate, draft.expirationDate)
                  ? "office.chzDirect.requiredBatch"
                  : "office.chzDirect.batchHint",
              )}
            />
          </>
        )}
        {(group === "beer" || group === "chemistry") && (
          <Input inputMode="decimal" {...input("alcoholVolume")} />
        )}
        {locations.includes(group) && (
          <div className={group === "beer" ? undefined : "chz-production-fields__full"}>
            {data.inn.length === 10 ? (
              <Input inputMode="numeric" maxLength={9} {...input("kpp")} />
            ) : (
              <Input maxLength={36} {...input("fiasId")} />
            )}
          </div>
        )}
        {group === "beer" && (
          <>
            <Input maxLength={255} {...input("documentNumber")} />
            <Input type="date" {...input("documentDate")} />
          </>
        )}
      </div>
    );
  const certificate = draft.certificate ?? data.certificate ?? { kind: "", number: "", date: "" };
  const update = (patch: Partial<typeof certificate>) =>
    onChange({ ...draft, certificate: { ...certificate, ...patch } });
  return (
    <div className="chz-production-fields">
      <p className="office-note">{t("office.chzDirect.introHelp")}</p>
      {productionInput}
      <Input inputMode="numeric" maxLength={10} {...input("tnved")} />
      {group === "milk" && <p className="office-note">{t("office.chzDirect.milkDate")}</p>}
      {reportedDate && reportedDate !== draft.productionDate && (
        <p className="office-note">
          {t("office.chzDirect.changedDate", { date: reportedDate.split("-").reverse().join(".") })}
        </p>
      )}
      {!noCertificate.includes(group) && (
        <>
          <div className="chz-production-fields__full">
            <Select
              label={t("office.chzDirect.certificate")}
              value={certificate.kind}
              onValueChange={(kind) => update({ kind })}
              options={[
                { value: "", label: t("office.chzDirect.noCertificate") },
                ...certificateKinds.map((value) => ({
                  value,
                  label: t("office.chzDirect.certificateKind." + value),
                })),
              ]}
              {...(data.certificate ? { hint: t("office.chzDirect.overrideHint") } : {})}
            />
          </div>
          {certificate.kind !== "" && (
            <>
              <Input
                label={t("office.chzDirect.certificateNumber")}
                maxLength={255}
                value={certificate.number}
                onChange={(event) => update({ number: event.target.value })}
              />
              <Input
                type="date"
                label={t("office.chzDirect.certificateDate")}
                value={certificate.date}
                onChange={(event) => update({ date: event.target.value })}
                {...(certificate.date && !validDocumentDate(certificate.kind, certificate.date)
                  ? { error: t("office.chzDirect.invalidDate") }
                  : {})}
              />
            </>
          )}
        </>
      )}
      {veterinary.includes(group) && (
        <div className="chz-production-fields__full">
          <Input {...input("vsdNumber")} maxLength={36} hint={t("office.chzDirect.vsdHint")} />
        </div>
      )}
      {group === "water" && (
        <>
          <p className="office-note">{t("office.chzDirect.groundwater")}</p>
          <div className="chz-production-fields__full">
            <Input {...input("wellNumber")} maxLength={255} />
          </div>
          <Input {...input("licenceNumber")} maxLength={255} />
          <Input {...input("licenceDate")} type="date" />
        </>
      )}
    </div>
  );
}
