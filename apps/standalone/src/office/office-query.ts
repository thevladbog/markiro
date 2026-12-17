import {
  keepPreviousData,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  type InfiniteData,
  type QueryKey,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import type { CloudShiftQuery, HostApi } from "../host/api.js";
import type { DisaggregationFilter } from "../host/disaggregation.js";
import type { PalletListQuery } from "../host/pack-cards.js";
import type { ConflictQuery, ScanHistoryQuery } from "../host/review.js";
import { useOfficeSession } from "./office-session.js";

/** Query keys of office data, one per host resource. */
export const officeKeys = {
  historyState: ["office", "cloud-history-state"],
  cloudShifts: ["office", "cloud-shifts"],
  cloudShiftList: (query: CloudShiftQuery) => ["office", "cloud-shifts", query],
  cloudShift: (id: string) => ["office", "cloud-shift", id],
  cloudExportSource: (id: string) => ["office", "cloud-export-source", id],
  cloudBoxes: (id: string) => ["office", "cloud-boxes", id],
  cloudPallets: (id: string) => ["office", "cloud-pallets", id],
  cloudBox: (id: string) => ["office", "cloud-box", id],
  cloudPallet: (id: string) => ["office", "cloud-pallet", id],
  org: ["office", "org"],
  orgLogo: ["office", "org-logo"],
  /** The site's license (`GET /v1/office/license`): the license section, the band and «Обзор» (plan ЛЦ-3), and custom branding's features. */
  license: ["office", "license"],
  palletSheets: ["office", "pallet-sheets"],
  warehousePallets: ["office", "warehouse-pallets"],
  warehousePalletIssues: ["office", "warehouse-pallet-close-issues"],
  warehousePallet: (id: string) => ["office", "warehouse-pallet", id],
  sscc: ["office", "sscc"],
  pools: ["office", "sscc-pools"],
  pool: (id: string) => ["office", "sscc-pool", id],
  users: ["office", "users"],
  devices: ["office", "devices"],
  counterparties: ["office", "counterparties"],
  lines: ["office", "lines"],
  operators: ["office", "operators"],
  /** The site's register of people and their links to operators (host migration 0018). */
  badgeSalt: ["office", "badge-salt"],
  productGroups: ["office", "product-groups"],
  products: ["office", "products"],
  /** The wizard's demo data (`GET /v1/office/demo-data`, spec 2026-10-21). */
  demoData: ["office", "demo-data"],
  /** A product's photo (plan ТОВ, `GET /v1/office/products/{id}/photo`); a write changes the list's `photoChecksum` too. */
  productPhoto: (id: string) => ["office", "product-photo", id],
  /** A list row's thumbnail: keyed by the photo's checksum, so a changed photo is read again. */
  productThumb: (id: string, checksum: string) => ["office", "product-thumb", id, checksum],
  /**
   * An office user's photo (plan АВА, `GET /v1/office/users/{id}/avatar`), keyed by the user's
   * `avatarVersion`: a changed photo has a new version, so it is read once and never again.
   */
  userAvatar: (id: string, version: number) => ["office", "user-avatar", id, version],
  templates: ["office", "templates"],
  templateDefaults: ["office", "template-defaults"],
  /** The copies of the database in both folders (plan РК). */
  backups: ["office", "backups"],
  yandexBackups: ["office", "yandex-backups"],
  /** The host's update package and the devices' versions (plan ОБН-3). */
  updateStatus: ["office", "update-status"],
  hostNetwork: ["office", "host-network"],
  /** Every list of shifts, whatever its period: a write reads them all again. */
  shifts: ["office", "shifts"],
  /** The list of shifts of a period of production dates, or the host's own list (`null`). */
  shiftList: (
    period: {
      from?: string;
      to?: string;
      plannedFrom?: string;
      plannedTo?: string;
    } | null,
  ) => [
    "office",
    "shifts",
    period?.from ?? null,
    period?.to ?? null,
    // A period of production dates alone keeps its key of four parts.
    ...(period?.plannedFrom === undefined && period?.plannedTo === undefined
      ? []
      : [period.plannedFrom ?? null, period.plannedTo ?? null]),
  ],
  /** Every list of conflicts, whatever its filter: a review reads them all again (plan КНФ). */
  conflicts: ["office", "conflicts"],
  /** One page of conflicts as `GET /v1/office/conflicts` narrows it. */
  conflictList: (query: ConflictQuery) => [
    "office",
    "conflicts",
    query.shiftId ?? null,
    query.reviewed ?? null,
    query.page ?? 1,
  ],
  /** Every list of disaggregation documents (plan ДЗГ-О): a write reads them all again. */
  disaggregation: ["office", "disaggregation"],
  /** One filtered list (`listDisaggregations(token, filter)`). */
  disaggregationList: (filter: DisaggregationFilter) => [
    "office",
    "disaggregation",
    filter.status ?? null,
    filter.reasonId ?? null,
    filter.q ?? null,
    filter.from ?? null,
    filter.to ?? null,
  ],
  /** One document with its lines, read afresh at every opening. */
  disaggregationDocument: (id: string) => ["office", "disaggregation-document", id],
  disaggregationReasons: ["office", "disaggregation-reasons"],
  /** What the act or the ЧЗ file of a document is drawn from. */
  disaggregationReport: (id: string, variant: "boxes" | "full") => [
    "office",
    "disaggregation-report",
    id,
    variant,
  ],
  shiftDisaggregationReport: (id: string, variant: "boxes" | "full") => [
    "office",
    "shift-disaggregation-report",
    id,
    variant,
  ],
  /** One shift with its figures (`GET /v1/office/shifts/{id}`), read afresh at every opening. */
  shift: (id: string) => ["office", "shift", id],
  /** What a shift's exports are built from (`GET /v1/office/shifts/{id}/export-source`, plan ЧЗ). */
  shiftExportSource: (id: string) => ["office", "shift-export-source", id],
  shiftSets: (id: string) => ["office", "shift-sets", id],
  shiftSetForm: (id: string) => ["office", "shift-set-form", id],
  /** A shift's pallets with what the station counted (`GET /v1/office/shifts/{id}/pallets`, plan ЧЗ). */
  shiftPallets: (id: string) => ["office", "shift-pallets", id],
  /** A shift's boxes for its card (`GET /v1/office/shifts/{id}/boxes`, plan О-Ф); the pallets are `shiftPallets`. */
  shiftBoxes: (id: string) => ["office", "shift-boxes", id],
  /** A shift's box and pallet exceptions (`GET /v1/office/shifts/{id}/exceptions`, plan КНФ). */
  shiftExceptions: (id: string) => ["office", "shift-exceptions", id],
  /** A shift's refused records (`GET /v1/office/shifts/{id}/rejections`, plan КНФ). */
  shiftRejections: (id: string) => ["office", "shift-rejections", id],
  /** Every page of one query of a shift's scan history (`GET /v1/office/shifts/{id}/scans`). */
  shiftScans: (id: string, query: ScanHistoryQuery, limit?: number) => [
    "office",
    "shift-scans",
    id,
    query,
    limit ?? null,
  ],
  /** A shift's saved exports (`GET /v1/office/shifts/{id}/exports`), for the drawer's history. */
  shiftExports: (id: string) => ["office", "shift-exports", id],
  /** Every list of stored files (host migration `0029`): a new export or form reads them all again. */
  exportFiles: ["office", "export-files"],
  /** A shift's printed forms kept on the host. */
  shiftForms: (id: string) => ["office", "export-files", "shift-forms", id],
  /** The files kept for one card: a box's, a pallet's or a disaggregation document's. */
  cardFiles: (targetType: string, id: string) => ["office", "export-files", targetType, id],
  /** The retention of stored files and what the store holds. */
  exportSettings: ["office", "export-settings"],
  /** A box's card (`GET /v1/office/boxes/{id}`, plan КРТ). */
  boxCard: (id: string) => ["office", "box-card", id],
  /** A pallet's card (`GET /v1/office/pallets/{id}`, plan КРТ). */
  palletCard: (id: string) => ["office", "pallet-card", id],
  /** Every page of one query of the pallet list (`GET /v1/office/pallets`, plan КРТ). */
  palletList: (query: PalletListQuery) => ["office", "pallet-list", query],
  /** What a box's and a shift's pallets' forms print (`…/report-data`, plan О-Ф). */
  boxReport: (id: string) => ["office", "box-report", id],
  shiftPalletReport: (id: string) => ["office", "shift-pallet-report", id],
  /** One template with its layout (`GET /v1/office/templates/{id}`). */
  template: (id: string) => ["office", "template", id],
  /**
   * A template's layout for its thumbnail on «Шаблоны»: one revision of it,
   * which no write changes (each write gives a new revision).
   */
  templateLayout: (id: string, rev: number) => ["office", "template-layout", id, rev],
} as const;

/**
 * One cache per office session: `Office` creates it on mount, and `App`
 * remounts `Office` for every session, so no data outlives its session.
 * A host error is an answer, not a flake: the page explains it and offers
 * a retry, so nothing retries on its own. Calls go over IPC to the host,
 * and the webview's online flag says nothing about whether the host
 * answers: `networkMode: "always"` keeps queries and mutations running
 * (and erroring normally) instead of pausing silently when the OS reports
 * the webview offline.
 */
export function createOfficeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        networkMode: "always",
      },
      mutations: { retry: false, networkMode: "always" },
    },
  });
}

