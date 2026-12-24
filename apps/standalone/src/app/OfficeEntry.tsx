import { useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Card } from "@markiro/ui";
import type { OfficeProps } from "../office/Office.js";
import { WaitScreen } from "./screens.js";

type OfficeModule = { Office: ComponentType<OfficeProps> };
const loadOffice = () => import("../office/Office.js");

// Only the signed-in office pays for its router, exports and editors. The
// session and the station's independent sync remain owned by App while it loads.
export function OfficeEntry({
  load = loadOffice,
  ...props
}: OfficeProps & { load?: () => Promise<OfficeModule> }) {
  const { t } = useTranslation();
  const [office, setOffice] = useState<OfficeModule | "failed" | null>(null);
  useEffect(() => {
    if (office !== null) return;
    let active = true;
    void load().then(
      (module) => {
        if (active) setOffice(module);
      },
      () => {
        if (active) setOffice("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [load, office]);
  if (office === null) return <WaitScreen messageKey="shell.loading" />;
  if (office === "failed")
    return (
      <main className="standalone-screen">
        <Card className="standalone-card">
          <Alert tone="error">{t("shell.officeLoadFailed")}</Alert>
          <Button variant="primary" onClick={() => setOffice(null)}>
            {t("shell.officeLoadRetry")}
          </Button>
          <Button onClick={props.session.logout}>{t("shell.officeLoadLogout")}</Button>
        </Card>
      </main>
    );
  return <office.Office {...props} />;
}
