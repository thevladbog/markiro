import { Badge } from "@markiro/ui";
import { useTranslation } from "react-i18next";

import type { ChzEnvironment } from "../../host/chz-aggregation.js";

export function Contour({
  environment,
  compact = false,
}: {
  environment: ChzEnvironment;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const label = compact
    ? t(`office.chz.${environment}`)
    : t(`office.chzDocuments.contour.${environment}`);
  return <Badge tone={environment === "sandbox" ? "warn" : "steel"}>{label}</Badge>;
}