export interface OfficeQueryOptions<T = unknown> {
  /**
   * Read again every this many milliseconds while mounted; never by default. A function chooses by the
   * answer in hand (`undefined` before the first): a number to poll, `false` to stop.
   */
  refetchInterval?: number | ((data: T | undefined) => number | false);
  /**
   * How long an answer stays fresh: 0 by default, so a page reads again
   * whenever it opens; `Infinity` for data that never changes in a session.
   */
  staleTime?: number;
  /** Whether to read at all; `true` by default. A read held back keeps what is cached. */
  enabled?: boolean;
}

/** Reads office data through `session.call`. */
export function useOfficeQuery<T>(
  key: QueryKey,
  read: (api: HostApi, token: string) => Promise<T>,
  options: OfficeQueryOptions<T> = {},
): UseQueryResult<T, Error> {
  const { api, call } = useOfficeSession();
  const interval = options.refetchInterval;
  return useQuery({
    queryKey: key,
    queryFn: () => call((token) => read(api, token)),
    refetchInterval:
      typeof interval === "function" ? (query) => interval(query.state.data) : (interval ?? false),
    staleTime: options.staleTime ?? 0,
    enabled: options.enabled ?? true,
  });
}

export interface OfficeMutationOptions {
  /**
   * How long a write stays in the mutation cache, with its variables and
   * answer, once nothing observes it (after `reset()`, the next write of the
   * same hook, or an unmount): react-query's default (5 minutes) unless
   * given; 0 for a write whose variables or answer must not outlive it.
   */
  gcTime?: number;
}

