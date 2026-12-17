import { Button } from "@markiro/ui";
import { useTranslation } from "react-i18next";

// The platform returns an offset for the next page, not a total count.
export function OffsetPager({
  label,
  offset,
  size,
  count,
  nextOffset,
  onChange,
}: {
  label: string;
  offset: number;
  size: number;
  count: number;
  nextOffset: number | null;
  onChange: (offset: number) => void;
}) {
  const { t } = useTranslation();
  const limitReached = nextOffset !== null && nextOffset > 10000;
  if (!offset && nextOffset === null) return null;
  return (
    <footer className="registry-footer">
      <span aria-live="polite">
        {count > 0 && `${offset + 1}–${offset + count}`}
        {limitReached && " " + t("offsetPager.limit")}
      </span>
      <div role="group" aria-label={label}>
        <Button
          variant="ghost"
          disabled={offset === 0}
          onClick={() => onChange(Math.max(offset - size, 0))}
        >
          {t("reports.previous")}
        </Button>
        <Button
          variant="ghost"
          disabled={nextOffset === null || limitReached}
          onClick={() => {
            if (nextOffset !== null) onChange(nextOffset);
          }}
        >
          {t("reports.next")}
          <span aria-hidden="true"> →</span>
        </Button>
      </div>
    </footer>
  );
}
