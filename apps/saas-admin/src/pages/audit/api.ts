import {
  platformAuditContracts,
  type PlatformAuditEvent,
  type PlatformAuditQuery,
} from "@markiro/platform-contracts";
import { platformApiFetch } from "../../api/client.js";

export type AuditEvent = PlatformAuditEvent;
export type AuditFilters = Omit<PlatformAuditQuery, "limit" | "offset">;

export const listAuditEvents = (params: Partial<PlatformAuditQuery> = {}) => {
  const { limit = 50, offset = 0, ...filters } = params;
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) query.set(key, value instanceof Date ? value.toISOString() : value);
  }
  return platformApiFetch(`/audit?${query}`, {
    responseSchema: platformAuditContracts.list.response,
  });
};
