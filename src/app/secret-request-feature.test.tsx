// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { schnorr } from "@noble/curves/secp256k1.js";
import { invoke } from "@tauri-apps/api/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { bytesToHex } from "nostr-tools/utils";
import { afterEach, expect, it, vi } from "vitest";
import { foldMessages } from "../features/relay/fold";
import type { RelayData } from "../features/relay/service";
import { keypair, signed } from "../features/relay/testing";
import { SecretRequestCard } from "./secret-request-feature";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function fixture() {
  const agent = keypair();
  const owner = keypair();
  const delivery = keypair();
  const channel = "12a45678-12a4-12a4-12a4-12a456789012";
  const created_at = Math.floor(Date.now() / 1000);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`nostr:agent-auth:${agent.pubkey}:`),
  );
  const attestation = bytesToHex(
    schnorr.sign(new Uint8Array(digest), owner.secret),
  );
  const event = signed(agent, {
    kind: 9,
    created_at,
    tags: [
      ["h", channel],
      ["auth", owner.pubkey, "", attestation],
    ],
    content: `Private request for TEST_CREDENTIAL. Open this message in Buzz Desktop to enter it.\n\n<!-- buzz:secret-request:v1 TEST_CREDENTIAL ${owner.pubkey} ${delivery.pubkey} ${created_at + 600} -->`,
  });
  const [message] = foldMessages(channel, "relay", [event]);
  if (!message) throw new Error("Missing request message");
  const publishSecretSubmission = vi.fn(async () => {});
  function relay(viewer: string) {
    const snapshot = {
      status: "ready",
      viewer,
      origin: "https://test.invalid",
      session: { publishSecretSubmission },
    };
    return {
      subscribe: () => () => {},
      snapshot: () => snapshot,
    } as unknown as RelayData;
  }
  return { owner, agent, event, message, relay, publishSecretSubmission };
}

it("takes a masked value outside the composer and sends only the sealed response to the live session", async () => {
  const { owner, agent, event, message, relay, publishSecretSubmission } =
    await fixture();
  const ciphertext = { sealed: "test ciphertext" };
  vi.mocked(invoke).mockResolvedValue(ciphertext);
  render(<SecretRequestCard message={message} relay={relay(owner.pubkey)} />);
  const field = await screen.findByLabelText(
    "Private value for TEST_CREDENTIAL",
  );
  expect(field).toHaveAttribute("type", "password");
  fireEvent.change(field, { target: { value: "dummy credential" } });
  fireEvent.click(screen.getByRole("button", { name: "Send privately" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Sent to the relay",
  );
  expect(invoke).toHaveBeenCalledWith("relay_seal_secret", {
    community: "https://test.invalid",
    agent: agent.pubkey,
    channel: message.channelId,
    requestId: event.id,
    value: "dummy credential",
  });
  expect(publishSecretSubmission).toHaveBeenCalledWith(
    ciphertext,
    message.channelId,
    message.secretRequest,
  );
  expect(screen.queryByDisplayValue("dummy credential")).toBeNull();
});

it("does not offer a private field to a different viewer", async () => {
  const { message, relay } = await fixture();
  render(
    <SecretRequestCard message={message} relay={relay(keypair().pubkey)} />,
  );
  expect(
    screen.queryByLabelText("Private value for TEST_CREDENTIAL"),
  ).toBeNull();
});
