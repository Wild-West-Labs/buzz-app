import {
  CheckCircleIcon,
  QuestionIcon,
  WarningCircleIcon,
} from "../../shared/design-system/icons";
import type { ActionStatusRow } from "../relay/action-status";
import styles from "./ActionStatusList.module.css";

function statusLabel(row: ActionStatusRow): string {
  if (row.color === "green")
    return row.operation === "complete" ? "Completed" : "No action";
  if (row.color === "yellow") return "Optional";
  return "Action needed";
}

function StatusIcon({ color }: { color: ActionStatusRow["color"] }) {
  if (color === "green")
    return <CheckCircleIcon size={14} aria-hidden="true" />;
  if (color === "yellow") return <QuestionIcon size={14} aria-hidden="true" />;
  return <WarningCircleIcon size={14} aria-hidden="true" />;
}

/** Display-only action status rows derived from a validated signed v1 footer.
 * Shows "You" only when the signed-in viewer's pubkey matches an individual row,
 * otherwise uses the signed ownerName fallback, and renders action text as text. */
export function ActionStatusList({
  rows,
  viewer,
  withDivider = false,
}: {
  rows: readonly ActionStatusRow[];
  viewer: string | undefined;
  withDivider?: boolean;
}) {
  if (!rows.length) return null;
  const seen = new Map<string, number>();
  return (
    <ul
      className={styles.list}
      data-action-statuses=""
      data-divider={withDivider || undefined}
      aria-label="Action statuses"
    >
      {rows.map((row) => {
        const isViewer = !!viewer && row.ownerPubkey === viewer;
        const owner = isViewer ? "You" : row.ownerName;
        const label = statusLabel(row);
        const baseKey = row.actionId ?? `${row.ownerPubkey}:${row.color}`;
        const occurrence = (seen.get(baseKey) ?? 0) + 1;
        seen.set(baseKey, occurrence);
        const key = occurrence === 1 ? baseKey : `${baseKey}#${occurrence}`;
        return (
          <li
            key={key}
            className={styles.row}
            data-action-status={row.color}
            data-action-status-self={isViewer ? "" : undefined}
          >
            <span
              className={`${styles.badge} text-caption`}
              data-status={row.color}
            >
              <StatusIcon color={row.color} />
              <span>{label}</span>
            </span>
            <strong className={`${styles.owner} text-label-sm`}>{owner}</strong>
            {row.requestedAction && (
              <span className={`${styles.action} text-body-sm`}>
                {row.requestedAction}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
