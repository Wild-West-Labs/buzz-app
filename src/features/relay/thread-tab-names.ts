import { readView, subscribeView, writeView } from "../../shared/view-state";
import type { RelaySession } from "./session";

export const THREAD_TAB_NAMES_KEY = "tab-names";
const MAX_THREAD_TAB_NAMES = 256;

export function threadTabNameKey(channelId: string, rootId: string): string {
  return `${channelId}:${rootId}`;
}

type SessionMemory = {
  names: Map<string, string>;
  listeners: Set<() => void>;
};

const memoryBySession = new WeakMap<RelaySession, SessionMemory>();

function memoryFor(session: RelaySession): SessionMemory {
  let memory = memoryBySession.get(session);
  if (!memory) {
    memory = { names: new Map(), listeners: new Set() };
    memoryBySession.set(session, memory);
  }
  return memory;
}

function notifyMemory(memory: SessionMemory) {
  for (const listener of memory.listeners) listener();
}

function savedNames(scope: string): Map<string, string> {
  const names = readView<unknown>(scope, THREAD_TAB_NAMES_KEY, undefined);
  return new Map(
    names && typeof names === "object" && !Array.isArray(names)
      ? Object.entries(names).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        )
      : [],
  );
}

/** A thread's saved custom tab name, "" once cleared, or undefined if never named. */
export function readSavedThreadTabName(
  scope: string,
  key: string,
): string | undefined {
  return savedNames(scope).get(key);
}

/** Saves a thread tab name as the newest in scoped view state; undefined forgets it. */
export function saveSavedThreadTabName(
  scope: string,
  key: string,
  name: string | undefined,
): boolean {
  const names = savedNames(scope);
  const existed = names.delete(key);
  if (name !== undefined) names.set(key, name);
  if (!existed && name === undefined) return true;
  return writeView(
    scope,
    THREAD_TAB_NAMES_KEY,
    Object.fromEntries([...names].slice(-MAX_THREAD_TAB_NAMES)),
  );
}

/** Updates a thread's custom tab name in scoped view state (when signed in) or
 * session memory (for viewerless sessions or when local storage writes fail). */
export function setSessionThreadTabName(
  session: RelaySession,
  key: string,
  name: string | undefined,
): void {
  const scope = session.viewer ? session.scope : undefined;
  const memory = memoryFor(session);
  if (scope) {
    if (saveSavedThreadTabName(scope, key, name)) {
      if (memory.names.delete(key)) notifyMemory(memory);
      return;
    }
  }
  const previous = memory.names.get(key);
  const existed = memory.names.has(key);
  if (name === undefined) {
    if (!existed) return;
    memory.names.delete(key);
  } else {
    if (existed && previous === name) return;
    memory.names.set(key, name);
  }
  notifyMemory(memory);
}

/** Reads a thread's raw custom tab name (including "" when explicitly cleared). */
export function readSessionThreadTabName(
  session: RelaySession,
  key: string,
): string | undefined {
  const memory = memoryBySession.get(session);
  if (memory?.names.has(key)) return memory.names.get(key);
  return session.viewer && session.scope
    ? readSavedThreadTabName(session.scope, key)
    : undefined;
}

/** Reads a thread's custom tab name for a session, or undefined when unnamed or cleared. */
export function readFavoriteThreadCustomName(
  session: RelaySession,
  channelId: string,
  rootEventId: string,
): string | undefined {
  const raw = readSessionThreadTabName(
    session,
    threadTabNameKey(channelId, rootEventId),
  );
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed || undefined;
}

/** Subscribes to custom thread tab name changes for a session (same-window,
 * cross-window storage events, scope purge, and in-memory updates). */
export function subscribeThreadTabNames(
  session: RelaySession,
  listener: () => void,
): () => void {
  const memory = memoryFor(session);
  memory.listeners.add(listener);
  const scope = session.viewer ? session.scope : undefined;
  const unsubscribeView = scope
    ? subscribeView(scope, listener, THREAD_TAB_NAMES_KEY)
    : undefined;
  return () => {
    memory.listeners.delete(listener);
    unsubscribeView?.();
  };
}
