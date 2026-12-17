import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, UiSymbol } from "@markiro/ui";

export function RecordIdentifier({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation();
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  }
  return (
    <div className="record-tools">
      <code>{value}</code>
      <Button
        size="compact"
        variant="ghost"
        title={label}
        aria-label={label}
        onBlur={() => setFeedback(null)}
        onClick={() => void copy()}
      >
        <UiSymbol name="copy" />
      </Button>
      <span role="status">{feedback && t(`recordId.${feedback}`)}</span>
    </div>
  );
}
