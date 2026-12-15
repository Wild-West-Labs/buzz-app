import type { RelayEvent } from "./events.ts";
import type { LiveSubscription } from "./live.ts";

export const SHARED_SECRET_RECEIPT = 24973;
const REQUEST = 24972;
const HEX = /^[0-9a-f]{64}$/;

export type SharedSecretSubmission =
  | { phase: "challenge" }
  | { phase: "save"; challenge: RelayEvent; name: string; value: string };

export type SharedSecretSigner = (
  service: string,
  submission: SharedSecretSubmission,
) => Promise<RelayEvent>;

export type SharedSecretWriter = (
  service: string,
  name: string,
  value: string,
) => Promise<"saved" | "denied" | "retry">;

// The host can dispatch on the selected session without exposing a writer
// through the plugin-visible relay read model.
export const sharedSecretWriters = new WeakMap<object, SharedSecretWriter>();

export type SharedSecretReceiptSink = {
  event(event: RelayEvent): void;
  eose(): void;
  closed(reason: string): void;
};

export async function saveSharedSecret(
  traffic: LiveSubscription,
  seal: SharedSecretSigner,
  viewer: string,
  service: string,
  name: string,
  value: string,
  signal: AbortSignal,
): Promise<"saved" | "denied" | "retry"> {
  const publish = traffic.publish?.bind(traffic);
  if (
    !publish ||
    !traffic.watchSharedSecretReceipt ||
    !HEX.test(service) ||
    viewer === service ||
    !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name) ||
    !value ||
    new TextEncoder().encode(value).byteLength > 4096
  )
    throw new Error("Private relay submission unavailable");

  signal.throwIfAborted();
  const socket = new AbortController();
  const active = AbortSignal.any([signal, socket.signal]);
  let ready = () => {};
  let receive: ((receipt: RelayEvent) => void) | undefined;
  const fail = () =>
    socket.abort(new Error("Private relay submission interrupted"));
  const dispose = traffic.watchSharedSecretReceipt(service, {
    eose: () => ready(),
    closed: fail,
    event(receipt) {
      if (
        receipt.kind === SHARED_SECRET_RECEIPT &&
        receipt.pubkey === service &&
        Math.abs(receipt.created_at - Math.floor(Date.now() / 1000)) <= 30 &&
        receipt.tags.length === 2 &&
        receipt.tags[0]?.length === 2 &&
        receipt.tags[0]?.[0] === "p" &&
        receipt.tags[0]?.[1] === viewer &&
        receipt.tags[1]?.length === 2 &&
        receipt.tags[1]?.[0] === "e"
      )
        receive?.(receipt);
    },
  });
  function wait<T>(register: (resolve: (value: T) => void) => void) {
    return new Promise<T>((resolve, reject) => {
      const cancelled = () => reject(active.reason);
      if (active.aborted) return cancelled();
      active.addEventListener("abort", cancelled, { once: true });
      register((result) => {
        active.removeEventListener("abort", cancelled);
        resolve(result);
      });
    });
  }
  const exchange = async (submission: SharedSecretSubmission) => {
    active.throwIfAborted();
    const request = await seal(service, submission);
    active.throwIfAborted();
    if (request.kind !== REQUEST || request.pubkey !== viewer)
      throw new Error("Invalid private relay submission");
    const received = wait<RelayEvent>((resolve) => {
      receive = (receipt) => {
        if (receipt.tags[1]?.[1] === request.id) resolve(receipt);
      };
    });
    let resend: ReturnType<typeof setTimeout> | undefined;
    try {
      // A relay OK is only a transport acknowledgement. If a store receipt
      // goes missing after OK, retransmit the exact same signed save once.
      const delivered = publish(request, active).then(() => {
        if (submission.phase === "save" && !active.aborted) {
          resend = setTimeout(() => {
            if (!active.aborted) void publish(request, active).catch(() => {});
          }, 4_000);
        }
      });
      const [, receipt] = await Promise.all([delivered, received]);
      return receipt;
    } finally {
      clearTimeout(resend);
      receive = undefined;
    }
  };

  try {
    await wait<void>((resolve) => {
      ready = resolve;
    });
    const challenge = await exchange({ phase: "challenge" });
    if (challenge.content === "retry") return "retry";
    if (challenge.content === "denied") return "denied";
    if (!/^challenge:[0-9a-f]{64}$/.test(challenge.content))
      throw new Error("Invalid private relay challenge");
    const result = await exchange({ phase: "save", challenge, name, value });
    if (result.content === "saved" || result.content === "denied")
      return result.content;
    return "retry";
  } finally {
    socket.abort();
    dispose();
  }
}
