import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  compareStandaloneReleaseVersions,
  type StandaloneRelease,
  type StandaloneReleaseChannel,
  type StandaloneReleaseChannelView,
} from "@markiro/platform-contracts";
import { Alert, Button, StatusChip } from "@markiro/ui";

import { formatMegabytes, formatReleaseDateTime } from "./releaseFormat.js";

const HISTORY_PAGE_SIZE = 5;

export interface PointerMove {
  operationId: string;
  expectedRevision: string;
  channel: StandaloneReleaseChannel;
  version: string;
  previous: string | null;
  direction: "promote" | "rollback";
}

function ReleaseDigest({
  label,
  value,
  copyLabel,
}: {
  label: string;
  value: string;
  copyLabel: string;
}) {
  const { t } = useTranslation();
  const [result, setResult] = useState<"copied" | "copyError" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setResult("copied");
    } catch {
      setResult("copyError");
    }
  };
  return (
    <div className="releases-entry__checksum">
      <dt>{label}</dt>
      <dd className="releases-sha">
        <code className="releases-hash" title={value}>
          {value}
        </code>
        <Button
          size="compact"
          variant="secondary"
          aria-label={copyLabel}
          onClick={() => void copy()}
          onBlur={() => setResult(null)}
        >
          {t("standaloneReleases.list.copy")}
        </Button>
        <span role="status">{result && t(`standaloneReleases.list.${result}`)}</span>
      </dd>
    </div>
  );
}

