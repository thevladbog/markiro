import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button, SectionHeader, Table, type TableColumn } from "@markiro/ui";

const PAGE_SIZE = 7;
export function useRegistry<T>(rows: readonly T[]) {
  const [index, setIndex] = useState(0);
  return registryPage(rows, index, setIndex);
}

export function registryPage<T>(
  rows: readonly T[],
  index: number,
  setIndex: (index: number) => void,
) {
  const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const current = Math.min(index, last);
  const from = current * PAGE_SIZE;
  const visible = rows.slice(from, from + PAGE_SIZE);
  return { visible, from, last, current, total: rows.length, setIndex };
}

export function RegistryTable<T extends { id: string }>({
  rows,
  columns,
  name,
  scrollLabel = name,
  onRowClick,
}: {
  scrollLabel?: string;
  onRowClick?: (row: T) => void;
  rows: T[];
  columns: TableColumn<T>[];
  name: string;
}) {
  return (
    <Table
      className="registry-table"
      tableLabel={name}
      scrollLabel={scrollLabel}
      {...(onRowClick ? { onRowClick } : {})}
      rows={rows}
      columns={columns.map((column) => ({
        ...column,
        wrap: true,
        wrapTitle: true,
        render: (row: T) => (
          <div className={"registry-cell registry-cell--" + column.key}>
            <span aria-hidden="true" className="registry-cell__caption">
              {column.title}
            </span>
            <div>{column.render?.(row)}</div>
          </div>
        ),
      }))}
    />
  );
}

export function RegistryPager({
  section,
  summary,
  page,
  pages,
  onChange,
  pending = false,
}: {
  section: "tenants" | "leads" | "catalog";
  summary: string;
  page: number;
  pages: number;
  onChange: (page: number) => void;
  pending?: boolean;
}) {
  const { t } = useTranslation();
  const key = section + ".pagination.";
  return (
    <footer className="registry-footer">
      <span aria-live="polite">{summary}</span>
      {(pages > 1 || page > 1) && (
        <nav aria-label={t(key + "label")}>
          <Button
            variant="ghost"
            disabled={page <= 1 || pending}
            onClick={() => onChange(Math.min(pages, page - 1))}
          >
            {t(key + "previous")}
          </Button>
          <span>{t(key + "page", { page, pageCount: pages })}</span>
          <Button
            variant="ghost"
            disabled={page >= pages || pending}
            onClick={() => onChange(page + 1)}
          >
            {t(key + "next")} <span aria-hidden="true">→</span>
          </Button>
        </nav>
      )}
    </footer>
  );
}

export function Registry<T extends { id: string }>({
  page,
  columns,
  name,
  empty,
  reset,
}: {
  page: ReturnType<typeof useRegistry<T>>;
  columns: TableColumn<T>[];
  name: string;
  empty: string;
  reset?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const { visible, from, current, last, total, setIndex } = page;
  if (total === 0)
    return (
      <div className="registry-empty" role="status">
        <p>{reset ? t("commerce.noResults") : empty}</p>
        {reset && (
          <Button variant="secondary" onClick={reset}>
            {t("commerce.reset")}
          </Button>
        )}
      </div>
    );
  return (
    <div className="registry-body">
      <RegistryTable name={name} rows={visible} columns={columns} />
      <footer className="registry-footer">
        <span aria-live="polite">
          {from + 1}–{from + visible.length} / {total}
        </span>
        {last > 0 && (
          <div>
            <Button variant="ghost" disabled={current === 0} onClick={() => setIndex(current - 1)}>
              {t("commerce.previous")}
            </Button>
            <Button
              variant="ghost"
              disabled={current === last}
              onClick={() => setIndex(current + 1)}
            >
              {t("commerce.next")}
              <span aria-hidden="true"> →</span>
            </Button>
          </div>
        )}
      </footer>
    </div>
  );
}

export function RecordHeader({
  title,
  subtitle,
  titleAs = "h1",
  status,
  back,
}: {
  title: string;
  subtitle: ReactNode;
  titleAs?: "h1" | "h2";
  status: ReactNode;
  back: { to: string; label: string };
}) {
  return (
    <header className="record-heading">
      <Link className="record-back" to={back.to}>
        <span aria-hidden="true">← </span>
        {back.label}
      </Link>
      <SectionHeader titleAs={titleAs} title={title} actions={status} />
      {subtitle && <p>{subtitle}</p>}
    </header>
  );
}

export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="record-facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value === "" ? "—" : (value ?? "—")}</dd>
        </div>
      ))}
    </dl>
  );
}
