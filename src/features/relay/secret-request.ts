import type { EventData } from "./events";

export const SECRET_SUBMISSION_KIND = 24970;
export const SECRET_MAX_BYTES = 4096;
const RETENTION_SECONDS = 600;
// A NIP-44 v2 frame begins with byte 0x02 and is padded and base64-encoded.
const CIPHERTEXT = /^A[g-v][A-Za-z0-9+/]+={0,2}$/;
export function isSecretCiphertext(content: string): boolean {
  return (
    content.length >= 132 &&
    content.length <= 7200 &&
    content.length % 4 === 0 &&
    CIPHERTEXT.test(content)
  );
}
const FOOTER =
  /\n\n<!-- buzz:secret-request:v1 ([A-Z][A-Z0-9_]{0,63}) ([0-9a-f]{64}) ([0-9a-f]{64}) ([0-9]{10}) -->$/;

export function readSecretRequest(event: EventData) {
  if (event.kind !== 9 || event.content.length > 512) return;
  const match = FOOTER.exec(event.content);
  if (!match) return;
  const [, name, submitter, delivery, deadline] = match;
  if (
    !name ||
    !submitter ||
    !delivery ||
    submitter === event.pubkey ||
    delivery === event.pubkey ||
    delivery === submitter ||
    event.content !==
      `Private request for ${name}. Open this message in Buzz Desktop to enter it.${match[0]}`
  )
    return;
  const expires = Number(deadline);
  if (
    expires <= event.created_at ||
    expires - event.created_at > RETENTION_SECONDS
  )
    return;
  const [attestation, ...extra] = event.tags.filter(([tag]) => tag === "auth");
  if (
    !attestation ||
    extra.length ||
    attestation[1] !== submitter ||
    attestation[2] !== ""
  )
    return;
  return { name, submitter, delivery, expires, attestation };
}

export type SecretRequest = NonNullable<ReturnType<typeof readSecretRequest>>;
