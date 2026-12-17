import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Spinner, StatusChip } from "@markiro/ui";
import {
  platformUuidSchema,
  type OfferPreview as Preview,
  type OfferWorkspaceV4 as OfferWorkspace,
} from "@markiro/platform-contracts";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useParams } from "react-router";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { ApiRequestError } from "../../api/client.js";
import { getOfferWorkspace } from "./api.js";
import { OfferReadiness } from "./OfferReadiness.js";
import { OfferActions } from "./OfferActions.js";
import { OfferDocuments } from "./OfferDocuments.js";
import { OfferPreview, OfferPreviewFrame } from "./OfferPreview.js";
import { OFFER_STATUS_TO_PHASE } from "./OffersPage.js";
import { offerErrorKey } from "./offerPresentation.js";
import { DocumentLine } from "../commerce/DocumentLine.js";
import { Facts, RecordHeader } from "../commerce/Registry.js";
import { registryReturnTo } from "../commerce/registryReturnTo.js";
import { useCommerceFormat } from "../commerce/format.js";

function nextStep({ offer, actions, decision }: OfferWorkspace) {
  if (offer.status === "draft") return "draftStep";
  if (offer.status !== "published") return null;
  if (actions.revise) return "reviseStep";
  if (actions.createInvoice && actions.pay) return "acceptedStep";
  if (actions.createInvoice) return "invoiceStep";
  if (actions.pay) return "paymentStep";
  return decision ? null : "publishedStep";
}

