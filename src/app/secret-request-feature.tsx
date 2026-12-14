import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authTagOwner } from "../features/agents/owner-attestation";
import { useIdentityNames } from "../features/identity-names/react";
import type { ChannelMessage } from "../features/relay/contracts";
import { SECRET_MAX_BYTES } from "../features/relay/secret-request";
import type { RelayData } from "../features/relay/service";
import type { PluginModule } from "../plugins/api";
import { LockIcon } from "../shared/design-system/icons";
import { Button } from "../shared/design-system/ui/Button";
import { Input } from "../shared/design-system/ui/Input";
import styles from "./PluginRequestCard.module.css";

export const inject = ["conversation", "relay"];

export const apply: PluginModule["apply"] = (ctx) => {
  if (!isTauri()) return;
  ctx.conversation.registerMessage({
    id: "secret-request",
    title: "Private secret request",
    matches: (message) => !!message.secretRequest && !message.edited,
    component: ({ message }) => (
      <SecretRequestCard key={message.id} message={message} relay={ctx.relay} />
    ),
  });
};

export function SecretRequestCard({
  message,
  relay,
}: {
  message: ChannelMessage;
  relay: RelayData;
}) {
  const connection = useSyncExternalStore(relay.subscribe, relay.snapshot);
  const resolveName = useIdentityNames(connection.session.names);
  const request = message.secretRequest;
  const input = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const [authorized, setAuthorized] = useState(false);
  const [expired, setExpired] = useState(false);
  const sending = useRef(false);
  const [state, setState] = useState<"ready" | "sending" | "sent" | "error">(
    "ready",
  );
  useEffect(() => {
    if (!request || connection.viewer !== request.submitter) return;
    let active = true;
    void authTagOwner(message.authorId, request.attestation).then((owner) => {
      if (active) setAuthorized(owner === request.submitter);
    });
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, request.expires * 1000 - Date.now()),
    );
    return () => {
      active = false;
      clearTimeout(timer);
      if (input.current) input.current.value = "";
    };
  }, [connection.viewer, message.authorId, request]);

  if (!request) return null;
  const canEnter =
    authorized &&
    !expired &&
    connection.viewer === request.submitter &&
    request.expires * 1000 > Date.now() &&
    connection.status === "ready" &&
    !!connection.origin;
  const agent = resolveName(message.authorId, "Agent");
  return (
    <section aria-label="Private secret request" className={styles.card}>
      <form
        className={styles.details}
        onSubmit={async (event) => {
          event.preventDefault();
          const field = input.current;
          if (!canEnter || !field || !connection.origin || sending.current)
            return;
          let value = field.value;
          field.value = "";
          if (
            !value ||
            new TextEncoder().encode(value).byteLength > SECRET_MAX_BYTES
          ) {
            setState("error");
            return;
          }
          sending.current = true;
          setState("sending");
          try {
            const sealing = invoke<unknown>("relay_seal_secret", {
              community: connection.origin,
              channel: message.channelId,
              requestId: message.id,
              agent: message.authorId,
              value,
            });
            value = "";
            const sealed = await sealing;
            if (relay.snapshot().session !== connection.session)
              throw new Error("Community changed");
            await connection.session.publishSecretSubmission(
              sealed,
              message.channelId,
              request,
            );
            setState("sent");
          } catch {
            setState("error");
          } finally {
            sending.current = false;
          }
        }}
      >
        <strong>
          <LockIcon aria-hidden="true" size={16} /> {request.name}
        </strong>
        <span className="text-secondary">
          Requested by {agent} ({message.authorId.slice(0, 12)})
        </span>
        <span className="text-secondary">
          The requesting runtime holds this value in memory for one use within
          10 minutes.
        </span>
        {canEnter && state !== "sent" && (
          <>
            <label htmlFor={fieldId}>Private value for {request.name}</label>
            <Input
              ref={input}
              id={fieldId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              maxLength={SECRET_MAX_BYTES}
              disabled={state === "sending"}
            />
            <Button
              type="submit"
              variant="prominent"
              size="sm"
              disabled={state === "sending"}
            >
              {state === "sending" ? "Sending…" : "Send privately"}
            </Button>
          </>
        )}
        {state === "sent" ? (
          <span role="status">
            Sent to the relay. Wait for the agent to confirm use.
          </span>
        ) : expired || request.expires * 1000 <= Date.now() ? (
          <span role="status">This request has expired.</span>
        ) : state === "error" ? (
          <span role="alert">
            Delivery could not be confirmed. Re-enter the value to retry.
          </span>
        ) : !canEnter ? (
          <span className="text-secondary">
            Available to the requesting agent’s owner while connected.
          </span>
        ) : null}
      </form>
    </section>
  );
}
