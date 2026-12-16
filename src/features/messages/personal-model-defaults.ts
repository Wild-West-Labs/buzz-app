import { useCallback, useSyncExternalStore } from "react";
import {
  readView,
  subscribeView,
  viewRevision,
  viewScopePurgeToken,
  writeView,
} from "../../shared/view-state";
import type { DraftPicks } from "./ComposerModels";

/** Per-agent personal model and effort defaults, partitioned by community and viewer. */
export const PERSONAL_MODEL_DEFAULTS_KEY = "composer:personal-model-defaults";

const EMPTY: DraftPicks = Object.freeze({});
const fallbackByScope = new Map<
  string,
  { purgeToken: string | null | undefined; picks: DraftPicks }
>();
const snapshotCache = new Map<
  string,
  { revision: string | null | undefined; picks: DraftPicks }
>();
const localListeners = new Map<string, Set<() => void>>();

function notifyLocal(scope: string) {
  for (const listener of localListeners.get(scope) ?? []) listener();
}

function subscribeLocal(scope: string, listener: () => void) {
  let listeners = localListeners.get(scope);
  if (!listeners) {
    listeners = new Set();
    localListeners.set(scope, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (!listeners?.size) localListeners.delete(scope);
  };
}

function sanitizePick(value: unknown): DraftPicks[string] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  const model =
    typeof record.model === "string" && record.model.trim()
      ? record.model.trim()
      : undefined;
  const effort =
    typeof record.effort === "string" && record.effort.trim()
      ? record.effort.trim()
      : undefined;
  const type =
    typeof record.type === "string" && record.type.trim()
      ? record.type.trim()
      : undefined;
  if (!model && !effort) return undefined;
  return Object.freeze({
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(type ? { type } : {}),
  });
}

export function parsePersonalModelDefaults(
  revision: string | null | undefined,
): DraftPicks {
  if (!revision) return EMPTY;
  let saved: unknown;
  try {
    saved = JSON.parse(revision);
  } catch {
    return EMPTY;
  }
  return parsePersonalModelDefaultsValue(saved);
}

function parsePersonalModelDefaultsValue(saved: unknown): DraftPicks {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return EMPTY;
  const entries = Object.entries(saved).flatMap(([pubkey, raw]) => {
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return [];
    const pick = sanitizePick(raw);
    return pick ? ([[pubkey, pick]] as const) : [];
  });
  return entries.length ? Object.freeze(Object.fromEntries(entries)) : EMPTY;
}

function activeFallback(scope: string): DraftPicks | undefined {
  const entry = fallbackByScope.get(scope);
  if (!entry) return undefined;
  if (entry.purgeToken !== viewScopePurgeToken(scope)) {
    fallbackByScope.delete(scope);
    return undefined;
  }
  return entry.picks;
}

/** Reads the viewer's saved personal model/effort defaults for one community scope. */
export function readPersonalModelDefaults(scope: string): DraftPicks {
  const fallback = activeFallback(scope);
  if (fallback) return fallback;
  const revision = viewRevision(scope, PERSONAL_MODEL_DEFAULTS_KEY);
  const cached = snapshotCache.get(scope);
  if (cached && cached.revision === revision) return cached.picks;
  const parsed =
    revision === undefined
      ? parsePersonalModelDefaultsValue(
          readView<unknown>(scope, PERSONAL_MODEL_DEFAULTS_KEY, null),
        )
      : parsePersonalModelDefaults(revision);
  snapshotCache.set(scope, { revision, picks: parsed });
  return parsed;
}

/** Saves or clears one agent's personal default model/effort in `scope`. */
export function setPersonalModelDefault(
  scope: string,
  pubkey: string,
  pick: DraftPicks[string] | undefined,
): boolean {
  if (!/^[0-9a-f]{64}$/.test(pubkey)) return false;
  const sanitized = pick ? sanitizePick(pick) : undefined;
  const current = readPersonalModelDefaults(scope);
  const nextRecord: Record<string, DraftPicks[string]> = { ...current };
  if (sanitized) nextRecord[pubkey] = sanitized;
  else delete nextRecord[pubkey];
  const next = Object.keys(nextRecord).length
    ? Object.freeze(nextRecord)
    : EMPTY;
  const saved = writeView(
    scope,
    PERSONAL_MODEL_DEFAULTS_KEY,
    next === EMPTY ? null : next,
  );
  if (saved) {
    fallbackByScope.delete(scope);
    const revision = viewRevision(scope, PERSONAL_MODEL_DEFAULTS_KEY);
    snapshotCache.set(scope, { revision, picks: next });
  } else {
    fallbackByScope.set(scope, {
      purgeToken: viewScopePurgeToken(scope),
      picks: next,
    });
    snapshotCache.delete(scope);
  }
  notifyLocal(scope);
  return saved;
}

/** Reactive personal model/effort defaults for one community + viewer scope. */
export function usePersonalModelDefaults(
  scope: string | undefined,
): DraftPicks {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!scope) return () => {};
      const stopView = subscribeView(
        scope,
        (key) => {
          if (key === undefined) fallbackByScope.delete(scope);
          snapshotCache.delete(scope);
          listener();
        },
        PERSONAL_MODEL_DEFAULTS_KEY,
      );
      const stopLocal = subscribeLocal(scope, listener);
      return () => {
        stopView();
        stopLocal();
      };
    },
    [scope],
  );
  const snapshot = useCallback(
    () => (scope ? readPersonalModelDefaults(scope) : EMPTY),
    [scope],
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
