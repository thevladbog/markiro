import { z } from "zod";
import { describe, expect, it } from "vitest";

import { createTauriAboutApi } from "../src/office/info/about-api.js";
import { DEVICE_ID, HOST_ID } from "./support/fixtures.js";
import { openLocalDb } from "./support/local-db.js";

describe("support queue diagnostics", () => {
  it("only reads counts and oldest creation instants of unacknowledged records of the current pairing", async () => {
    const { db, executor } = openLocalDb();
    const earlier = "2026-10-13T09:29:05.000Z";
    const later = "2026-10-13T09:40:00.000Z";
    const older = "2026-09-10T09:40:00.000Z";
    const insert = db.prepare(
      "INSERT INTO outbox (id, host_id, device_id, shift_id, kind, created_at, payload) " +
        "VALUES (?, ?, ?, 'shift', 'scan', ?, ?)",
    );
    for (const [id, host, device, at] of [
      ["first", HOST_ID, DEVICE_ID, later],
      ["oldest", HOST_ID, DEVICE_ID, earlier],
      ["other-device", HOST_ID, "other", older],
      ["other-host", "other", DEVICE_ID, older],
      ["answered", HOST_ID, DEVICE_ID, older],
    ] as const) {
      insert.run(id, host, device, at, JSON.stringify({ code: "private-mark" }));
    }
    db.prepare("UPDATE outbox SET outcome='accepted', acked_at=? WHERE id='answered'").run(later);
    db.prepare(
      "INSERT INTO wh_outbox (id, host_id, device_id, session_id, created_at, payload) " +
        "VALUES ('reprint', ?, ?, 'session', ?, '{}')",
    ).run(HOST_ID, DEVICE_ID, later);
    db.prepare(
      "INSERT INTO pallet_assembly_outbox (id, host_id, device_id, pallet_id, kind, created_at, payload) " +
        "VALUES ('pallet', ?, ?, 'p', 'warehouse_pallet_closed', ?, '{}')",
    ).run(HOST_ID, "other", older);
    const shell = createTauriAboutApi(async (command, args) => {
      expect(command).toBe("local_query");
      const { sql, params } = z
        .object({ sql: z.string(), params: z.array(z.string()) })
        .parse(args);
      expect(sql).not.toContain("payload");
      const plan = db
        .prepare("EXPLAIN QUERY PLAN " + sql)
        .all(...params)
        .map((row) => row["detail"])
        .join("\n");
      for (const index of ["outbox_unsent", "wh_outbox_unsent", "pallet_assembly_outbox_unsent"])
        expect(plan).toContain("INDEX " + index + " (host_id=? AND device_id=?)");
      return executor.query(sql, params, z.unknown());
    });
    expect(await shell.readQueues?.({ hostId: HOST_ID, deviceId: DEVICE_ID })).toEqual([
      { kind: "facts", pending: 2, oldest: earlier },
      { kind: "reprints", pending: 1, oldest: later },
      { kind: "pallets", pending: 0, oldest: null },
    ]);
    db.close();
  });
});
