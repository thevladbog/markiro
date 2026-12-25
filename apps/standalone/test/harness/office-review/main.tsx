import "@markiro/ui/styles.css";
import "../../../src/app/shell.css";
import "../../../src/office/list/list.css";
import "../../../src/office/avatar/profile.css";
import "../../../src/floor/floor-kit.css";
import "../../../src/i18n/index.js";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@markiro/ui";

import { Office } from "../../../src/office/Office.js";
import type { OfficeSessionValue } from "../../../src/office/office-session.js";
import type { LocalExecutor } from "../../../src/local/executor.js";
import type {
  HardwareApi,
  ScannerConfig,
  ScannerSnapshot,
} from "../../../src/hardware/hardware.js";
import { createPrintRuntime } from "../../../src/floor/print/print-runtime.js";
import {
  createComScanSource,
  createKeyboardWedgeSource,
  mergeScanSources,
} from "../../../src/floor/scan-source.js";
import { api, createReviewApi, user } from "./data.js";
import { poolPrintResponses } from "./pool-print-data.js";
import { shiftDesignResponses } from "./shift-design-data.js";
import { AboutProvider } from "../../../src/office/info/about-context.js";
import type { AboutApi } from "../../../src/office/info/about-api.js";
import { UpdateShellProvider } from "../../../src/office/info/update-context.js";
import { UpdateShellError, type UpdateShell } from "../../../src/office/info/update-shell.js";
import { DEVICE_STATUS, observation } from "../../support/fixtures.js";
const params = new URLSearchParams(location.search);

// Browser-only demonstration adapters. No real host, local database, printer or COM port is used.
const stored = new Map<string, string>([
  ["scanners", JSON.stringify([{ port: "COM3", baud: 9600 }])],
]);
const local: LocalExecutor = {
  async query(sql, _params, row) {
    if (sql !== "SELECT key, value FROM workstation_settings")
      throw new Error("Unexpected preview query");
    return [...stored].map(([key, value]) => row.parse({ key, value }));
  },
  async transaction(statements) {
    if (params.get("scannerSave") === "fail") throw new Error("Synthetic local save failure");
    return statements.map((statement) => {
      if (!statement.sql.startsWith("INSERT INTO workstation_settings"))
        throw new Error("Unexpected preview write");
      const [key, value] = statement.values ?? [];
      if (typeof key !== "string" || typeof value !== "string")
        throw new Error("Invalid preview setting");
      stored.set(key, value);
      return 1;
    });
  },
};
let configured: readonly ScannerConfig[] = [{ port: "COM3", baud: 9600 }];
let revision = 1;
const statusListeners = new Set<(snapshot: ScannerSnapshot) => void>();
const scanListeners = new Set<(raw: string) => void>();
const snapshot = (): ScannerSnapshot => ({
  revision,
  scanners: configured.map((scanner) => ({ ...scanner, status: "connected" })),
});
const hardware: HardwareApi = {
  printBytes: async () => ({ sent: false, code: "unsupported" }),
  listUsbPrinters: async () => [],
  listSerialPorts: async () => ["COM3", "COM4", "COM7"],
  configureScanners: async (scanners) => {
    configured = scanners;
    revision += 1;
    for (const listener of statusListeners) listener(snapshot());
  },
  closeScanners: async () => {
    configured = [];
  },
  watchScanners: async (listener) => {
    statusListeners.add(listener);
    listener(snapshot());
    return () => {
      statusListeners.delete(listener);
    };
  },
  onScan: async (listener) => {
    scanListeners.add(listener);
    return () => {
      scanListeners.delete(listener);
    };
  },
  setSystemAwake: async () => undefined,
};
const source = mergeScanSources(createKeyboardWedgeSource(), createComScanSource(hardware.onScan));
declare global {
  interface Window {
    officeReviewEmitScan: (raw: string) => void;
  }
}
window.officeReviewEmitScan = (raw) => {
  for (const listener of scanListeners) listener(raw);
};
function scenarioApi(scenario: string | null) {
  if (scenario === "shift") return createReviewApi(shiftDesignResponses);
  if (scenario === "pool-print") return createReviewApi(poolPrintResponses());
  return api;
}
const session: OfficeSessionValue = {
  user: params.get("role") === "technologist" ? { ...user, role: "technologist" } : user,
  api: scenarioApi(params.get("scenario")),
  call: (operation) => operation("office-preview-session"),
  logout: () => undefined,
  signOut: () => undefined,
  refreshUser: async () => undefined,
};
const theme = params.get("theme") === "light" ? "light" : "dark";
const about: AboutApi = {
  appVersion: async () => "1.3.0",
  installRole: async () => "office",
  pairing: async () => DEVICE_STATUS,
  hello: async () => ({
    ...observation(true),
    hello: { ...observation(true).hello, version: "1.3.0" },
  }),
  system: async () => ({ os: "Windows 11", arch: "x64", webview: "WebView2 130.0.2849.80" }),
  openLink: async () => undefined,
};
const updateShell: UpdateShell = {
  scan: async () => [],
  verify: async () => {
    throw new UpdateShellError("unsupported", "Browser preview");
  },
  install: async () => {
    throw new UpdateShellError("unsupported", "Browser preview");
  },
  outcome: async () => null,
  dismissOutcome: async () => undefined,
  openFolder: async () => undefined,
};
const root = document.getElementById("root");
if (root === null) throw new Error("No preview root");
createRoot(root).render(
  <ThemeProvider defaultTheme={theme}>
    <AboutProvider value={about}>
      <UpdateShellProvider value={updateShell}>
        <Office
          session={session}
          initialPath={params.get("path") ?? "/"}
          link={{
            state: params.get("link") === "offline" ? "offline" : "online",
            lastContactAt: Date.now(),
            lastError: params.get("link") === "offline" ? "unreachable" : null,
            seq: 1,
          }}
          sync={{ kind: "done", synced: 10, failure: null, quarantined: 0 }}
          scanner={{ source, local, hardware, printing: createPrintRuntime(hardware.printBytes) }}
        />
      </UpdateShellProvider>
    </AboutProvider>
  </ThemeProvider>,
);
