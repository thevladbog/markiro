import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button, VisuallyHidden } from "@markiro/ui";
import type { OperationsDecisionItem } from "@markiro/platform-contracts";

const PAGE_SIZE = 6;

function describeDecision(item: OperationsDecisionItem, t: TFunction) {
  switch (item.kind) {
    case "overdue_invoice":
      return {
        reason: t("overview.decisions.overdue", { number: item.invoiceNumber }),
        date: item.dueAt,
        action: t("overview.decisions.openInvoice"),
        to: "/invoices/" + item.invoiceId,
      };
    case "subscription_ending":
      return {
        reason: t("overview.decisions.subscription"),
        date: item.endsAt,
        action: t("overview.decisions.openSubscription"),
        to: "/tenants/" + encodeURIComponent(item.tenantId) + "#tenant-subscription",
      };
    case "billing_readiness":
      return {
        reason: item.missing.map((missing) => t("overview.decisions." + missing)).join(". "),
        date: null,
        action: t("overview.decisions.check"),
        to:
          item.party === "tenant"
            ? "/tenants/" + encodeURIComponent(item.tenantId) + "?tab=legal"
            : "/settings/organization",
      };
  }
}

export function DecisionQueue({
  items,
  locale,
}: {
  items: OperationsDecisionItem[];
  locale: string;
}) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const firstRevealed = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (limit > PAGE_SIZE) firstRevealed.current?.focus();
  }, [limit]);
  const format = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Europe/Moscow",
  });
  if (items.length === 0) {
    return <p className="overview-empty">{t("overview.decisions.empty")}</p>;
  }
  return (
    <>
      <ol className="decision-queue">
        {items.slice(0, limit).map((item, index) => {
          const { reason, date, action, to } = describeDecision(item, t);
          return (
            <li key={item.id}>
              <Link
                ref={index === limit - PAGE_SIZE ? firstRevealed : undefined}
                className="decision-queue__link"
                to={to}
              >
                <strong>{item.tenantName ?? t("shell.organization")}</strong>
                <span className="decision-queue__reason">
                  <VisuallyHidden>{t("overview.severity." + item.severity)}. </VisuallyHidden>
                  {reason}
                </span>
                {date ? <time dateTime={date}>{format.format(new Date(date))}</time> : null}
                <span className="decision-queue__action">{action}</span>
              </Link>
            </li>
          );
        })}
      </ol>
      {items.length > limit && (
        <Button variant="secondary" onClick={() => setLimit(limit + PAGE_SIZE)}>
          {t("overview.decisions.more", { count: Math.min(PAGE_SIZE, items.length - limit) })}
        </Button>
      )}
    </>
  );
}
