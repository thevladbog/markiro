import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, DefinitionGrid, Input, RadioGroup, Select } from "@markiro/ui";

import { HostError } from "../../host/client.js";
import type { PoolIssue, PoolDetail } from "../../host/pools.js";
import type { OfficeShift } from "../../host/protocol.js";
import { EntityDrawer } from "../EntityDrawer.js";
import { LoadError } from "../page-state.js";
import { officeKeys, useOfficeMutation, useOfficeQuery } from "../office-query.js";
import {
  fieldNumber,
  issuer,
  ownerName,
  physicalCount,
  poolError,
  requiredBoxes,
  type Registry,
} from "./pool-model.js";

interface IssueProps {
  registry: Registry;
  shift: OfficeShift | null;
  history: number;
  issuedBoxes: number;
  onClose: () => void;
  onReload: () => void;
  onIssued: (pool: PoolDetail) => void;
}

export function PoolIssueDrawer(props: IssueProps) {
  const { t } = useTranslation();
  const license = useOfficeQuery(officeKeys.license, (api, token) => api.getLicense(token), {
    staleTime: 15000,
  });
  const { shift } = props;
  const pallets = (!shift || shift.palletsEnabled) && license.data?.features.pallets === true;
  if (license.isError)
    return <LoadError error={license.error} onRetry={() => void license.refetch()} />;
  if (license.isPending) return <p>{t("office.common.loading")}</p>;
  return <IssueFields {...props} palletsAllowed={pallets} />;
}

