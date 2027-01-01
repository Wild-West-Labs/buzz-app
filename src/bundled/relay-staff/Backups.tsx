import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Input } from "../../shared/design-system/ui/Input";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { WarningCircleIcon } from "../../shared/design-system/icons";
import { CopyLabel, useCopyFeedback } from "../../shared/CopyFeedback";
import { writeClipboardText } from "../../shared/clipboard";
import type {
  BackupDto,
  BackupVerifyDto,
  BackupVerifyState,
  StaffFailure,
  StaffOutcome,
  StaffRequest,
} from "../../features/relay-staff/contract";
import { unsupported } from "../../features/relay-staff/contract";
import { describe, useRead, useSession, useWrite } from "./session";
import { Fact, Loaded, Row, time } from "./ui";

type Verify = Extract<StaffRequest, { route: "verifyBackup" }>;
type VerifyWrite = ReturnType<typeof useWrite<Verify>>;

const TONES: Record<
  BackupVerifyState,
  "neutral" | "success" | "warning" | "danger"
> = {
  never: "warning",
  running: "neutral",
  passed: "success",
  failed: "danger",
};
const STATES: Record<BackupVerifyState, string> = {
  never: "not verified",
  running: "verifying",
  passed: "verified",
  failed: "verify failed",
};
/** The relay's refusals when it has no backup folder to read. */
const NOT_AVAILABLE: Record<string, string> = {
  backups_not_configured:
    "This relay doesn't read backups. Set BUZZ_BACKUP_DIR on the relay, with the backup folder mounted read-only, to list them here.",
  backup_storage_unavailable:
    "The relay can't read its backup folder. Check that the volume is mounted.",
};
const CREATE = [
  { label: "Compose", command: "./run.sh backup" },
  {
    label: "Helm",
    command:
      "helm upgrade <release> <chart> --reuse-values --set backup.create.run=<suffix> --wait --wait-for-jobs --timeout 6h10m",
  },
  {
    label: "Helm, then",
    command:
      "helm upgrade <release> <chart> --reuse-values --set backup.create.run=",
  },
];
const restore = (id: string) => [
  { label: "Compose", command: `./run.sh restore ${id}` },
  {
    label: "Helm",
    command: `helm upgrade <release> <chart> --reuse-values --set backup.restore.id=${id} --wait --wait-for-jobs --timeout 6h10m`,
  },
  {
    label: "Helm, then",
    command:
      "helm upgrade <release> <chart> --reuse-values --set backup.restore.id=",
  },
];

const bytes = (n: number) => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
};

/**
 * The backups `buzz-admin backup create` wrote to the relay's backup folder,
 * with verify through the relay. Create and restore run offline with the
 * relay stopped, so this screen only shows their commands. A verify carries a
 * fresh request ID; one the relay did not confirm is held, and Send again
 * repeats it with the same ID.
 */
export function Backups() {
  const { context } = useSession();
  // Each open page reloads in place when this moves.
  const [generation, setGeneration] = useState(0);
  const refresh = () => setGeneration((n) => n + 1);
  const write = useWrite<Verify>("backups", refresh);
  // The Verify last pressed, so a lost reply takes focus only from it.
  const pressed = useRef<HTMLButtonElement>(null);
  useSettle(write, generation);
  // Create still runs on a relay without backup routes, but makes no backup,
  // so its commands wait until the first page shows the relay has them. The
  // answer is kept per relay, so a switch never carries it over.
  const [creatableAt, setCreatableAt] = useState<string | null>(null);
  const onCreatable = useCallback(
    (creatable: boolean) => setCreatableAt(creatable ? context.origin : null),
    [context.origin],
  );
  return (
    <div className="flex flex-col gap-4">
      {creatableAt === context.origin && (
        <SettingsGroup>
          <PreferenceRow
            title="Create a backup"
            subtitle="The relay stops while the backup is copied, so nothing writes. On Helm, the first command returns once the backup Job finishes; run the second either way to start the relay."
          />
          <Commands action="Create" commands={CREATE} />
        </SettingsGroup>
      )}
      <LastVerify write={write} pressed={pressed} />
      <div className="flex items-center gap-2">
        <p className="flex-1 text-body-sm text-secondary">
          Newest first. Verify reads the backup without changing it.
        </p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            // A started verify's result shows in its row after this read.
            if (!write.frozen) write.discard();
            refresh();
          }}
        >
          Refresh
        </Button>
      </div>
      <Page
        key={context.origin}
        write={write}
        pressed={pressed}
        generation={generation}
        onCreatable={onCreatable}
      />
    </div>
  );
}

