import { useCallback, useEffect, useSyncExternalStore } from "react";
import { linkedMessage } from "../conversation/linked-message";
import { threadTitleText } from "../messages/thread-title-line";
import type { RelaySession } from "./session";
import type { StarredThread } from "./sidebar-preferences";
import {
  readFavoriteThreadCustomName,
  subscribeThreadTabNames,
} from "./thread-tab-names";
import type { ThreadView } from "./threads";

export type FavoriteThreadTitle =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; title: string }>
  | Readonly<{ status: "unavailable" }>;

const loadingTitle: FavoriteThreadTitle = Object.freeze({ status: "loading" });
const unavailableTitle: FavoriteThreadTitle = Object.freeze({
  status: "unavailable",
});

export function favoriteThreadKey(
  channelId: string,
  rootEventId: string,
): string {
  return `${channelId}\0${rootEventId}`;
}

export function isThreadFavorited(
  starredThreads: readonly StarredThread[] | undefined,
  channelId: string,
  rootEventId: string,
): boolean {
  return !!starredThreads?.some(
    (entry) =>
      entry.channelId === channelId && entry.rootEventId === rootEventId,
  );
}

type Want = {
  channelId: string;
  rootEventId: string;
  refs: number;
  failed: boolean;
};

// Bounded background thread-root lookups, mirroring linked-message.ts so
// favorited threads never saturate relay reads on startup or reconnect.
const CONCURRENT = 4;
const titleCaches = new WeakMap<RelaySession, ReturnType<typeof createCache>>();

function createCache(session: RelaySession) {
  const resolved = new Map<string, FavoriteThreadTitle>();
  const wanted = new Map<string, Want>();
  const running = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  let scheduled = false;
  let reconnect: (() => void) | undefined;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const setResolved = (key: string, entry: FavoriteThreadTitle) => {
    const previous = resolved.get(key);
    if (
      previous?.status === entry.status &&
      (previous.status !== "ready" ||
        entry.status !== "ready" ||
        previous.title === entry.title)
    )
      return;
    resolved.set(key, entry);
    wanted.delete(key);
    notify();
  };

  function windowTitle(
    channelId: string,
    rootEventId: string,
  ): string | undefined {
    const window = session.channels.window(channelId);
    if (window.freshness === "cached") return undefined;
    const row = window.rows.find(
      (candidate) =>
        candidate.id === rootEventId &&
        !candidate.membership &&
        !candidate.huddle,
    );
    if (!row) return undefined;
    return threadTitleText(row.content, row.attachments) || "Untitled thread";
  }

  function retryOnReconnect() {
    if (reconnect) return;
    let connected = session.live.snapshot().status === "connected";
    reconnect = session.live.subscribe(() => {
      const now = session.live.snapshot().status === "connected";
      if (now && !connected) {
        reconnect?.();
        reconnect = undefined;
        for (const want of wanted.values()) want.failed = false;
        pump();
      }
      connected = now;
    });
  }

  function pump() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      for (const [key, want] of wanted) {
        if (want.failed || running.has(key)) continue;
        const fromWindow = windowTitle(want.channelId, want.rootEventId);
        if (fromWindow !== undefined) {
          setResolved(
            key,
            Object.freeze({ status: "ready", title: fromWindow }),
          );
        } else if (running.size < CONCURRENT) {
          start(key, want);
        }
      }
    });
  }

  function start(key: string, want: Want) {
    let view: ThreadView | undefined;
    let unsubscribe = () => {};
    const settle = (result?: FavoriteThreadTitle) => {
      if (running.get(key) !== settle) return;
      running.delete(key);
      unsubscribe();
      view?.dispose();
      if (result) {
        setResolved(key, result);
      } else if (wanted.get(key) === want) {
        want.failed = true;
        retryOnReconnect();
      }
      pump();
    };
    running.set(key, settle);
    try {
      view = session.thread(want.channelId, want.rootEventId, {
        exact: true,
        priority: "background",
      });
    } catch {
      settle();
      return;
    }
    const owned = view;
    const check = () => {
      const snap = owned.snapshot();
      const { message, ready, stopped } = linkedMessage(snap, want.rootEventId);
      if (ready && message) {
        const title =
          threadTitleText(message.content, message.attachments) ||
          "Untitled thread";
        settle(Object.freeze({ status: "ready", title }));
      } else if (stopped) {
        const deleted =
          snap.targetStatus === "unavailable" ||
          (snap.status === "ready" && !message && !snap.canLoadMore);
        settle(deleted ? unavailableTitle : undefined);
      }
    };
    unsubscribe = owned.subscribe(check);
    check();
    if (running.get(key) === settle) void owned.refresh();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (key: string) => resolved.get(key),
    seed(channelId: string, rootEventId: string, title: string) {
      const trimmed = title.trim();
      if (!trimmed) return;
      const key = favoriteThreadKey(channelId, rootEventId);
      setResolved(key, Object.freeze({ status: "ready", title: trimmed }));
    },
    want(channelId: string, rootEventId: string) {
      const key = favoriteThreadKey(channelId, rootEventId);
      if (resolved.has(key)) return () => {};
      const want = wanted.get(key) ?? {
        channelId,
        rootEventId,
        refs: 0,
        failed: false,
      };
      want.refs++;
      wanted.set(key, want);
      pump();
      return () => {
        if (--want.refs || wanted.get(key) !== want) return;
        wanted.delete(key);
        running.get(key)?.();
      };
    },
  };
}

