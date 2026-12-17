import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, SidePanel } from "@markiro/ui";
import type {
  OperatorBillingProfileInputV2,
  OperatorBillingProfileV2,
} from "@markiro/platform-contracts";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import { Facts } from "../commerce/Registry.js";
import { LegalProfileForm } from "../legal/LegalProfileForm.js";

export function SellerProfile({
  profile,
  canWrite,
  busy,
  onEdit,
  onSave,
}: {
  profile: OperatorBillingProfileV2 | null;
  canWrite: boolean;
  busy: boolean;
  onEdit: () => void;
  onSave: (input: OperatorBillingProfileInputV2) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const guard = useNavigationGuard(dirty, busy);
  const close = () => {
    setDirty(false);
    setEditing(false);
  };
  const policy = profile?.taxPolicy;
  const tax =
    policy?.kind === "vat"
      ? t("commercial.seller.vat") +
        " · " +
        new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 2 }).format(
          policy.defaultRateBps / 10000,
        )
      : t(
          policy?.kind === "without_vat"
            ? policy.regime === "npd"
              ? "commercial.seller.npd"
              : "commercial.seller.without_vat"
            : "commercial.seller.unconfigured",
        );
  const person = profile?.kind === "self_employed" || profile?.kind === "individual";
  const edit = t(profile ? "legal.organization.edit" : "legal.organization.fill");
  return (
    <section className="seller-profile" aria-labelledby="seller-title">
      <header className="legal-section-heading">
        <h2 id="seller-title">{t("legal.profile.operatorTitle")}</h2>
        {canWrite && (
          <Button
            variant={profile ? "secondary" : "primary"}
            disabled={busy}
            onClick={() => {
              onEdit();
              setEditing(true);
            }}
          >
            {edit}
          </Button>
        )}
      </header>
      {profile ? (
        <>
          <div className="seller-identity">
            <strong>{profile.displayName}</strong>
            <span>
              {t("legal.kinds." + profile.kind)} ·{" "}
              {t("legal.revision", { revision: profile.revision })}
            </span>
          </div>
          <Facts
            rows={[
              ...(profile.inn ? [[t("legal.fields.inn"), profile.inn] as const] : []),
              [
                t(person ? "legal.fields.registrationAddress" : "legal.fields.legalAddress"),
                profile.legalAddressRaw,
              ],
              [t("legal.organization.tax"), tax],
            ]}
          />
          <details className="seller-details">
            <summary>{t("legal.organization.more")}</summary>
            <Facts
              rows={[
                [t(person ? "legal.fields.personName" : "legal.fields.fullName"), profile.fullName],
                [t("legal.fields.displayName"), profile.displayName],
                ...(["kpp", "ogrn", "ogrnip"] as const).flatMap((key) =>
                  profile[key] ? [[t("legal.fields." + key), profile[key]] as const] : [],
                ),
                [
                  t("legal.fields.actualAddress"),
                  profile.actualSameAsLegal ? profile.legalAddressRaw : profile.actualAddressRaw,
                ],
                [
                  t("legal.fields.postalAddress"),
                  profile.postalSameAsLegal ? profile.legalAddressRaw : profile.postalAddressRaw,
                ],
                [
                  t("legal.organization.contact"),
                  [profile.contact?.name, profile.contact?.email, profile.contact?.phone]
                    .filter(Boolean)
                    .join("\n"),
                ],
                [
                  t("legal.revision", { revision: profile.revision }),
                  profile.isConfirmed && profile.confirmedAt
                    ? t("legal.confirmedAt", {
                        date: new Intl.DateTimeFormat(i18n.language, {
                          dateStyle: "medium",
                        }).format(new Date(profile.confirmedAt)),
                      })
                    : t(
                        profile.isConfirmed
                          ? "legal.organization.confirmed"
                          : "legal.organization.unconfirmed",
                      ),
                ],
              ]}
            />
          </details>
        </>
      ) : (
        <p className="legal-empty-state">{t("legal.organization.empty")}</p>
      )}
      {editing && canWrite && (
        <SidePanel
          open
          size="complex"
          className="organization-editor"
          title={edit}
          closeLabel={t("legal.organization.close")}
          busy={busy}
          onClose={() => guard.requestProtectedAction(close)}
        >
          <LegalProfileForm
            scope="operator"
            profile={profile}
            canWrite={canWrite}
            busy={busy}
            onDirtyChange={setDirty}
            onSave={async (input) => {
              await onSave(input);
              close();
            }}
          />
        </SidePanel>
      )}
    </section>
  );
}