/**
 * Ends a held verify, one the relay did not confirm, once a fresh read of its
 * backup shows that exact request: the relay took it, even if its reply was
 * lost. Another request's run proves nothing about this one.
 */
function useSettle(write: VerifyWrite, generation: number) {
  const { context } = useSession();
  const { frozen, busy, release } = write;
  const watched = frozen && !busy ? frozen : null;
  const [current] = useRead(
    watched ? { route: "getBackup", id: watched.id } : null,
    [context, watched?.requestId, generation],
  );
  const verify = current.state === "ok" ? current.value.verify : null;
  const over = watched !== null && verify?.requestId === watched.requestId;
  useEffect(() => {
    if (over && watched) release(watched.requestId);
  }, [over, watched, release]);
}

/** One page of backups, then a button that opens the next one. */
function Page({
  write,
  pressed,
  generation,
  cursor,
  onCreatable,
}: {
  write: VerifyWrite;
  pressed: RefObject<HTMLButtonElement | null>;
  generation: number;
  cursor?: string;
  /**
   * The first page reports whether its answer shows the backup routes: yes on
   * a list or a refusal for a missing folder, no on `unsupported`. Any other
   * state proves neither, so nothing is reported.
   */
  onCreatable?: (creatable: boolean) => void;
}) {
  const { context } = useSession();
  const [list, reload] = useRead(
    cursor ? { route: "listBackups", cursor } : { route: "listBackups" },
    [context, cursor],
  );
  useReloadOn(generation, reload);
  const refused = list.state === "failed" && notAvailable(list.failure);
  const creatable =
    list.state === "ok" || refused
      ? true
      : list.state === "failed" && unsupported(list.failure)
        ? false
        : null;
  // Before paint, so the commands appear with the list, not a frame after.
  useLayoutEffect(() => {
    if (creatable !== null) onCreatable?.(creatable);
  }, [onCreatable, creatable]);
  const [older, setOlder] = useState(false);
  if (refused)
    return (
      <p className="text-body-sm text-secondary" role="status">
        {refused}
      </p>
    );
  return (
    <Loaded
      read={list}
      onRetry={reload}
      unsupportedText="This relay doesn't support backups yet."
    >
      {({ backups, cursor: next }) => (
        <div className="flex flex-col gap-4">
          {backups.length === 0 && !cursor ? (
            <p className="text-body-sm text-secondary">
              No backups yet. Create one with the commands above.
            </p>
          ) : (
            <ul className="flex flex-col gap-4">
              {backups.map((backup) => (
                <Backup
                  key={backup.id}
                  backup={backup}
                  listed={list.settled}
                  write={write}
                  pressed={pressed}
                />
              ))}
            </ul>
          )}
          {next &&
            (older ? (
              <Page
                write={write}
                pressed={pressed}
                generation={generation}
                cursor={next}
              />
            ) : (
              <Button size="sm" onClick={() => setOlder(true)}>
                Show older
              </Button>
            ))}
        </div>
      )}
    </Loaded>
  );
}

/** Calls `reload` each time `key` moves after the first render. */
function useReloadOn(key: number, reload: () => void) {
  const first = useRef(key);
  useEffect(() => {
    if (key !== first.current) reload();
  }, [key, reload]);
}

function notAvailable(failure: StaffFailure) {
  return failure.code ? NOT_AVAILABLE[failure.code] : undefined;
}

/**
 * The last verify's answer, above the list so it stays when rows don't. One
 * the relay did not confirm stays held with Send again and Discard; Send again
 * takes focus, which scrolls it into view, if focus is still on (or, after a
 * WebKit click, around) the Verify pressed.
 */
