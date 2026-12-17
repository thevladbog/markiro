import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CatalogPublisherController } from "../src/modules/release-catalog/catalog-publisher.controller";
import { CatalogService } from "../src/modules/release-catalog/catalog-service";
import {
  CatalogPublisherGuard,
  CATALOG_PUBLISHER_VERIFY,
} from "../src/modules/release-catalog/catalog-publisher.guard";
import { verifyPublisherToken } from "../src/modules/release-catalog/catalog-oidc";
import { oidcFixture } from "./support/catalog-oidc";
import { listenOnLoopback } from "./support/listen-loopback";
import { compareCatalogVersions } from "../src/modules/release-catalog/catalog-product";
describe("publisher controllers fail closed without configured storage", () => {
  let app: INestApplication, token: string;
  beforeAll(async () => {
    const f = await oidcFixture();
    token = await f.sign();
    const module = await Test.createTestingModule({
      controllers: [CatalogPublisherController],
      providers: [
        CatalogPublisherGuard,
        { provide: CatalogService, useValue: null },
        {
          provide: CATALOG_PUBLISHER_VERIFY,
          useValue: (t: string) =>
            verifyPublisherToken(t, f.config, Math.floor(Date.now() / 1000), f.resolver),
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    await listenOnLoopback(app);
  });
  afterAll(async () => {
    await app?.close();
  });
  it("all actual routes require machine authentication and configured catalog", async () => {
    for (const [method, path] of [
      ["post", "/release-publisher/intents"],
      ["post", `/release-publisher/intents/${randomUUID()}/commit`],
      ["get", `/release-publisher/intents/${randomUUID()}`],
      ["put", "/release-publisher/channels/station/stable"],
      ["get", "/release-publisher/channels/station/stable"],
      ["get", "/release-publisher/publications/station/stable/1.0.0"],
    ] as const) {
      await request(app.getHttpServer())[method](path).expect(403);
      await request(app.getHttpServer())
        [method](path)
        .set("Authorization", `Bearer ${token}`)
        .expect(503);
    }
  });
  it("OpenAPI exposes the separate machine security boundary and strict bodies", () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .addBearerAuth(
          { type: "http", scheme: "bearer", bearerFormat: "GitHub OIDC JWT" },
          "releasePublisherOidc",
        )
        .build(),
    );
    expect(Object.keys(doc.paths)).toHaveLength(5);
    expect(doc.paths["/release-publisher/intents"]?.post?.security).toEqual([
      { releasePublisherOidc: [] },
    ]);
    expect(
      doc.paths["/release-publisher/channels/{product}/{channel}"]?.put?.requestBody,
    ).toMatchObject({
      content: { "application/json": { schema: { additionalProperties: false } } },
    });
  });
});
it("uses numeric version ordering including beta ordinals", () => {
  expect(compareCatalogVersions("1.0.10", "1.0.9")).toBe(1);
  expect(compareCatalogVersions("1.0.0-beta.10", "1.0.0-beta.9")).toBe(1);
  expect(compareCatalogVersions("1.0.0", "1.0.0-beta.10")).toBe(1);
  expect(compareCatalogVersions("1.0.0", "1.0.0")).toBe(0);
});

describe("standalone publisher lookup over HTTP", () => {
  const identity = { product: "standalone", channel: "stable", version: "1.9.1" } as const;
  const getPublication = vi.fn<CatalogService["getPublication"]>();
  let app: INestApplication;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CatalogPublisherController],
      providers: [
        CatalogPublisherGuard,
        { provide: CatalogService, useValue: { getPublication } },
        {
          provide: CATALOG_PUBLISHER_VERIFY,
          useValue: async () => ({
            product: identity.product,
            mode: "pinned-tag",
            expiresAt: Date.now() + 60_000,
          }),
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    await listenOnLoopback(app);
  });
  afterAll(async () => {
    await app?.close();
  });
  function lookup() {
    return request(app.getHttpServer())
      .get("/release-publisher/publications/standalone/stable/1.9.1")
      .set("Authorization", "Bearer fixture");
  }
  it("returns literal JSON null for an unpublished version", async () => {
    getPublication.mockResolvedValueOnce(null);
    const response = await lookup().expect(200);
    expect(response.text).toBe("null");
    expect(response.type).toBe("application/json");
    expect(getPublication).toHaveBeenCalledWith(
      expect.objectContaining({ product: identity.product, publisherMode: "pinned-tag" }),
      identity,
    );
  });
  it("returns the existing publication as a JSON object", async () => {
    const name = "markiro-standalone-1.9.1.update.jws";
    const publication = {
      publicationId: randomUUID(),
      identity,
      files: [
        {
          name,
          publicPath: "/standalone/stable/1.9.1/" + name,
          versionId: "v1",
          sha256: "a".repeat(64),
          sizeBytes: 123,
          contentType: "application/octet-stream" as const,
        },
      ],
    };
    getPublication.mockResolvedValueOnce(publication);
    const response = await lookup().expect(200);
    expect(response.type).toBe("application/json");
    expect(response.body).toEqual(publication);
  });
  it("keeps lookup failures distinct from an unpublished version", async () => {
    getPublication.mockRejectedValueOnce(new Error("storage unavailable"));
    await lookup().expect(503, { code: "catalog_unavailable" });
  });
});