function cacheFor(session: RelaySession) {
  let cache = titleCaches.get(session);
  if (!cache) {
    cache = createCache(session);
    titleCaches.set(session, cache);
  }
  return cache;
}

/** Seed a known root message title immediately when favoriting from a live row. */
export function seedFavoriteThreadTitle(
  session: RelaySession,
  channelId: string,
  rootEventId: string,
  title: string,
) {
  cacheFor(session).seed(channelId, rootEventId, title);
}

/** Resolve a favorited thread's title from the live channel window or a bounded
 * background lookup for unopened channels. */
export function useFavoriteThreadTitle(
  session: RelaySession,
  channelId: string,
  rootEventId: string,
): FavoriteThreadTitle {
  const cache = cacheFor(session);
  const key = favoriteThreadKey(channelId, rootEventId);

  const subscribeCustomTitle = useCallback(
    (listener: () => void) => subscribeThreadTabNames(session, listener),
    [session],
  );
  const customTitle = useSyncExternalStore(
    subscribeCustomTitle,
    () => readFavoriteThreadCustomName(session, channelId, rootEventId),
    () => undefined,
  );

  const subscribeWindow = useCallback(
    (listener: () => void) =>
      session.channels.subscribeWindow(channelId, listener),
    [session.channels, channelId],
  );
  const windowRowTitle = useSyncExternalStore(
    subscribeWindow,
    () => {
      const window = session.channels.window(channelId);
      if (window.freshness === "cached") return undefined;
      const row = window.rows.find(
        (candidate) =>
          candidate.id === rootEventId &&
          !candidate.membership &&
          !candidate.huddle,
      );
      if (!row) return undefined;
      return threadTitleText(row.content, row.attachments) || "Untitled thread";
    },
    () => undefined,
  );

  const cached = useSyncExternalStore(
    cache.subscribe,
    () => cache.get(key),
    () => undefined,
  );

  useEffect(() => {
    if (windowRowTitle !== undefined) {
      cache.seed(channelId, rootEventId, windowRowTitle);
      return;
    }
    if (customTitle !== undefined) return;
    if (!cached) return cache.want(channelId, rootEventId);
  }, [cache, channelId, rootEventId, windowRowTitle, customTitle, cached]);

  if (customTitle !== undefined) return { status: "ready", title: customTitle };
  if (windowRowTitle !== undefined)
    return { status: "ready", title: windowRowTitle };
  return cached ?? loadingTitle;
}
