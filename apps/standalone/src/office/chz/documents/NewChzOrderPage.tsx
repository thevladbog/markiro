import {
  Alert,
  Badge,
  Button,
  Card,
  Combobox,
  DefinitionGrid,
  Input,
  PageHeader,
  Select,
  Textarea,
} from "@markiro/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";

import { HostError } from "../../../host/client.js";
import { ChzError } from "../../../host/chz-aggregation.js";
import type { ChzOrder, CreateChzOrder } from "../../../host/chz-documents.js";
import type { OfficeProduct } from "../../../host/protocol.js";
import { FormDialog } from "../../FormDialog.js";
import { useProductGroups } from "../../catalog-queries.js";
import { officeKeys, useOfficeQuery } from "../../office-query.js";
import { useOfficeSession } from "../../office-session.js";
import { LoadError } from "../../page-state.js";
import { groupLabel } from "../../products/product-list.js";
import { activeFirstByName } from "../../records.js";
import { CatalogStatus } from "../CatalogStatus.js";
import { useChzAccess } from "../access.js";
import {
  chzErrorCode,
  orderErrorText,
  readChzOrderConnection,
  useChzConnectionKey,
} from "../connection.js";
import { orderFormat, serialNumbers } from "./model.js";
import {
  Contour,
  DOCUMENTS_PATH,
  DOCUMENTS_QUERY,
  RegistryBack,
  codeOrderKey,
  count,
} from "./shared.js";

const MAX_ORDER_QUANTITY = 150_000;
const RELEASE_METHODS = ["PRODUCTION", "IMPORT"] as const;
const PAYMENT_TYPES = ["1", "2"] as const;
const SERIAL_MODES = ["operator", "own"] as const;

function unsupportedGroupHint(code: number) {
  if ([3, 12, 16].includes(code)) return "office.chzDocuments.form.tobaccoOrder";
  if (code === 7) return "office.chzDocuments.form.pharmaOrder";
  if ([11, 14, 38].includes(code)) return "office.chzDocuments.form.checkGroup";
  return "office.chzDocuments.form.checkHost";
}

interface ReviewedOrder {
  request: CreateChzOrder;
  productName: string;
  gtin: string;
  productGroup: string;
  participantInn: string;
  formatName?: string | undefined;
}

export function NewChzOrderPage() {
  const access = useChzAccess();
  // Only the first successful license read opens the form. A later host
  // revision can suspend exchange without discarding the draft or its review.
  const [opened, setOpened] = useState(access.allowed);
  if (access.allowed && !opened) setOpened(true);
  if (!opened && !access.allowed)
    return (
      <div className="chz-documents">
        <RegistryBack />
        {access.notice}
      </div>
    );
  return <NewChzOrderForm access={access} />;
}