export function ChannelReleases({
  view,
  search,
  busy,
  onMove,
  onRegisterPending,
}: {
  view: StandaloneReleaseChannelView;
  search: string;
  busy: boolean;
  onMove: (move: PointerMove) => void;
  onRegisterPending: (intentId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const headingId = useId();
  const { channel, latest } = view;
  const [limit, setLimit] = useState(HISTORY_PAGE_SIZE);
  const matches = view.releases.filter(
    (release) =>
      release.version.includes(search) ||
      release.notes.some((note) => note.toLowerCase().includes(search)),
  );

  const visible = matches.slice(0, limit);
  const action = (release: StandaloneRelease) => {
    if (release.version === latest) {
      return <StatusChip phase="active" label={t("standaloneReleases.list.latestBadge")} />;
    }
    const direction =
      latest === null || compareStandaloneReleaseVersions(release.version, latest) > 0
        ? "promote"
        : "rollback";
    return (
      <Button
        size="compact"
        variant={direction === "promote" ? "primary" : "secondary"}
        disabled={busy}
        onClick={() =>
          onMove({
            channel,
            version: release.version,
            previous: latest,
            direction,
            operationId: crypto.randomUUID(),
            expectedRevision: view.revision,
          })
        }
      >
        {t(
          direction === "promote"
            ? "standaloneReleases.pointer.promote"
            : "standaloneReleases.pointer.rollback",
        )}
      </Button>
    );
  };

  return (
    <section className="releases-channel" aria-labelledby={headingId}>
      <header className="releases-channel__heading">
        <h2 id={headingId}>{t(`standaloneReleases.channelTitle.${channel}`)}</h2>
        <span className="releases-channel__latest">
          {!view.latestReadable
            ? t("standaloneReleases.list.latestUnknown")
            : latest === null
              ? t("standaloneReleases.list.noLatest")
              : t("standaloneReleases.list.latest", { version: latest })}
        </span>
      </header>
      <div className="releases-channel__alerts">
        {!view.latestReadable ? (
          <Alert tone="warn">{t("standaloneReleases.list.latestUnreadable")}</Alert>
        ) : null}
        {view.pending.length > 0 ? (
          <Alert tone="warn" title={t("standaloneReleases.pending.title")}>
            <p className="releases-alert-line">{t("standaloneReleases.pending.hint")}</p>
            <ul className="releases-pending">
              {view.pending.map(({ version, intentId }) => (
                <li key={intentId}>
                  <code>{version}</code>
                  <Button
                    size="compact"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => onRegisterPending(intentId)}
                  >
                    {t("standaloneReleases.pending.register")}
                  </Button>
                </li>
              ))}
            </ul>
          </Alert>
        ) : null}
      </div>
      <div className="releases-history">
        {visible.length === 0 ? (
          <p className="releases-muted" role="status">
            {t(
              view.releases.length
                ? "standaloneReleases.list.noMatch"
                : "standaloneReleases.list.empty",
            )}
          </p>
        ) : (
          visible.map((release) => (
            <article className="releases-entry" key={release.version} aria-label={release.version}>
              <header className="releases-entry__header">
                <h3 className="releases-entry__version">{release.version}</h3>
                <div className="releases-actions">{action(release)}</div>
              </header>
              <dl className="releases-entry__meta">
                <div>
                  <dt>{t("standaloneReleases.list.releasedAt")}</dt>
                  <dd>
                    <time dateTime={release.releasedAt}>
                      {formatReleaseDateTime(release.releasedAt, language)}
                    </time>
                  </dd>
                </div>
                <div>
                  <dt>{t("standaloneReleases.list.size")}</dt>
                  <dd>
                    {t("standaloneReleases.list.megabytes", {
                      value: formatMegabytes(release.installer.sizeBytes, language),
                    })}
                  </dd>
                </div>
              </dl>
              {release.notes.length > 0 ? (
                <section
                  className="releases-entry__changes"
                  aria-label={t("standaloneReleases.list.notes")}
                >
                  <ul className="releases-notes">
                    {release.notes.map((note, index) => (
                      <li key={index}>{note}</li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <footer className="releases-entry__footer">
                <span className="releases-files">
                  <a className="commerce-link" href={release.installer.url} rel="noreferrer">
                    {t("standaloneReleases.list.installerLink")}
                  </a>
                  <a className="commerce-link" href={release.manifest.url} rel="noreferrer">
                    {t("standaloneReleases.list.manifestLink")}
                  </a>
                </span>
                <details className="releases-entry__technical">
                  <summary>{t("standaloneReleases.list.technical")}</summary>
                  <dl className="releases-entry__meta">
                    <div>
                      <dt>{t("standaloneReleases.list.registeredAt")}</dt>
                      <dd>
                        <time dateTime={release.registeredAt}>
                          {formatReleaseDateTime(release.registeredAt, language)}
                        </time>
                      </dd>
                    </div>
                    <div>
                      <dt>{t("standaloneReleases.list.kid")}</dt>
                      <dd>
                        <code>{release.kid}</code>
                      </dd>
                    </div>
                    <ReleaseDigest
                      label={t("standaloneReleases.list.source")}
                      value={release.sourceSha}
                      copyLabel={t("standaloneReleases.list.copySource", {
                        version: release.version,
                      })}
                    />
                    <ReleaseDigest
                      label={t("standaloneReleases.list.sha256")}
                      value={release.installer.sha256}
                      copyLabel={t("standaloneReleases.list.copyShaFor", {
                        version: release.version,
                      })}
                    />
                    <ReleaseDigest
                      label={t("standaloneReleases.list.manifestSha")}
                      value={release.manifest.sha256}
                      copyLabel={t("standaloneReleases.list.copyManifest", {
                        version: release.version,
                      })}
                    />
                  </dl>
                </details>
              </footer>
            </article>
          ))
        )}
      </div>
      {matches.length > visible.length && (
        <footer className="registry-footer">
          <span aria-live="polite">
            {t("standaloneReleases.list.count", { visible: visible.length, total: matches.length })}
          </span>
          <Button
            variant="secondary"
            onClick={() => setLimit((current) => current + HISTORY_PAGE_SIZE)}
          >
            {t("standaloneReleases.list.more")}
          </Button>
        </footer>
      )}
    </section>
  );
}
