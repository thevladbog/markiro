import { Select } from "@markiro/ui";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { SsccPool } from "../host/protocol.js";
import "./pool-policy.css";
type Order = SsccPool["order"];
const withPallets: Order[] = ["PBM", "PMB", "BPM", "BMP", "MPB", "MBP"];
const boxes: Order[] = ["BM", "MB"];
export function poolOrderText(order: Order, t: TFunction) {
  return [...order]
    .map((k) => t(k === "B" ? "pool.box" : k === "P" ? "pool.pallet" : "pool.marks"))
    .join(" → ");
}
export function normalizePolicy(
  policy: SsccPool | undefined | null,
  pallets: boolean,
): SsccPool | undefined {
  if (!policy) return undefined;
  if (policy.order.includes("P") === pallets) return policy;
  return {
    ...policy,
    order: pallets
      ? policy.order === "BM"
        ? "PBM"
        : "PMB"
      : policy.order.indexOf("B") < policy.order.indexOf("M")
        ? "BM"
        : "MB",
  };
}
export function PoolPolicy({
  value,
  pallets,
  onChange,
  disabled = false,
  device = false,
}: {
  value: SsccPool | null | undefined;
  pallets: boolean;
  onChange: (value: SsccPool | null) => void;
  disabled?: boolean;
  device?: boolean;
}) {
  const { t } = useTranslation();
  const current = normalizePolicy(value, pallets);
  const orders = pallets ? withPallets : boxes;
  return (
    <div className="pool-policy">
      <Select
        custom
        size={device ? "floor" : "md"}
        label={t("pool.source")}
        value={current?.source ?? "auto"}
        disabled={disabled}
        options={[
          { value: "auto", label: t("pool.automatic") },
          { value: "general", label: t("pool.general") },
          { value: "shift", label: t("pool.shift") },
        ]}
        onValueChange={(source) =>
          onChange(
            source === "general" || source === "shift"
              ? { source, order: current?.order ?? (pallets ? "PBM" : "BM") }
              : null,
          )
        }
      />
      {current && (
        <Select
          custom
          size={device ? "floor" : "md"}
          label={t("pool.order")}
          disabled={disabled}
          value={current.order}
          options={orders.map((order) => ({ value: order, label: poolOrderText(order, t) }))}
          onValueChange={(order) => onChange({ ...current, order })}
        />
      )}
    </div>
  );
}
