import type { TFunction } from "i18next";
import { z } from "zod";
import { DomainError } from "@markiro/domain";

import {
  ChzError,
  chzConnectionSchema,
  type ChzConnection,
  type ChzEnvironment,
} from "../../host/chz-aggregation.js";
import { suzConnectionSchema, type ChzOrderConnection } from "../../host/chz-documents.js";
import { HostError } from "../../host/client.js";
import i18n from "../../i18n/index.js";
import { useOfficeSession } from "../office-session.js";
import { useThisDeviceId } from "../this-device.js";

/** A thumbprint points at a key in this Windows user's store. Preferences stay on this PC. */
export function useChzConnectionKey(): string {
  const { user } = useOfficeSession();
  const deviceId = useThisDeviceId();
  return ["markiro.standalone.chz", deviceId ?? "local", user.id].join(".");
}

const storedChzSettings = chzConnectionSchema.extend({
  suz: z
    .object({ sandbox: suzConnectionSchema.optional(), production: suzConnectionSchema.optional() })
    .optional(),
});

export type SuzSettings = NonNullable<z.infer<typeof storedChzSettings>["suz"]>;

function readChzSettings(key: string): z.infer<typeof storedChzSettings> | null {
  try {
    const serialized = localStorage.getItem(key);
    if (serialized === null) return null;
    return storedChzSettings.safeParse(JSON.parse(serialized)).data ?? null;
  } catch {
    return null;
  }
}

export function readChzConnection(key: string): ChzConnection | null {
  const settings = readChzSettings(key);
  return settings === null ? null : chzConnectionSchema.parse(settings);
}

export function readSuzSettings(key: string): SuzSettings {
  return readChzSettings(key)?.suz ?? {};
}

export function readChzOrderConnection(
  key: string,
  environment?: ChzEnvironment,
): ChzOrderConnection | null {
  const settings = readChzSettings(key);
  if (!settings) return null;
  const target = environment ?? settings.environment;
  const suz = settings.suz?.[target];
  if (!suz) return null;
  return { ...chzConnectionSchema.parse(settings), ...suz, environment: target };
}

export function saveChzConnection(key: string, value: ChzConnection, suz?: SuzSettings): void {
  localStorage.setItem(key, JSON.stringify(storedChzSettings.parse({ ...value, suz })));
}

export function chzErrorCode(error: unknown): string {
  if (error instanceof HostError && error.code === "conflict") {
    const constraint = error.details.constraint;
    if (typeof constraint === "string") return constraint;
  }
  if (error instanceof ChzError || error instanceof HostError || error instanceof DomainError) {
    return error.code;
  }
  return error instanceof Error ? error.message : "invalid_response";
}

export function catalogErrorText(t: TFunction, error: unknown): string {
  const code = chzErrorCode(error);
  if (code === "windows_required") return t("office.chzCatalog.windows");
  if (code === "invalid_response" || code === "chz_invalid_response")
    return t("office.chzCatalog.invalidResponse");
  const key = `office.chz.errors.${code}`;
  return code !== "generic" && i18n.exists(key) ? t(key) : t("office.chzCatalog.failed");
}

export function orderErrorText(t: TFunction, error: unknown): string {
  const code = chzErrorCode(error);
  if (code === "windows_required") return t("office.chzDocuments.error.windows");
  const ownKey = `office.chzDocuments.error.${code}`;
  if (i18n.exists(ownKey)) return t(ownKey);
  const existingKey = `office.chz.errors.${code}`;
  return i18n.exists(existingKey) ? t(existingKey) : t("office.chzDocuments.error.generic");
}

export function processingStatus(status: string | null): string {
  switch (status) {
    case "CHECKED_OK":
      return "processed";
    case "CHECKED_NOT_OK":
    case "PARSE_ERROR":
      return "withErrors";
    case "PROCESSING_ERROR":
      return "processingError";
    default:
      return "submitted";
  }
}