function LastVerify({
  write,
  pressed,
}: {
  write: VerifyWrite;
  pressed: RefObject<HTMLButtonElement | null>;
}) {
  const { held, busy, frozen } = write;
  const last = useRef<{ outcome: StaffOutcome<unknown>; sent: Verify }>(null);
  // Keep showing the last answer while Send again is in flight, so focus
  // stays on it.
  useEffect(() => {
    if (!busy && held?.outcome && held.sent)
      last.current = { outcome: held.outcome, sent: held.sent };
  }, [busy, held]);
  const resending = busy && last.current?.sent.requestId === frozen?.requestId;
  const shown = busy ? (resending ? last.current : null) : held;
  const outcome = shown?.outcome;
  const sent = shown?.sent;
  const banner = useRef<HTMLDivElement>(null);
  const sendAgain = useRef<HTMLButtonElement>(null);
  const recovers = !!sent && !!frozen && !busy;
  useEffect(() => {
    if (busy) return;
    const button = pressed.current;
    pressed.current = null;
    if (!recovers || !button || !document.activeElement?.contains(button))
      return;
    sendAgain.current?.focus();
    banner.current?.scrollIntoView?.({ block: "nearest" });
  }, [busy, recovers, pressed]);
  if (!outcome || !sent) return null;
  const recovery = frozen && (
    <>
      <Button
        ref={sendAgain}
        size="sm"
        loading={busy}
        onClick={() => write.run()}
      >
        Send again
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={write.discard}>
        Discard
      </Button>
    </>
  );
  if (outcome.ok) {
    const { replayed } = outcome.value as BackupVerifyDto;
    return (
      <div ref={banner} className="flex flex-wrap items-center gap-2">
        <p className="text-body-sm" role="status">
          Verify {sent.id}: started. Refresh to see the result
          {replayed ? ". This repeats an earlier answer." : "."}
        </p>
        {recovery}
      </div>
    );
  }
  return (
    <div ref={banner} className="flex flex-wrap items-center gap-2">
      <p
        className="flex items-center gap-1.5 text-body-sm text-danger"
        role="alert"
      >
        <WarningCircleIcon /> Verify {sent.id}: {describe(outcome.failure)}
      </p>
      {recovery}
    </div>
  );
}

function Backup({
  backup: listedBackup,
  listed,
  write,
  pressed,
}: {
  backup: BackupDto;
  /** Moves with each list answer, so a detail read from before it is stale. */
  listed: number;
  write: VerifyWrite;
  pressed: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  // Details' verify, newer than the list's until the list answers again.
  const [read, setRead] = useState<{
    verify: BackupDto["verify"];
    listed: number;
  } | null>(null);
  const b =
    read?.listed === listed
      ? { ...listedBackup, verify: read.verify }
      : listedBackup;
  const { frozen, busy } = write;
  const verifying = busy && frozen?.id === b.id;
  return (
    <li>
      <SettingsGroup>
        <PreferenceRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{b.id}</span>
              <Badge tone={TONES[b.verify.state]}>
                {STATES[b.verify.state]}
              </Badge>
            </span>
          }
          subtitle={`Created ${time(b.createdAt)}`}
          trailing={
            <span className="flex items-center gap-1">
              <Button
                size="sm"
                variant="subtle"
                aria-label={`Verify ${b.id}`}
                // Focus stays here while a verify starts or is held, so the
                // answer's alert is announced.
                focusableWhenDisabled
                disabled={
                  ((busy || frozen !== null) && !verifying) ||
                  b.verify.state === "running"
                }
                loading={verifying}
                onClick={(event) => {
                  pressed.current = event.currentTarget;
                  write.run({
                    route: "verifyBackup",
                    id: b.id,
                    requestId: crypto.randomUUID(),
                  });
                }}
              >
                Verify
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={open}
                aria-label={`Details for ${b.id}`}
                onClick={() => setOpen(!open)}
              >
                {open ? "Hide details" : "Details"}
              </Button>
            </span>
          }
        />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-4 py-3">
          <Fact label="Size">{bytes(b.sizeBytes)}</Fact>
          <Fact label="Files">{b.objectCount.toLocaleString()}</Fact>
          <Fact label="Buzz">{b.buzzVersion}</Fact>
          <Fact label="PostgreSQL">{b.postgresVersion}</Fact>
          <Fact label="Location" mono>
            {b.location}
          </Fact>
          {b.verify.finishedAt && (
            <Fact label="Last verified">{time(b.verify.finishedAt)}</Fact>
          )}
        </div>
        {b.verify.error && (
          <PreferenceRow
            tone="danger"
            title="Verify error"
            subtitle={b.verify.error}
          />
        )}
        {open && (
          <Details
            backup={b}
            listed={listed}
            onVerify={(verify, at) => setRead({ verify, listed: at })}
          />
        )}
      </SettingsGroup>
    </li>
  );
}