export function OfferDetailPage() {
  const { offerId } = useParams();
  return <OfferDetail key={offerId} offerId={offerId ?? ""} />;
}
function OfferDetail({ offerId }: { offerId: string }) {
  const { t, i18n } = useTranslation();
  const principal = usePlatformPrincipal();
  const location = useLocation();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copyState, setCopyState] = useState<"copied" | "copyError" | null>(null);
  const idValid = platformUuidSchema.safeParse(offerId).success;
  const canRead = principal.capabilities.includes("billing.read");
  const canWrite = principal.capabilities.includes("billing.write");
  const workspace = useQuery({
    queryKey: ["platform", "offers", offerId, "workspace"],
    queryFn: () => getOfferWorkspace(offerId),
    enabled: canRead && idValid,
    refetchOnMount: "always",
  });
  const returnTo = registryReturnTo("/offers", location.state);
  const { money, date } = useCommerceFormat();
  const data = workspace.data;
  const offer = data?.offer;
  const step = data && canWrite ? nextStep(data) : null;
  const accessLost =
    workspace.error instanceof ApiRequestError &&
    [401, 403, 404].includes(workspace.error.status ?? 0);
  return (
    <section className="commerce-record offer-detail">
      {(!offer || accessLost || !canRead) && <Link to={returnTo}>{t("offerWorkspace.back")}</Link>}
      {(location.state as { createdDocument?: unknown } | null)?.createdDocument === "offer" ? (
        <Alert tone="ok">{t("offers.created")}</Alert>
      ) : null}
      {!canRead || !idValid ? (
        <Alert tone="error">{t("offerWorkspace.errors.forbidden")}</Alert>
      ) : workspace.error && (!data || accessLost) ? (
        <>
          <Alert tone="error">{t(offerErrorKey(workspace.error))}</Alert>
          <Button onClick={() => void workspace.refetch()}>{t("offerWorkspace.retry")}</Button>
        </>
      ) : !data || !offer ? (
        <Spinner label={t("shell.routeLoading")} />
      ) : (
        <>
          {workspace.error ? (
            <div>
              <Alert tone="error">{t(offerErrorKey(workspace.error))}</Alert>
              <Button onClick={() => void workspace.refetch()}>{t("offerWorkspace.retry")}</Button>
            </div>
          ) : null}

          <RecordHeader
            title={offer.number ?? t("offerWorkspace.status.draft")}
            back={{ to: returnTo, label: t("offerWorkspace.back") }}
            subtitle={<Link to={"/tenants/" + data.tenant.id}>{data.tenant.name}</Link>}
            status={
              <StatusChip
                phase={OFFER_STATUS_TO_PHASE[offer.status]}
                label={
                  offer.status === "draft"
                    ? t("offerWorkspace.revision", { revision: offer.revision })
                    : t("offerWorkspace.status." + offer.status)
                }
              />
            }
          />
          {offer.status === "draft" && preview && <OfferPreviewFrame preview={preview} />}
          <div className="record-layout">
            <aside
              className="record-side"
              aria-label={t("offers.actionsLabel")}
              id="offer-actions"
              tabIndex={-1}
            >
              <section className="record-task">
                <span className="commerce-kicker">
                  {t(step ? "commerce.nextAction" : "commerce.recordState")}
                </span>
                <h2>{t("offerWorkspace." + (step ?? "step." + offer.status))}</h2>
                <div className="offer-amount">
                  <span>{t("offers.total")}</span>
                  <strong className="receipt-sum">{money(offer.total)}</strong>
                </div>
                {offer.status === "published" && !data.decision && (
                  <p>{t("offerWorkspace.waiting")}</p>
                )}
                {offer.status !== "draft" && offer.status !== "published" && (
                  <p>{t("offerWorkspace.statusNote")}</p>
                )}
                <OfferReadiness workspace={data} canWrite={canWrite} returnTo={returnTo} />
                {offer.status === "draft" && (
                  <OfferPreview
                    offerId={offerId}
                    onPreview={setPreview}
                    onInvalidate={() => setPreview(null)}
                  />
                )}
                {canWrite ? (
                  <OfferActions
                    workspace={data}
                    preview={preview}
                    onPreviewInvalid={() => setPreview(null)}
                    onChanged={() => workspace.refetch()}
                    returnTo={returnTo}
                  />
                ) : (
                  <p className="offer-muted">{t("offerWorkspace.readOnly")}</p>
                )}
              </section>
              {(offer.status !== "draft" || data.decision) && (
                <section className="offer-response">
                  <h2>{t("offerWorkspace.clientDecision")}</h2>
                  {data.decision ? (
                    <div className="offer-decision">
                      <strong>{t(`offerWorkspace.${data.decision.decision}`)}</strong>
                      <time dateTime={data.decision.createdAt}>
                        {date(data.decision.createdAt)}
                      </time>
                      {data.decision.message ? <p>{data.decision.message}</p> : null}
                    </div>
                  ) : (
                    <p className="offer-muted">{t("offerWorkspace.noDecision")}</p>
                  )}
                </section>
              )}
              <section className="offer-history">
                <h2>{t("offerWorkspace.versions")}</h2>
                {data.revisions.length === 0 && (
                  <p className="document-note">
                    {t("offerWorkspace.revision", { revision: offer.revision })}
                  </p>
                )}
                <ul className="offer-revisions">
                  {data.revisions.map((revision) => (
                    <li key={revision.id}>
                      <Link
                        aria-current={revision.id === offer.id ? "page" : undefined}
                        to={`/offers/${revision.id}`}
                        state={{ returnTo }}
                      >
                        {revision.number ?? t("offerWorkspace.status.draft")} (
                        {t("offerWorkspace.revision", { revision: revision.revision })})
                      </Link>
                      <StatusChip
                        phase={OFFER_STATUS_TO_PHASE[revision.status]}
                        label={t("offerWorkspace.status." + revision.status)}
                      />
                      <time dateTime={revision.createdAt}>{date(revision.createdAt)}</time>
                    </li>
                  ))}
                </ul>
              </section>
              <details className="commerce-more offer-technical">
                <summary>{t("offerWorkspace.technical")}</summary>
                <p className="offer-money">{offer.id}</p>
                <Button
                  variant="secondary"
                  onClick={() => {
                    void navigator.clipboard.writeText(offer.id).then(
                      () => setCopyState("copied"),
                      () => setCopyState("copyError"),
                    );
                  }}
                >
                  {t("offerWorkspace.copyId")}
                </Button>
                {copyState ? <p role="status">{t(`offerWorkspace.${copyState}`)}</p> : null}
              </details>
            </aside>
            <div className="record-main">
              <section>
                <h2>{t("offerWorkspace.summary")}</h2>
                <Facts
                  rows={[
                    [t("offerWorkspace.version"), offer.revision],
                    [t("offerWorkspace.createdAt"), date(offer.createdAt)],
                    [
                      t("offerWorkspace.publishedAt"),
                      offer.publishedAt ? date(offer.publishedAt) : t("offerWorkspace.notIssued"),
                    ],
                    [
                      t("offerWorkspace.expiresAt"),
                      offer.expiresAt ? date(offer.expiresAt) : t("offerWorkspace.noExpiry"),
                    ],
                    ...(offer.paidAt
                      ? ([[t("offerWorkspace.paidAt"), date(offer.paidAt)]] as const)
                      : []),
                    ...(data.request
                      ? ([
                          [
                            t("offerWorkspace.request"),
                            <Link to={"/billing-requests/" + data.request.id}>
                              {data.request.number}
                            </Link>,
                          ],
                        ] as const)
                      : []),
                  ]}
                />
              </section>
              <section aria-labelledby="offer-lines-title">
                <h2 id="offer-lines-title">{t("offerWorkspace.lines")}</h2>
                <ol className="document-lines">
                  {offer.lines.map((line) => {
                    const terms = line.commercialTerms;
                    const ru = i18n.language.startsWith("ru");
                    const label = ru
                      ? (terms?.documentNameRu ?? line.nameRu)
                      : (terms?.documentNameEn ?? line.nameEn);
                    const description = ru ? line.descriptionRu : line.descriptionEn;
                    const unit = terms?.billingPeriod
                      ? t("catalog.units." + terms.billingPeriod)
                      : line.unit;
                    const vat =
                      line.vatRate === null
                        ? t("offerWorkspace.noVat")
                        : new Intl.NumberFormat(i18n.language).format(Number(line.vatRate)) +
                          "% (" +
                          t(
                            line.vatIncluded
                              ? "offerWorkspace.vatIncluded"
                              : "offerWorkspace.vatAdded",
                          ) +
                          ")";
                    return (
                      <DocumentLine key={line.id} name={label} amount={money(line.lineTotal)}>
                        {description && <p>{description}</p>}
                        <span>
                          {line.quantity} {unit} × {money(line.agreedUnitPrice)}
                        </span>
                        <span>
                          {line.vatRate === null ? vat : t("offerWorkspace.vat") + " " + vat}
                        </span>
                        {terms?.billingPeriod && (
                          <span>
                            {terms.version === 3 &&
                              date(terms.termStart) + " – " + date(terms.termEnd) + " · "}
                            {t("commercial.activation." + terms.activationRule)}
                          </span>
                        )}
                        {line.priceOverrideReason && (
                          <span>
                            {t("offerWorkspace.priceReason")} · {line.priceOverrideReason}
                          </span>
                        )}
                      </DocumentLine>
                    );
                  })}
                </ol>
              </section>
              <section>
                <h2>{t("offerWorkspace.terms")}</h2>
                <p className="offer-terms">{offer.termsMarkdown ?? t("offerWorkspace.noTerms")}</p>
              </section>
              <OfferDocuments workspace={data} canWrite={canWrite} />
              <section className="offer-party-section">
                <h2>{t("offerWorkspace.parties")}</h2>
                <p className="offer-muted">
                  {t(offer.number ? "offerWorkspace.frozenParties" : "offerWorkspace.draftParties")}
                </p>
                <div className="offer-parties">
                  <OfferParty
                    title={t("offerWorkspace.seller")}
                    party={data.parties.seller}
                    account={data.parties.sellerBankAccount}
                  />
                  <OfferParty
                    title={t("offerWorkspace.buyer")}
                    party={data.parties.buyer}
                    account={data.parties.buyerBankAccount}
                  />
                </div>
              </section>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
function OfferParty({
  title,
  party,
  account,
}: {
  title: string;
  party: OfferWorkspace["parties"]["seller"];
  account: OfferWorkspace["parties"]["sellerBankAccount"];
}) {
  const { t } = useTranslation();
  return (
    <section>
      <h3>{title}</h3>
      {party ? (
        <>
          <strong>{party.fullName}</strong>
          <p>{party.legalAddressRaw}</p>
          <dl className="offer-party-details">
            {party.inn ? (
              <div>
                <dt>{t("offerWorkspace.inn")}</dt>
                <dd>{party.inn}</dd>
              </div>
            ) : null}
            {party.kpp ? (
              <div>
                <dt>{t("legal.fields.kpp")}</dt>
                <dd>{party.kpp}</dd>
              </div>
            ) : null}
            {(party.ogrn ?? party.ogrnip) ? (
              <div>
                <dt>{t(party.ogrn ? "legal.fields.ogrn" : "legal.fields.ogrnip")}</dt>
                <dd>{party.ogrn ?? party.ogrnip}</dd>
              </div>
            ) : null}
          </dl>
        </>
      ) : (
        <p className="offer-muted">{t("offerWorkspace.noRequisites")}</p>
      )}
      {account ? (
        <dl className="offer-party-details">
          <div>
            <dt>{t("offerWorkspace.account")}</dt>
            <dd>{account.settlementAccount}</dd>
          </div>
          <div>
            <dt>{account.bankName}</dt>
            <dd>
              {t("offerWorkspace.bic")} {account.bic}
            </dd>
          </div>
          <div>
            <dt>{t("offerWorkspace.correspondent")}</dt>
            <dd>{account.correspondentAccount}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}
