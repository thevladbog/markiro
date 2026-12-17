import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Field, Input, Select, Textarea, Checkbox } from "@markiro/ui";
import { agreementOrderSchema, type AgreementOrder } from "@markiro/platform-contracts";
import { listInvoices } from "../billing/api.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";

const plans = ["start", "line", "shop", "factory"] as const;
export function OrderForm({
  busy,
  onSubmit,
  initial,
}: {
  busy: boolean;
  onSubmit: (order: AgreementOrder) => void;
  initial?: AgreementOrder;
}) {
  const { t } = useTranslation();
  const invoices = useQuery({
    queryKey: ["platform", "invoices"],
    queryFn: listInvoices,
    enabled: !initial,
  });
  const options = (invoices.data?.items ?? []).filter(
    (i) =>
      i.status === "issued" &&
      i.applicationMode === "manual" &&
      i.dueDate &&
      new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(new Date(i.dueDate)) >=
        new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(new Date()),
  );
  const [invoiceId, setInvoice] = useState(initial?.invoiceId ?? "");
  const invoice = options.find((i) => i.id === invoiceId);
  const [plan, setPlan] = useState<AgreementOrder["plan"]>(initial?.plan ?? "start");
  const [handheld, setHandheld] = useState(initial?.handheld ?? false);
  const [error, setError] = useState(false);
  const [dirty, setDirty] = useState(false);
  useNavigationGuard(dirty, busy);
  const addon = plan === "line" || plan === "shop";
  return (
    <form
      className="agreement-form"
      onChange={() => setDirty(true)}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const parsed = agreementOrderSchema.safeParse({
          invoiceId,
          tenantId: initial?.tenantId ?? invoice?.tenantId,
          plan,
          site: data.get("site"),
          email: data.get("email"),
          contact: data.get("contact"),
          handheld,
          extras: data.get("extras"),
          adjustments: data.get("adjustments"),
          discount: data.get("discount"),
          services: data.get("services"),
          ...(plan === "factory"
            ? {
                factory: {
                  lines: Number(data.get("lines")),
                  stations: Number(data.get("stations")),
                  office: Number(data.get("office")),
                  price: data.get("basePrice"),
                },
              }
            : {}),
          ...(addon
            ? {
                extraLines: Number(data.get("extraLines")),
                extraStations: Number(data.get("extraStations")),
              }
            : {}),
        });
        setError(!parsed.success);
        if (parsed.success) onSubmit(parsed.data);
      }}
    >
      <Card title={t("agreements.deal.offer")} titleAs="h2">
        <div className="agreement-panel">
          {!initial && (
            <>
              <p>
                {t("agreements.deal.invoiceHint")}{" "}
                <Link to="/invoices">{t("agreements.deal.invoices")}</Link>
              </p>
              {invoices.error ? (
                <Alert tone="error">{t("agreements.deal.listError")}</Alert>
              ) : (
                <Select
                  id="deal-invoice"
                  label={t("agreements.deal.invoice")}
                  value={invoiceId}
                  onValueChange={(id) => {
                    setInvoice(id);
                    setDirty(true);
                  }}
                  options={[
                    { value: "", label: t("agreements.deal.choose") },
                    ...options.map((i) => ({
                      value: i.id,
                      label: [i.number, i.tenantName, i.total + " ₽"].join(" · "),
                    })),
                  ]}
                />
              )}
            </>
          )}
          <div className="agreement-group__grid">
            <div className="agreement-group__wide">
              <Textarea
                id="order-site"
                label={t("agreements.deal.site")}
                rows={2}
                name="site"
                defaultValue={initial?.site ?? ""}
                maxLength={500}
                required
              />
            </div>
            {(["contact", "email"] as const).map((key) => (
              <Field key={key} label={t("agreements.deal." + key)} htmlFor={"order-" + key}>
                <Input
                  id={"order-" + key}
                  name={key}
                  type={key === "email" ? "email" : "text"}
                  defaultValue={initial?.[key] ?? ""}
                  maxLength={key === "email" ? 254 : 500}
                  required
                />
              </Field>
            ))}
            <Select
              className="agreement-group__wide"
              id="deal-plan"
              label={t("agreements.deal.plan")}
              value={plan}
              onValueChange={(v) => {
                setPlan(v);
                setDirty(true);
              }}
              options={plans.map((value) => ({ value, label: t("agreements.deal." + value) }))}
            />
            {plan === "factory" && (
              <>
                {(["lines", "stations", "office"] as const).map((key) => (
                  <Field key={key} label={t("agreements.deal." + key)} htmlFor={"order-" + key}>
                    <Input
                      id={"order-" + key}
                      name={key}
                      defaultValue={initial?.factory?.[key]}
                      type="number"
                      min={1}
                      max={100000}
                      required
                    />
                  </Field>
                ))}
                <Field label={t("agreements.deal.basePrice")} htmlFor="order-base">
                  <Input
                    name="basePrice"
                    id="order-base"
                    defaultValue={initial?.factory?.price}
                    required
                    maxLength={500}
                  />
                </Field>
              </>
            )}
            {addon &&
              (["extraLines", "extraStations"] as const).map((key) => (
                <Field key={key} label={t("agreements.deal." + key)} htmlFor={"order-" + key}>
                  <Input
                    id={"order-" + key}
                    name={key}
                    type="number"
                    min={0}
                    max={10000}
                    defaultValue={initial?.[key] ?? 0}
                    required
                  />
                </Field>
              ))}
            <Field label={t("agreements.deal.discount")} htmlFor="order-discount">
              <Input
                name="discount"
                id="order-discount"
                inputMode="decimal"
                defaultValue={initial?.discount ?? "0"}
                required
              />
            </Field>
            <Checkbox
              label={t("agreements.deal.handheld")}
              checked={handheld}
              onCheckedChange={(checked) => {
                setHandheld(checked);
                setDirty(true);
              }}
            />
          </div>
          {(["extras", "adjustments", "services"] as const).map((key) => (
            <Field key={key} label={t("agreements.deal." + key)} htmlFor={"order-" + key}>
              <Textarea
                rows={2}
                id={"order-" + key}
                name={key}
                defaultValue={initial?.[key] ?? ""}
                placeholder={t("agreements.deal.none")}
                maxLength={500}
                required
              />
            </Field>
          ))}
          {error && <Alert tone="error">{t("agreements.deal.checkOrder")}</Alert>}
          <div className="agreement-transitions">
            <Button type="submit" disabled={busy || (!initial && !invoice)}>
              {t(initial ? "agreements.detail.save" : "agreements.deal.createOrder")}
            </Button>
          </div>
        </div>
      </Card>
    </form>
  );
}
