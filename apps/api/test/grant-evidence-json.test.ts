import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { DeviceGrantsController } from "../src/modules/device-grants/device-grants.controller";
import { GrantClientReadinessService } from "../src/modules/device-grants/grant-client-readiness.service";
import { GrantEvidenceNativeService } from "../src/modules/device-grants/grant-evidence-native.service";
import { GrantIssuerService } from "../src/modules/device-grants/grant-issuer.service";
import { KioskGrantsController } from "../src/modules/device-grants/kiosk-grants.controller";
import { PickupOrdersService } from "../src/modules/pickup-orders/pickup-orders.service";
import { SubscriptionAccessGuard } from "../src/subscriptions/subscription-access.guard";
import { KioskDeviceGuard } from "../src/tenancy/kiosk-device.guard";
import { TenantGuard } from "../src/tenancy/tenant.guard";
import { listenOnLoopback } from "./support/listen-loopback";

describe("evidence receipt JSON", () => {
  it("escapes HTML in native errors and replayed data without changing decoded values", async () => {
    const batchId = "batch<&>";
    const receipt = {
      protocol: "offline-grants-v1",
      receiptId: randomUUID(),
      batchId,
      outcome: "duplicate",
      reason: null,
      reconciliation: {
        status: "rejected",
        statusCode: 409,
        result: { code: "NATIVE_CONFLICT", message: "<b>Отказ & повтор</b>\\u003c" },
      },
    };
    const replay = async () => receipt;
    const builder = Test.createTestingModule({
      controllers: [DeviceGrantsController, KioskGrantsController],
      providers: [
        ...[GrantIssuerService, GrantClientReadinessService, PickupOrdersService].map(
          (provide) => ({
            provide,
            useValue: {},
          }),
        ),
        {
          provide: GrantEvidenceNativeService,
          useValue: {
            scanBatch: replay,
            shiftClose: replay,
            inventoryEvents: replay,
            inventoryLeave: replay,
            kioskOrder: replay,
          },
        },
      ],
    });
    for (const guard of [TenantGuard, KioskDeviceGuard, SubscriptionAccessGuard])
      builder.overrideGuard(guard).useValue({ canActivate: () => true });
    const app = (await builder.compile()).createNestApplication();
    app.use((req: object, _res: unknown, next: () => void) => {
      Object.assign(req, {
        tenantId: randomUUID(),
        authKind: "station",
        deviceKind: "station",
        deviceId: randomUUID(),
        deviceApiKeyId: randomUUID(),
        kioskId: randomUUID(),
      });
      next();
    });
    try {
      await app.init();
      await listenOnLoopback(app);
      for (const path of [
        "station/grants/v1/evidence/scans",
        "station/grants/v1/evidence/shift-closures",
        `station/grants/v1/evidence/inventories/${randomUUID()}/event-batches`,
        `station/grants/v1/evidence/inventories/${randomUUID()}/leave`,
        "kiosk/grants/v1/evidence/orders",
      ]) {
        const response = await request(app.getHttpServer())
          .post("/" + path)
          .set("x-kiosk-token", randomUUID())
          .send({
            protocol: receipt.protocol,
            batchId,
            payloadDigest: "a".repeat(64),
            grants: [],
            eventGrants: {},
            payload: {},
          })
          .expect(200)
          .expect("Content-Type", /application\/json/);
        expect(response.body).toEqual(receipt);
        expect.soft(response.text, path).not.toMatch(/[<>&]/);
      }
    } finally {
      await app.close();
    }
  });
});
