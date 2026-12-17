import type { ReactNode } from "react";

export function DocumentLine({
  name,
  position,
  amount,
  children,
}: {
  name: string;
  position?: number;
  amount?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="document-line">
      {position !== undefined && (
        <span className="document-line__position">{String(position).padStart(2, "0")}</span>
      )}
      <div>
        <strong>{name}</strong>
        {children}
      </div>
      {amount && <strong className="document-line__amount">{amount}</strong>}
    </li>
  );
}