function IssueFields({
  registry,
  shift,
  history,
  issuedBoxes,
  palletsAllowed,
  onClose,
  onReload,
  onIssued,
}: IssueProps & { palletsAllowed: boolean }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState(shift?.counterpartyId ?? "");
  const [layout, setLayout] = useState(palletsAllowed ? "kits" : "boxesOnly");
  const [boxText, setBoxText] = useState(() =>
    String(Math.max(0, requiredBoxes(shift) - issuedBoxes) || ""),
  );
  const [palletText, setPalletText] = useState(() =>
    String(Math.ceil(fieldNumber(boxText) / (shift?.palletBoxCapacity ?? 56)) || 1),
  );
  const [capacityText, setCapacityText] = useState(String(shift?.palletBoxCapacity ?? 56));
  const [copyText, setCopyText] = useState("2");
  const [review, setReview] = useState<PoolIssue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const issue = useOfficeMutation((api, token, body: PoolIssue) => api.issuePool(token, body), {
    gcTime: 0,
  });
  const owner = issuer(registry, chosen || null);
  const counter = (digit: number | undefined) =>
    registry.state.counters.find(
      (c) => c.issuerPrefix === owner?.issuerPrefix && c.extension === digit,
    );
  const box = counter(owner?.boxExtension);
  const pallet = counter(owner?.palletExtension);
  const boxOnly = layout === "boxesOnly";
  const palletOnly = layout === "palletsOnly";
  const pallets = boxOnly ? 0 : fieldNumber(palletText);
  const copies = boxOnly ? 0 : fieldNumber(copyText);
  const boxes = palletOnly
    ? 0
    : boxOnly
      ? fieldNumber(boxText)
      : fieldNumber(capacityText) * pallets;
  const unique = boxes + pallets;
  const labels = physicalCount({ boxes, pallets, copies });
  const valid =
    (boxOnly || (pallets > 0 && palletsAllowed && copies >= 1 && copies <= 10)) &&
    (palletOnly || boxes > 0) &&
    unique <= 50_000 &&
    labels <= 100_000;
  const problems = [];
  if (!owner) problems.push(t("office.pools.unknown"));
  else if (!valid) problems.push(t("office.pools.limit"));
  else
    for (const [kind, count, c] of [
      ["box", boxes, box],
      ["pallet", pallets, pallet],
    ] as const) {
      if (!count) continue;
      if (!c) {
        problems.push(t("office.pools.missingCounter"));
        break;
      }
      const left = c.maxSerial + 1 - c.nextSerial;
      if (count > left)
        problems.push(t("office.pools.exhausted", { kind: t("pool." + kind), count: left }));
    }
  const customers = registry.customers.filter((c) => c.sscc && !c.archived);
  const title = shift
    ? t(history ? "office.pools.more" : "office.pools.dedicated")
    : t("office.pools.new");
  const reviewIssue = () => {
    if (!owner || problems.length || review) return Promise.resolve();
    setError(null);
    setReview({
      ...owner,
      shiftId: shift?.id ?? null,
      boxes,
      pallets,
      copies,
      boxStart: box?.nextSerial ?? 0,
      palletStart: pallet?.nextSerial ?? 0,
      requestId: crypto.randomUUID(),
    });
    return Promise.resolve();
  };
  const submit = async () => {
    if (!review || (error && error !== "office.pools.issueUnknown")) return;
    setError(null);
    try {
      const result = await issue.mutateAsync(review);
      onIssued(result);
    } catch (e) {
      setError(
        e instanceof HostError && e.kind === "api" ? poolError(e) : "office.pools.issueUnknown",
      );
    }
  };
  const ranges = review
    ? [
        { id: "box", term: t("office.pools.boxes"), from: review.boxStart, count: review.boxes },
        {
          id: "pallet",
          term: t("office.pools.pallets"),
          from: review.palletStart,
          count: review.pallets,
        },
      ]
        .filter((r) => r.count > 0)
        .map((r) => ({ ...r, description: r.from + "…" + (r.from + r.count - 1), mono: true }))
    : [];
  if (review)
    return (
      <EntityDrawer
        dirty={false}
        cancelLabel={t("office.pools.backToFields")}
        title={t("office.pools.confirm", { count: review.boxes + review.pallets })}
        submitLabel={t("office.pools.issue", { count: review.boxes + review.pallets })}
        onClose={() => setReview(null)}
        onSubmit={submit}
        submitDisabled={error !== null && error !== "office.pools.issueUnknown"}
      >
        <strong>
          {ownerName(registry, review.counterpartyId)} ·{" "}
          {shift ? shift.number : t("office.pools.general")}
        </strong>
        <div className="pool-line">
          <span>{t("office.pools.prefix", { prefix: review.issuerPrefix })}</span>
          {review.boxes > 0 && (
            <span>{t("office.pools.boxDigit", { digit: review.boxExtension })}</span>
          )}
          {review.pallets > 0 && (
            <span>{t("office.pools.palletDigit", { digit: review.palletExtension })}</span>
          )}
        </div>
        <div className="pool-stats">
          <strong>{t("office.pools.different", { count: review.boxes + review.pallets })}</strong>
          <strong>{t("office.pools.labels", { count: physicalCount(review) })}</strong>
        </div>
        <DefinitionGrid layout="rows" items={ranges} />
        <Alert tone="warn">{t("office.pools.reserve")}</Alert>
        {error && (
          <Alert
            tone="error"
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  setReview(null);
                  onReload();
                }}
              >
                {t("office.pools.reload")}
              </Button>
            }
          >
            {t(error)}
          </Alert>
        )}
      </EntityDrawer>
    );
  return (
    <EntityDrawer
      title={title}
      dirty={false}
      submitLabel={t("office.pools.preview")}
      submitDisabled={problems.length > 0}
      onSubmit={reviewIssue}
      onClose={onClose}
    >
      {shift ? (
        <strong>
          {ownerName(registry, owner?.counterpartyId ?? null)} · {shift.number}
        </strong>
      ) : (
        <Select
          label={t("office.pools.owner")}
          options={[
            { value: "", label: registry.orgName },
            ...customers.map((c) => ({ value: c.id, label: c.name })),
          ]}
          value={chosen}
          onValueChange={setChosen}
        />
      )}
      {owner && (
        <div className="pool-line">
          <span>{t("office.pools.prefix", { prefix: owner.issuerPrefix })}</span>
          {!palletOnly && <span>{t("office.pools.boxDigit", { digit: owner.boxExtension })}</span>}
          {!boxOnly && (
            <span>{t("office.pools.palletDigit", { digit: owner.palletExtension })}</span>
          )}
        </div>
      )}
      {palletsAllowed ? (
        <RadioGroup
          className="pool-options"
          label={t("office.pools.layout")}
          options={["kits", "boxesOnly", "palletsOnly"].map((value) => ({
            value,
            label: t("office.pools." + value),
          }))}
          value={layout}
          onValueChange={setLayout}
        />
      ) : (
        !shift && <p className="office-note">{t("office.pools.palletsLicense")}</p>
      )}
      <div className="pool-fields">
        {boxOnly ? (
          <Input
            label={t("office.pools.boxCount")}
            inputMode="numeric"
            mono
            value={boxText}
            onChange={(e) => setBoxText(e.target.value)}
          />
        ) : (
          <>
            <Input
              label={t("office.pools.palletCount")}
              inputMode="numeric"
              mono
              value={palletText}
              onChange={(e) => setPalletText(e.target.value)}
            />
            {!palletOnly && (
              <Input
                label={t("office.pools.capacity")}
                inputMode="numeric"
                mono
                disabled={!!shift}
                value={capacityText}
                onChange={(e) => setCapacityText(e.target.value)}
              />
            )}
            <Input
              label={t("office.pools.copies")}
              inputMode="numeric"
              mono
              value={copyText}
              onChange={(e) => setCopyText(e.target.value)}
            />
          </>
        )}
      </div>
      {valid && (
        <>
          <div className="pool-stats" aria-live="polite">
            <strong>{t("office.pools.different", { count: unique })}</strong>
            <strong>{t("office.pools.labels", { count: labels })}</strong>
          </div>
          <div>
            <strong>{t("office.pools.order")}</strong>
            <p className="office-note">
              {t(
                boxOnly
                  ? "office.pools.boxLayout"
                  : palletOnly
                    ? "office.pools.copiesHint"
                    : "office.pools.composition",
                { copies, boxes: capacityText },
              )}
            </p>
            {!palletOnly &&
              !boxOnly &&
              [1, pallets]
                .filter((n, i) => i === 0 || n > 1)
                .map((n) => (
                  <div key={n} className="pool-line">
                    <code>
                      {(n - 1) * (labels / pallets) + 1}…{n * (labels / pallets)}
                    </code>
                    <span>
                      {t("pool.pallet")} {n} × {copies} → {t("office.pools.boxes")} × {capacityText}
                    </span>
                  </div>
                ))}
          </div>
        </>
      )}
      {problems.map((reason) => (
        <Alert key={reason} tone="error">
          {reason}
        </Alert>
      ))}
      <Alert tone="info">
        {shift
          ? t("office.pools.dedicatedOnly", { number: shift.number })
          : t("office.pools.scopeHint")}
      </Alert>
    </EntityDrawer>
  );
}