/** Writes office data through `session.call`. */
export function useOfficeMutation<V, T>(
  write: (api: HostApi, token: string, variables: V) => Promise<T>,
  options: OfficeMutationOptions = {},
): UseMutationResult<T, Error, V> {
  const { api, call } = useOfficeSession();
  return useMutation({
    mutationFn: (variables: V) => call((token) => write(api, token, variables)),
    ...(options.gcTime === undefined ? {} : { gcTime: options.gcTime }),
  });
}

/**
 * Reads office data a page at a time, each page below the cursor the one
 * before named (the pallet list, plan КРТ). `nextCursor` is `null` on the
 * last page.
 */
export function useOfficeInfiniteQuery<T>(
  key: QueryKey,
  read: (api: HostApi, token: string, cursor: string | null) => Promise<T>,
  nextCursor: (page: T) => string | null,
  options: Pick<OfficeQueryOptions, "enabled"> = {},
): UseInfiniteQueryResult<InfiniteData<T, string | null>, Error> {
  const { api, call } = useOfficeSession();
  return useInfiniteQuery<T, Error, InfiniteData<T, string | null>, QueryKey, string | null>({
    queryKey: key,
    queryFn: ({ pageParam }) => call((token) => read(api, token, pageParam)),
    initialPageParam: null,
    getNextPageParam: (last) => nextCursor(last) ?? undefined,
    // A page of another filter keeps the last answer until its own arrives (`isPlaceholderData`),
    // so what the filters were read from (the stations of the list) does not vanish meanwhile.
    placeholderData: keepPreviousData,
    staleTime: 0,
    enabled: options.enabled ?? true,
  });
}