function NewChzOrderForm({ access }: { access: ReturnType<typeof useChzAccess> }) {
  const { t } = useTranslation();
  const serialHintId = useId();
  const session = useOfficeSession();
  const location = useLocation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const settingsKey = useChzConnectionKey();
  // Freeze the settings of this form. A changed contour requires a new review.
  const [connection] = useState(() => readChzOrderConnection(settingsKey));
  const products = useOfficeQuery(officeKeys.products, (api, token) => api.listProducts(token));
  const groups = useProductGroups();
  const [productId, selectProduct] = useState<string>();
  const [quantityText, setQuantity] = useState("");
  const [releaseMethod, setReleaseMethod] = useState<CreateChzOrder["releaseMethod"]>("PRODUCTION");
  const [paymentType, setPaymentType] = useState<(typeof PAYMENT_TYPES)[number]>("2");
  const [serialMode, setSerialMode] = useState<(typeof SERIAL_MODES)[number]>("operator");
  const [ownSerials, setOwnSerials] = useState("");
  const [selectedFormat, setFormat] = useState<string>("");
  const [review, setReview] = useState<ReviewedOrder>();
  const [saveError, setSaveError] = useState<string>();

  const availableProducts = activeFirstByName<OfficeProduct>(
    (products.data ?? []).filter((product) => !product.archived && product.demo !== true),
  );
  const product = availableProducts.find((item) => item.id === productId);
  const options = useOfficeQuery(
    ["office", "chz-order-options", productId, product?.chzProductGroupCode, product?.gtin14],
    (api, token) => api.getChzOrderOptions(token, productId ?? ""),
    { enabled: product !== undefined && product.chzProductGroupCode !== null },
  );
  const rules = options.isSuccess ? options.data : undefined;
  const formats = rules?.formats ?? [];
  const templateId = orderFormat(formats, Number(selectedFormat));
  const quantityDigits = quantityText.replace(/[\u0020\u00a0\u202f]/gu, "");
  const quantity = /^\d+$/u.test(quantityDigits) ? Number(quantityDigits) : 0;
  const validQuantity = quantity > 0 && quantity <= MAX_ORDER_QUANTITY;
  const chosenFormat = formats.find((option) => option.templateId === templateId);
  const serialLength =
    chosenFormat === undefined ? 0 : (chosenFormat.serialLength ?? rules?.serialLength ?? 0);
  const paymentSelectable = rules?.paymentSelectable !== false;
  const optionsError = options.error instanceof HostError ? options.error : null;
  const unsupported = chzErrorCode(options.error) === "unsupported_chz_group";
  const groupCode = product?.chzProductGroupCode;
  const serials =
    serialMode === "own" ? serialNumbers(ownSerials, quantity, serialLength) : { numbers: [] };
  const error = serialLength > 0 && "error" in serials ? serials.error : undefined;
  const formatHint =
    templateId === 46 || templateId === 47
      ? t(`office.chzDocuments.form.formatHint.${templateId}`)
      : undefined;
  const participantInn = rules?.participantInn ?? null;
  const missingInn =
    optionsError?.field === "participantInn" || (rules !== undefined && !participantInn);
  const orderReady =
    access.allowed &&
    connection !== null &&
    product !== undefined &&
    rules !== undefined &&
    rules.productId === product.id &&
    rules.gtin === product.gtin14 &&
    !options.isFetching &&
    Boolean(participantInn) &&
    validQuantity &&
    templateId !== undefined &&
    "numbers" in serials;

  function formatLabel(format: { templateId: number; name: string }): string {
    return format.templateId === 46 || format.templateId === 47
      ? t(`office.chzDocuments.form.formatName.${format.templateId}`)
      : format.name;
  }

  function openReview() {
    if (!orderReady || !("numbers" in serials) || templateId === undefined) return;
    setSaveError(undefined);
    setReview({
      request: {
        id: crypto.randomUUID(),
        productId: product.id,
        environment: connection.environment,
        omsId: connection.omsId,
        quantity,
        templateId,
        releaseMethod,
        paymentType: !paymentSelectable ? null : paymentType === "1" ? 1 : 2,
        serialNumbers: serials.numbers,
      },
      productName: product.name,
      gtin: rules.gtin,
      productGroup: rules.productGroup,
      participantInn: rules.participantInn,
      formatName:
        formats.length > 1 && chosenFormat !== undefined ? formatLabel(chosenFormat) : undefined,
    });
  }

  async function sendOrder() {
    if (!access.allowed || review === undefined || connection === null) return;
    setSaveError(undefined);
    let order: ChzOrder;
    try {
      order = await session.call((token) => session.api.createChzOrder(token, review.request));
    } catch (failure) {
      setSaveError(
        chzErrorCode(failure) === "unsupported_chz_group"
          ? t("office.chzDocuments.form.unsupportedGroup")
          : orderErrorText(t, failure),
      );
      return;
    }
    let outcome: { submitNotice?: string; remoteOrderId?: string } = {};
    if (
      order.gtin !== review.gtin ||
      order.participantInn !== review.participantInn ||
      order.productGroup !== review.productGroup ||
      order.templateId !== review.request.templateId ||
      order.paymentType !== review.request.paymentType
    ) {
      outcome = { submitNotice: t("office.chzDocuments.error.reviewChanged") };
    } else if (order.status === "reserved") {
      try {
        order = await session.call((token) =>
          session.api.submitChzOrder(token, order.id, connection),
        );
      } catch (failure) {
        const remoteId = failure instanceof ChzError ? failure.remoteOrderId : undefined;
        outcome = {
          submitNotice: orderErrorText(t, failure),
          ...(remoteId === undefined ? {} : { remoteOrderId: remoteId }),
        };
      }
    }
    if (outcome.submitNotice === undefined) client.setQueryData(codeOrderKey(order.id), order);
    void client.invalidateQueries({ queryKey: DOCUMENTS_QUERY });
    const origin: unknown = location.state;
    const chzRegistry =
      origin !== null && typeof origin === "object" && "chzRegistry" in origin
        ? origin.chzRegistry
        : `${DOCUMENTS_PATH}?tab=order`;
    void navigate(`${DOCUMENTS_PATH}/orders/${order.id}`, {
      replace: true,
      state: { chzRegistry, ...outcome },
    });
  }

  const cancel = () => {
    const state: unknown = location.state;
    const list =
      state !== null && typeof state === "object" && "chzRegistry" in state
        ? state.chzRegistry
        : null;
    const target =
      typeof list === "string" && (list === DOCUMENTS_PATH || list.startsWith(DOCUMENTS_PATH + "?"))
        ? list
        : DOCUMENTS_PATH;
    void navigate(target);
  };

  return (
    <div className="chz-documents">
      <RegistryBack />
      <PageHeader title={t("office.chzDocuments.form.title")} />
      {review === undefined && access.notice}
      <form
        className="chz-documents"
        onSubmit={(event) => {
          event.preventDefault();
          openReview();
        }}
        noValidate
      >
        <div className="chz-documents__columns">
          <Card className="chz-documents__card">
            <section className="chz-documents__form-block">
              <h2>{t("office.chzDocuments.form.productTitle")}</h2>
              {products.isError && (
                <LoadError error={products.error} onRetry={() => void products.refetch()} />
              )}
              <Combobox
                label={t("office.chzDocuments.form.product")}
                placeholder={t("office.chzDocuments.form.selectProduct")}
                searchPlaceholder={t("office.chzDocuments.form.searchProduct")}
                emptyText={t("office.chzDocuments.form.noProducts")}
                loadingText={t("office.common.loading")}
                loading={products.isPending}
                options={availableProducts.map((item) => ({
                  value: item.id,
                  label: item.name,
                  description: item.gtin14,
                }))}
                {...(productId === undefined ? {} : { value: productId })}
                onValueChange={(id) => {
                  selectProduct(id);
                  setFormat("");
                }}
              />
              {product !== undefined && (
                <div className="chz-documents__product-meta">
                  <span className="font-mono">GTIN {product.gtin14}</span>
                  {product.chzProductGroupCode !== null && (
                    <Badge>{groupLabel(groups.data, product.chzProductGroupCode, t)}</Badge>
                  )}
                </div>
              )}
              {access.allowed && product !== undefined && connection !== null && (
                <CatalogStatus
                  key={product.gtin14}
                  gtin={product.gtin14}
                  environment={connection.environment}
                  inOrder
                />
              )}
              {product?.chzProductGroupCode === null && (
                <Alert tone="warn" title={t("office.chzDocuments.form.missingGroupTitle")}>
                  {t("office.chzDocuments.form.missingGroup")}{" "}
                  <Link to={`/products?product=${encodeURIComponent(product.id)}`}>
                    {t("office.chzDocuments.openProduct")}
                  </Link>
                </Alert>
              )}
              {options.isError &&
                product !== undefined &&
                groupCode != null &&
                !missingInn &&
                (unsupported ? (
                  <Alert tone="warn" title={t("office.chzDocuments.form.unsupportedGroup")}>
                    {t(unsupportedGroupHint(groupCode))}{" "}
                    <Link to={`/products?product=${encodeURIComponent(product.id)}`}>
                      {t("office.chzDocuments.openProduct")}
                    </Link>
                  </Alert>
                ) : optionsError?.code === "conflict" ? (
                  <Alert tone="error">{t("office.chzDocuments.form.optionsConflict")}</Alert>
                ) : (
                  <LoadError error={options.error} onRetry={() => void options.refetch()} />
                ))}
              {rules !== undefined && formats.length === 0 && (
                <Alert tone="warn">{t("office.chzDocuments.form.noFormatRule")}</Alert>
              )}
              {missingInn && (
                <Alert tone="warn">
                  {t("office.chzDocuments.form.missingInn")}{" "}
                  <Link to="/org">{t("office.chzDocuments.openOrg")}</Link>
                </Alert>
              )}
            </section>
            <section className="chz-documents__form-block">
              <h2>{t("office.chzDocuments.form.parameters")}</h2>
              <div className="chz-documents__form-fields">
                <Input
                  label={t("office.chzDocuments.form.quantity")}
                  inputMode="numeric"
                  value={quantityText}
                  onChange={(event) => setQuantity(event.target.value)}
                  {...(quantityText !== "" && !validQuantity
                    ? {
                        error: t("office.chzDocuments.form.quantityError", {
                          maximum: count(MAX_ORDER_QUANTITY),
                        }),
                      }
                    : {})}
                />
                <Select
                  label={t("office.chzDocuments.form.codeType")}
                  value="UNIT"
                  options={[{ value: "UNIT", label: t("office.chzDocuments.unit") }]}
                />
                <Select
                  label={t("office.chzDocuments.form.release")}
                  value={releaseMethod}
                  options={RELEASE_METHODS.map((value) => ({
                    value,
                    label: t(`office.chzDocuments.release.${value}`),
                  }))}
                  onValueChange={(value) => setReleaseMethod(value)}
                />
                <Select
                  label={t("office.chzDocuments.form.serials")}
                  value={serialMode}
                  options={SERIAL_MODES.map((value) => ({
                    value,
                    label: t(`office.chzDocuments.serials.${value}`),
                  }))}
                  onValueChange={(value) => setSerialMode(value)}
                />
                {paymentSelectable && !unsupported && (
                  <Select
                    label={t("office.chzDocuments.form.payment")}
                    value={paymentType}
                    options={PAYMENT_TYPES.map((value) => ({
                      value,
                      label: t(`office.chzDocuments.payment.${value}`),
                    }))}
                    onValueChange={(value) => setPaymentType(value)}
                  />
                )}
                {formats.length > 1 && (
                  <Combobox
                    label={t("office.chzDocuments.form.format")}
                    value={selectedFormat}
                    onValueChange={setFormat}
                    placeholder={t("office.chzDocuments.form.selectFormat")}
                    searchPlaceholder={t("office.chzDocuments.form.format")}
                    emptyText={t("office.chzDocuments.form.noFormatRule")}
                    loadingText={t("office.common.loading")}
                    options={formats.map((format) => ({
                      value: String(format.templateId),
                      label: formatLabel(format),
                      ...(format.templateId === 46 || format.templateId === 47
                        ? {
                            description: t(
                              `office.chzDocuments.form.formatHint.${format.templateId}`,
                            ),
                          }
                        : {
                            description: t("office.chzDocuments.form.formatDetails", {
                              id: format.templateId,
                              length: format.serialLength ?? rules?.serialLength,
                            }),
                          }),
                    }))}
                  />
                )}
              </div>
              {formatHint !== undefined && <p className="chz-documents__muted">{formatHint}</p>}
              {serialMode === "own" && (
                <div>
                  <Textarea
                    label={t("office.chzDocuments.form.ownSerials")}
                    value={ownSerials}
                    onChange={(event) => setOwnSerials(event.target.value)}
                    aria-describedby={serialHintId}
                    aria-invalid={ownSerials !== "" && error !== undefined && validQuantity}
                    rows={5}
                  />
                  <p id={serialHintId} className="chz-documents__muted">
                    {ownSerials !== "" && error !== undefined && validQuantity
                      ? t(`office.chzDocuments.form.serialErrors.${error}`, {
                          length: serialLength,
                        })
                      : serialLength === 0
                        ? t(
                            formats.length > 1
                              ? "office.chzDocuments.form.chooseFormatForSerials"
                              : "office.chzDocuments.form.chooseProductForSerials",
                          )
                        : t("office.chzDocuments.form.ownSerialsHint", { length: serialLength })}
                  </p>
                </div>
              )}
            </section>
          </Card>
          <Card
            className="chz-documents__card"
            title={t("office.chzDocuments.form.summary")}
            titleAs="h2"
          >
            <div className="chz-documents__form-block">
              <p className="chz-documents__summary-count">{count(validQuantity ? quantity : 0)}</p>
              <p className="chz-documents__summary-text">
                {t("office.chzDocuments.form.summaryCount")}
              </p>
            </div>
            <div className="chz-documents__form-block">
              <p className="chz-documents__summary-text">{t("office.chzDocuments.form.target")}</p>
              {connection === null ? (
                <Alert tone="warn">
                  {t("office.chzDocuments.form.noConnection")}{" "}
                  <Link to="/chz">{t("office.chzDocuments.configure")}</Link>
                </Alert>
              ) : (
                <span>
                  <Contour environment={connection.environment} />
                </span>
              )}
              {participantInn && (
                <span className="font-mono">
                  {t("office.chz.settingsInn", { inn: participantInn })}
                </span>
              )}
              {connection !== null && (
                <Link to="/chz">{t("office.chzDocuments.form.changeContour")}</Link>
              )}
            </div>
            {rules !== undefined && (!paymentSelectable || paymentType === "2") && (
              <div className="chz-documents__form-block">
                <p className="chz-documents__summary-text">
                  {t(
                    !paymentSelectable
                      ? "office.chzDocuments.form.noPaymentChoice"
                      : rules.productGroup === "chemistry"
                        ? "office.chzDocuments.form.applicationReport"
                        : "office.chzDocuments.form.externalApplicationReport",
                  )}
                </p>
              </div>
            )}
          </Card>
        </div>
        <div className="chz-documents__footer">
          <Button variant="secondary" onClick={cancel}>
            {t("office.common.cancel")}
          </Button>
          <Button type="submit" disabled={!orderReady}>
            {t("office.chzDocuments.form.review")}
          </Button>
        </div>
      </form>
      {review !== undefined && (
        <FormDialog
          title={t("office.chzDocuments.form.confirmTitle")}
          width={570}
          onClose={() => {
            setReview(undefined);
            setSaveError(undefined);
          }}
          onSubmit={sendOrder}
          submitDisabled={!access.allowed}
          submitLabel={t("office.chzDocuments.form.submit")}
          alert={
            access.notice ??
            (saveError === undefined ? undefined : <Alert tone="error">{saveError}</Alert>)
          }
        >
          <DefinitionGrid
            layout="rows"
            items={[
              {
                id: "product",
                term: t("office.chzDocuments.form.productTitle"),
                description: review.productName,
              },
              { id: "gtin", term: "GTIN", description: review.gtin, mono: true },
              {
                id: "inn",
                term: t("office.chzDocuments.inn"),
                description: review.participantInn,
                mono: true,
              },
              {
                id: "environment",
                term: t("office.chzDocuments.columns.environment"),
                description: <Contour environment={review.request.environment} />,
              },
              {
                id: "quantity",
                term: t("office.chzDocuments.form.quantity"),
                description: count(review.request.quantity),
              },
              {
                id: "type",
                term: t("office.chzDocuments.form.codeType"),
                description: t("office.chzDocuments.unit"),
              },
              ...(review.formatName === undefined
                ? []
                : [
                    {
                      id: "format",
                      term: t("office.chzDocuments.form.format"),
                      description: review.formatName,
                    },
                  ]),
              {
                id: "release",
                term: t("office.chzDocuments.form.release"),
                description: t(`office.chzDocuments.release.${review.request.releaseMethod}`),
              },
              {
                id: "serials",
                term: t("office.chzDocuments.form.serials"),
                description: t(
                  `office.chzDocuments.serials.${review.request.serialNumbers.length > 0 ? "own" : "operator"}`,
                ),
              },
              {
                id: "payment",
                term: t("office.chzDocuments.form.payment"),
                description:
                  review.request.paymentType === null
                    ? t("office.chzDocuments.form.noPaymentChoice")
                    : t(`office.chzDocuments.payment.${review.request.paymentType}`),
              },
            ]}
          />
        </FormDialog>
      )}
    </div>
  );
}
