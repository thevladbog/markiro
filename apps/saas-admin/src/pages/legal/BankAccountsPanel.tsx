import { WrappingInput } from "../../components/WrappingInput.js";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  bankAccountInputSchema,
  type BankAccount,
  type BankAccountInput,
  type DadataBankSuggestion,
} from "@markiro/platform-contracts";
import { Alert, Button, ConfirmDialog, Input, Select, StatusChip, SidePanel } from "@markiro/ui";

import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import { BankSuggestField } from "./BankSuggestField.js";

const EMPTY_ACCOUNT: BankAccountInput = {
  label: "",
  settlementAccount: "",
  bic: "",
  bankName: "",
  correspondentAccount: "",
  currency: "RUB",
};

export function BankAccountsPanel({
  scope = "tenant",
  accounts,
  canWrite,
  busy,
  onCreate,
  onSetDefault,
  onArchive,
}: {
  scope?: "operator" | "tenant";
  accounts: BankAccount[];
  canWrite: boolean;
  busy: boolean;
  onCreate: (input: BankAccountInput) => Promise<unknown>;
  onSetDefault: (accountId: string) => Promise<unknown>;
  onArchive: (accountId: string, replacementAccountId?: string) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const operator = scope === "operator";
  const [notice, setNotice] = useState<"created" | "updated" | "archived" | null>(null);
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<BankAccountInput>(EMPTY_ACCOUNT);
  const [bankSearch, setBankSearch] = useState("");
  const [archiveId, setArchiveId] = useState<string | null>(null);
  const [replacementId, setReplacementId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const active = accounts.filter((account) => account.status === "active");
  const archived = accounts.filter((account) => account.status === "archived");
  const archiveAccount = active.find((account) => account.id === archiveId);
  const nextDefault = active.find((account) => account.id === defaultId && !account.isDefault);
  const replacements = active.filter((account) => account.id !== archiveId);
  const validReplacement = replacements.some((account) => account.id === replacementId);
  const changeDefault = async (id: string) => {
    setFailed(false);
    try {
      await onSetDefault(id);
      setDefaultId(null);
      if (operator) setNotice("updated");
    } catch {
      setFailed(true);
    }
  };
  const cancelCreate = () => {
    setDraft(EMPTY_ACCOUNT);
    setBankSearch("");
    setError(null);
    setCreating(false);
  };
  const patch = (next: Partial<BankAccountInput>) =>
    setDraft((current) => ({ ...current, ...next }));
  const selectBank = (suggestion: DadataBankSuggestion) => {
    setBankSearch(suggestion.value);
    patch({
      bic: suggestion.bic,
      bankName: suggestion.bankName,
      correspondentAccount: suggestion.correspondentAccount ?? "",
    });
  };

  const form = (
    <form
      className="bank-account-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canWrite || busy) return;
        setError(null);
        const parsed = bankAccountInputSchema.safeParse(draft);
        if (!parsed.success) {
          setError(t("legal.accounts.invalid"));
          return;
        }
        void onCreate(parsed.data).then(
          () => {
            setDraft(EMPTY_ACCOUNT);
            setBankSearch("");
            setCreating(false);
            if (operator) setNotice("created");
          },
          () => setError(t("legal.accounts.saveFailed")),
        );
      }}
    >
      <BankSuggestField
        value={bankSearch}
        onValueChange={setBankSearch}
        onSelect={selectBank}
        disabled={busy}
      />
      <WrappingInput
        disabled={busy}
        label={t("legal.accounts.label")}
        value={draft.label}
        onChange={(event) => patch({ label: event.target.value })}
        required
      />
      <Input
        disabled={busy}
        label={t("legal.accounts.settlement")}
        value={draft.settlementAccount}
        onChange={(event) => patch({ settlementAccount: digits(event.target.value, 20) })}
        inputMode="numeric"
        mono
        required
      />
      <Input
        disabled={busy}
        label={t("legal.accounts.bic")}
        value={draft.bic}
        onChange={(event) => patch({ bic: digits(event.target.value, 9) })}
        inputMode="numeric"
        mono
        required
      />
      <WrappingInput
        disabled={busy}
        label={t("legal.accounts.bankName")}
        value={draft.bankName}
        onChange={(event) => patch({ bankName: event.target.value })}
        required
      />
      <Input
        disabled={busy}
        label={t("legal.accounts.correspondent")}
        value={draft.correspondentAccount}
        onChange={(event) => patch({ correspondentAccount: digits(event.target.value, 20) })}
        inputMode="numeric"
        mono
        required
      />
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button type="submit" loading={busy}>
        {t("legal.accounts.save")}
      </Button>
    </form>
  );
  return (
    <section className="bank-accounts-panel" aria-labelledby="bank-accounts-title">
      <header className="legal-section-heading">
        <div>
          {!operator && <span className="panel-coordinate">BANK / RUB</span>}
          <h2 id="bank-accounts-title">{t("legal.accounts.title")}</h2>
        </div>
        {canWrite ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setNotice(null);
              setFailed(false);
              setCreating((current) => !current);
            }}
          >
            {creating ? t("legal.accounts.cancelCreate") : t("legal.accounts.add")}
          </Button>
        ) : null}
      </header>

      {notice && <Alert tone="ok">{t("legal.organization." + notice)}</Alert>}
      {failed && !archiveAccount && !nextDefault && (
        <Alert tone="error">{t("legal.organization.accountError")}</Alert>
      )}
      {creating &&
        canWrite &&
        (operator ? (
          <BankEditor
            busy={busy}
            dirty={draft !== EMPTY_ACCOUNT || Boolean(bankSearch)}
            onClose={cancelCreate}
          >
            {form}
          </BankEditor>
        ) : (
          form
        ))}

      {active.length ? (
        <div className="bank-account-list">
          {active.map((account) => (
            <article key={account.id} className="bank-account-card" aria-label={account.label}>
              <div className="bank-account-card__identity">
                <div>
                  <strong>{account.label}</strong>
                  <span>{account.bankName}</span>
                </div>
                {account.isDefault ? (
                  <StatusChip phase="active" label={t("legal.accounts.default")} />
                ) : null}
              </div>
              <dl>
                <div>
                  <dt>{t("legal.accounts.settlementShort")}</dt>
                  <dd className="mono">{mask(account.settlementAccount)}</dd>
                </div>
                <div>
                  <dt>{t("legal.accounts.bic")}</dt>
                  <dd className="mono">{account.bic}</dd>
                </div>
                <div>
                  <dt>{t("legal.accounts.currency")}</dt>
                  <dd>{account.currency}</dd>
                </div>
              </dl>
              {canWrite ? (
                <div className="bank-account-card__actions">
                  {!account.isDefault ? (
                    <Button
                      size="compact"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        setFailed(false);
                        setNotice(null);
                        if (operator) setDefaultId(account.id);
                        else void changeDefault(account.id);
                      }}
                    >
                      {t("legal.accounts.makeDefault")}
                    </Button>
                  ) : null}
                  <Button
                    size="compact"
                    variant="destructive-outline"
                    disabled={busy || (account.isDefault && active.length <= 1)}
                    onClick={() => {
                      setNotice(null);
                      setFailed(false);
                      setArchiveId(account.id);
                      setReplacementId(active.find((other) => other.id !== account.id)?.id ?? "");
                    }}
                  >
                    {t("legal.accounts.archive")}
                  </Button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      ) : (
        <div className="legal-empty-state">{t("legal.accounts.empty")}</div>
      )}

      {operator && canWrite && active.length === 1 && active[0]?.isDefault && (
        <p className="organization-hint">{t("legal.organization.onlyDefault")}</p>
      )}
      {archived.length ? (
        <details className="archived-accounts">
          <summary>{t("legal.accounts.archived", { count: archived.length })}</summary>
          <ul>
            {archived.map((account) => (
              <li key={account.id}>
                {account.label} · <span className="mono">{mask(account.settlementAccount)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {nextDefault && canWrite && (
        <ConfirmDialog
          open
          title={t("legal.organization.defaultTitle")}
          description={t("legal.organization.defaultBody", {
            label: nextDefault.label + " · " + mask(nextDefault.settlementAccount),
          })}
          confirmLabel={t("legal.accounts.makeDefault")}
          cancelLabel={t("legal.organization.cancel")}
          busy={busy}
          error={failed ? t("legal.organization.accountError") : null}
          onCancel={() => {
            setFailed(false);
            setDefaultId(null);
          }}
          onConfirm={() => {
            if (!busy) void changeDefault(nextDefault.id);
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(archiveAccount) && canWrite}
        error={failed ? t("legal.organization.accountError") : null}
        confirmDisabled={Boolean(archiveAccount?.isDefault && !validReplacement)}
        title={t("legal.accounts.archiveTitle")}
        description={
          <div className="archive-account-confirmation">
            <p>
              {t("legal.accounts.archiveBody", {
                label: archiveAccount
                  ? archiveAccount.label + " · " + mask(archiveAccount.settlementAccount)
                  : "",
              })}
            </p>
            {archiveAccount?.isDefault && replacements.length ? (
              <Select
                native={!operator}
                disabled={busy}
                label={t("legal.accounts.replacement")}
                value={replacementId}
                onValueChange={setReplacementId}
                options={replacements.map((account) => ({
                  value: account.id,
                  label: `${account.label} · ${mask(account.settlementAccount)}`,
                }))}
              />
            ) : null}
          </div>
        }
        confirmLabel={t("legal.accounts.confirmArchive")}
        cancelLabel={t("legal.accounts.cancelArchive")}
        tone="destructive"
        busy={busy}
        onCancel={() => {
          setFailed(false);
          setArchiveId(null);
        }}
        onConfirm={() => {
          if (
            busy ||
            !archiveAccount ||
            !canWrite ||
            (archiveAccount.isDefault && !validReplacement)
          )
            return;
          setFailed(false);
          const replacement = archiveAccount.isDefault ? replacementId || undefined : undefined;
          void onArchive(archiveAccount.id, replacement).then(
            () => {
              setArchiveId(null);
              if (operator) setNotice("archived");
            },
            () => setFailed(true),
          );
        }}
      />
    </section>
  );
}

function digits(value: string, max: number): string {
  return value.replace(/\D/g, "").slice(0, max);
}

function mask(value: string): string {
  return `•••• ${value.slice(-4)}`;
}

function BankEditor({
  dirty,
  busy,
  onClose,
  children,
}: {
  dirty: boolean;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const guard = useNavigationGuard(dirty, busy);
  return (
    <SidePanel
      className="organization-editor"
      open
      title={t("legal.accounts.add")}
      closeLabel={t("legal.organization.close")}
      busy={busy}
      onClose={() => guard.requestProtectedAction(onClose)}
    >
      {children}
    </SidePanel>
  );
}
