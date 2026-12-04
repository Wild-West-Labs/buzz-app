import type {
  ActionStatusColor,
  ActionStatusRow,
} from "../relay/action-status";
import styles from "./ActionStatusList.module.css";

const STATUS_INDICATOR: Record<ActionStatusColor, string> = {
  green: "🟢",
  yellow: "🟡",
  red: "🔴",
};

function statusLabel(row: ActionStatusRow): string {
  if (row.color === "green")
    return row.operation === "complete" ? "Completed" : "No action";
  if (row.color === "yellow") return "Optional";
  return "Action needed";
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
            className={`${styles.row} text-body-sm`}
            data-action-status={row.color}
            data-action-status-self={isViewer ? "" : undefined}
          >
            <strong className={`${styles.owner} text-label-sm`}>
              {owner}:
            </strong>{" "}
            <span
              className={styles.indicator}
              data-status={row.color}
              role="img"
              aria-label={label}
              title={label}
            >
              <span aria-hidden="true">{STATUS_INDICATOR[row.color]}</span>
            </span>
            {row.requestedAction && (
              <>
                {" "}
                <span className={styles.action}>{row.requestedAction}</span>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
