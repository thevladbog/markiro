import { DomainError } from "@markiro/domain";

import { ChzError, chzConnectionSchema, type ChzConnection } from "../../host/chz-aggregation.js";
import { HostError } from "../../host/client.js";
import { useOfficeSession } from "../office-session.js";
import { useThisDeviceId } from "../this-device.js";

/** A thumbprint points at a key in this Windows user's store. Preferences stay on this PC. */
export function useChzConnectionKey(): string {
  const { user } = useOfficeSession();
  const deviceId = useThisDeviceId();
  return ["markiro.standalone.chz", deviceId ?? "local", user.id].join(".");
}

export function readChzConnection(key: string): ChzConnection | null {
  try {
    const serialized = localStorage.getItem(key);
    if (serialized === null) return null;
    const value: unknown = JSON.parse(serialized);
    return chzConnectionSchema.safeParse(value).data ?? null;
  } catch {
    return null;
  }
}

export function saveChzConnection(key: string, value: ChzConnection): void {
  localStorage.setItem(key, JSON.stringify(chzConnectionSchema.parse(value)));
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
