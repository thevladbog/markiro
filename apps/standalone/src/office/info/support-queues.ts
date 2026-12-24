import { z } from "zod";

import type { LocalExecutor } from "../../local/executor.js";
import type { Pairing } from "../../local/reference-sync.js";
import type { SupportContributor } from "./support-blocks.js";

const queueRow = z.object({
  kind: z.enum(["facts", "reprints", "pallets"]),
  pending: z.int().nonnegative(),
  oldest: z.iso.datetime().nullable(),
});
export type SupportQueue = z.infer<typeof queueRow>;

// One read snapshot. Only the three pairing-scoped aggregates cross IPC.
// The age is time since creation, including for records reopened after a restore.
const pending = " WHERE host_id = ? AND device_id = ? AND acked_at IS NULL";
const QUEUES_SQL =
  "SELECT 'facts' AS kind, count(*) AS pending, min(created_at) AS oldest FROM outbox" +
  pending +
  " UNION ALL SELECT 'reprints', count(*), min(created_at) FROM wh_outbox" +
  pending +
  " UNION ALL SELECT 'pallets', count(*), min(created_at) FROM pallet_assembly_outbox" +
  pending;

export function readSupportQueues(local: LocalExecutor, pairing: Pairing): Promise<SupportQueue[]> {
  const key = [pairing.hostId, pairing.deviceId];
  return local.query(QUEUES_SQL, [...key, ...key, ...key], queueRow);
}

export const queueSupportContributor: SupportContributor = ({ facts, queues, t }) => {
  const title = t("office.about.support.queues.title");
  if (!queues?.length) {
    return { title, lines: [["", t("office.about.support.queues.unavailable")]] };
  }
  return {
    title,
    lines: queues.map(({ kind, pending, oldest }) => {
      const label = t(`office.about.support.queues.${kind}`);
      if (pending === 0) return [label, "0"] as const;
      const minutes =
        oldest === null
          ? NaN
          : Math.floor((facts.generatedAt.getTime() - Date.parse(oldest)) / 60_000);
      const age =
        minutes > 0
          ? t("office.about.support.queues.minutes", { minutes })
          : minutes === 0
            ? t("office.about.support.queues.recent")
            : t("office.about.report.unknown");
      return [label, t("office.about.support.queues.pending", { pending, age })] as const;
    }),
  };
};