/** The manifest, the last verify's findings, and how to restore. */
function Details({
  backup,
  listed,
  onVerify,
}: {
  /** Shows the verify the row shows. */
  backup: BackupDto;
  listed: number;
  /** `at` is the list answer the read started after. */
  onVerify: (verify: BackupDto["verify"], at: number) => void;
}) {
  const { context } = useSession();
  const [detail, reload] = useRead({ route: "getBackup", id: backup.id }, [
    context,
    backup.id,
  ]);
  const started = useRef(listed);
  const verify = detail.state === "ok" ? detail.value.verify : null;
  const report = useRef(onVerify);
  report.current = onVerify;
  useEffect(() => {
    if (!verify) return;
    report.current(verify, started.current);
  }, [verify]);
  // After the tagging effect above, so an old answer landing in the same
  // commit as a new list answer keeps the old tag.
  // Reread after each list answer; the reload drops any older read in flight,
  // so the answer that lands is the one started after `started`.
  const rereadAfter = useCallback(() => {
    started.current = listed;
    reload();
  }, [listed, reload]);
  useReloadOn(listed, rereadAfter);
  // Findings show only for the run the row shows.
  const current =
    verify !== null &&
    verify.requestId === backup.verify.requestId &&
    verify.state === backup.verify.state;
  return (
    <div className="flex flex-col gap-4 py-3">
      <Loaded read={detail} onRetry={reload}>
        {({ id, manifest, verify }) => (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <p className="text-body-sm font-medium">Manifest</p>
              {Object.entries(manifest).map(([key, value]) =>
                Array.isArray(value) ? null : (
                  <Row key={key} label={key} mono>
                    {String(value)}
                  </Row>
                ),
              )}
            </div>
            {Array.isArray(manifest.keepSeparately) &&
              manifest.keepSeparately.length > 0 && (
                <div className="flex flex-col gap-1">
                  <p className="text-body-sm font-medium">
                    Not in the backup: keep these separately
                  </p>
                  {manifest.keepSeparately.map((name) => (
                    <Row key={name} label="Secret" mono>
                      {name}
                    </Row>
                  ))}
                </div>
              )}
            {current && verify.findings.length > 0 && (
              <div className="flex flex-col gap-1">
                <p className="text-body-sm font-medium">Verify findings</p>
                <ul className="flex flex-col gap-1">
                  {verify.findings.map((finding, index) => (
                    // Findings have no ID; the relay's order is stable.
                    // biome-ignore lint/suspicious/noArrayIndexKey: see above
                    <li key={index}>
                      <Row label={finding.kind}>{finding.detail}</Row>
                    </li>
                  ))}
                </ul>
                {verify.truncated && (
                  <p className="text-caption text-secondary">
                    The relay shows only the first {verify.findings.length}{" "}
                    findings.
                  </p>
                )}
              </div>
            )}
            {/* Only for an ID the relay's detail answer confirmed. */}
            <div className="flex flex-col gap-1">
              <p className="text-body-sm font-medium">Restore this backup</p>
              <p className="text-body-sm text-secondary">
                If verify failed only on git repositories, the backup still
                restores; those repositories come back as broken as they were.
                Restore runs offline. The relay's database schema must match the
                backup's, so the safest choice is the Buzz version that made it
                ({backup.buzzVersion}). If the relay uses a read replica, remove
                READ_DATABASE_URL before you restore. Set it back only for a
                caught-up replica of the restored database. Set search to
                Postgres before you restore, including any live flag that
                overrides it.
              </p>
              <p className="text-body-sm text-secondary">
                On Compose, the command verifies the backup, asks before
                deleting the bundled database, object storage and Redis data,
                then restores and starts the relay.
              </p>
              <p className="text-body-sm text-secondary">
                On Helm, provide an empty database and bucket. The first upgrade
                stops the relay and returns once the restore Job finishes. Run
                the second only if the Job succeeded: it brings the relay back.
                If the Job failed, read its log first. If it refused because the
                database or bucket isn't empty, don't clear them: point the
                restore at new, empty ones. Only if the log shows the restore
                had started writing, keep the relay stopped and empty them. Then
                delete the Job and run the first command again.
              </p>
            </div>
            <Commands action="Restore" commands={restore(id)} />
          </div>
        )}
      </Loaded>
    </div>
  );
}

function Commands({
  action,
  commands,
}: {
  action: string;
  commands: { label: string; command: string }[];
}) {
  return (
    <div className="flex flex-col gap-2 py-3">
      {commands.map(({ label, command }) => (
        <Command
          key={label}
          name={`${action} ${label}`}
          label={label}
          command={command}
        />
      ))}
    </div>
  );
}

function Command({
  name,
  label,
  command,
}: {
  name: string;
  label: string;
  command: string;
}) {
  const { copied, failed, copy, status } = useCopyFeedback({
    reportsRefusal: true,
  });
  return (
    <div className="flex items-center gap-2">
      <span className="w-20 shrink-0 text-caption text-secondary">{label}</span>
      <Input
        aria-label={`${name} command`}
        value={command}
        readOnly
        onFocus={(event) => event.currentTarget.select()}
      />
      <Button
        variant="subtle"
        aria-label={`Copy ${name} command`}
        onClick={() => void copy(() => writeClipboardText(command))}
      >
        <CopyLabel label="Copy" copied={copied} failed={failed} />
      </Button>
      {status}
    </div>
  );
}
