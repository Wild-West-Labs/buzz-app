// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, assert, expect, it, vi } from "vitest";
import type { ComposerSession } from "./composer-session";
import type { DraftAttachment } from "./attachment-draft";
import type {
  UploadedAttachment,
  UploadProgress,
  UploadStageListener,
} from "../relay/attachments";
import { sendInBackground } from "./background-upload";
import { BackgroundUploadStatus } from "./BackgroundUploadStatus";

afterEach(cleanup);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
/** Already uploaded, so the send goes straight to publishing. */
const ready = (name: string): DraftAttachment => ({
  id: crypto.randomUUID(),
  file: new File([], name),
  status: "ready",
  uploaded: {
    name,
    url: `https://relay.test/media/${"a".repeat(64)}.txt`,
    type: "text/plain",
    size: 5,
    sha256: "a".repeat(64),
  },
});

it("leaves cancelled sends out of the count and disables Cancel once nothing is left to stop", async () => {
  const session = { attachments: {} } as unknown as ComposerSession;
  const focusTarget = createRef<HTMLTextAreaElement>();
  render(
    <>
      <textarea ref={focusTarget} aria-label="Message" />
      <BackgroundUploadStatus
        session={session}
        focusTarget={focusTarget}
        here="buzz://channel/elsewhere"
      />
    </>,
  );
  // A publish ignores Cancel: each send stays listed until its publish settles.
  const held = [deferred(), deferred()];
  for (const [index, name] of ["#Design", "#Ideas"].entries())
    act(() =>
      sendInBackground(
        session,
        name,
        name,
        { name, link: `buzz://channel/${name}` },
        [ready(`${index}.txt`)],
        () => held[index]?.promise,
        () => true,
      ),
    );
  expect(
    screen.getByText("Finishing upload to #Ideas and 1 more"),
  ).toHaveAttribute("role", "status");

  await userEvent.click(
    screen.getByRole("button", { name: "Cancel upload to #Ideas" }),
  );
  expect(screen.getByText("Finishing upload to #Design")).toBeVisible();
  const cancel = screen.getByRole("button", {
    name: "Cancel upload to #Design",
  });
  expect(cancel).toHaveAttribute("aria-disabled", "false");

  await userEvent.click(cancel);
  // Both are cancelled and still publishing. Cancel stops nothing, but keeps
  // focus: browsers move focus off a `disabled` button.
  expect(screen.getByText("Finishing upload to #Ideas")).toBeVisible();
  expect(cancel).toHaveAccessibleName("Cancel upload to #Ideas");
  expect(cancel).toHaveAttribute("aria-disabled", "true");
  expect(cancel).not.toHaveAttribute("disabled");
  expect(cancel).toHaveFocus();

  await act(async () => {
    for (const publish of held) publish.resolve();
  });
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(focusTarget.current).toHaveFocus();
});

it("shows Preparing video during native video preparation and transitions to Uploading even before byte progress arrives", async () => {
  let activeUpload:
    | {
        signal: AbortSignal;
        progress: UploadProgress | undefined;
        onStage: UploadStageListener | undefined;
        resolve: (value: UploadedAttachment) => void;
        reject: (error: unknown) => void;
      }
    | undefined;
  const session = {
    attachments: {
      upload: vi.fn(
        (
          _file: File,
          _channel: string,
          signal: AbortSignal,
          progress?: UploadProgress,
          onStage?: UploadStageListener,
        ) =>
          new Promise<UploadedAttachment>((resolve, reject) => {
            activeUpload = { signal, progress, onStage, resolve, reject };
          }),
      ),
    },
  } as unknown as ComposerSession;
  const focusTarget = createRef<HTMLTextAreaElement>();
  render(
    <>
      <textarea ref={focusTarget} aria-label="Message" />
      <BackgroundUploadStatus session={session} focusTarget={focusTarget} />
    </>,
  );
  const video = new File(
    [new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50])],
    "recording.mp4",
    { type: "video/mp4" },
  );
  const publishGate = deferred();
  act(() =>
    sendInBackground(
      session,
      "general",
      "general",
      { name: "#General", link: "buzz://channel/general" },
      [{ id: crypto.randomUUID(), file: video, status: "queued" }],
      () => publishGate.promise,
      () => true,
    ),
  );
  await waitFor(() => expect(activeUpload).toBeDefined());
  expect(screen.getByText("Preparing video for #General")).toHaveAttribute(
    "role",
    "status",
  );
  const bar = screen.getByRole("progressbar", {
    name: "Preparing video for #General",
  });
  expect(bar).not.toHaveAttribute("aria-valuenow");

  // Network upload starts while progress is initially indeterminate.
  act(() => activeUpload?.onStage?.("uploading"));
  expect(screen.getByText("Uploading to #General")).toBeVisible();
  expect(
    screen.getByRole("progressbar", { name: "Uploading to #General" }),
  ).not.toHaveAttribute("aria-valuenow");

  // Byte progress turns the bar determinate.
  act(() => activeUpload?.progress?.(6, 12));
  expect(
    screen.getByRole("progressbar", { name: "Uploading to #General" }),
  ).toHaveAttribute("aria-valuenow", "50");

  await act(async () => {
    activeUpload?.resolve({
      name: "recording.mp4",
      url: `https://relay.test/media/${"b".repeat(64)}.mp4`,
      type: "video/mp4",
      size: 12,
      sha256: "b".repeat(64),
    });
  });
  expect(screen.getByText("Finishing upload to #General")).toBeVisible();
  await act(async () => {
    publishGate.resolve();
  });
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

it("cancels a background send while preparing video and restores its draft", async () => {
  let uploadSignal: AbortSignal | undefined;
  const session = {
    attachments: {
      upload: vi.fn(
        (_file: File, _channel: string, signal: AbortSignal) =>
          new Promise<UploadedAttachment>(() => {
            uploadSignal = signal;
          }),
      ),
    },
  } as unknown as ComposerSession;
  const recovered: DraftAttachment[][] = [];
  const focusTarget = createRef<HTMLTextAreaElement>();
  render(
    <>
      <textarea ref={focusTarget} aria-label="Message" />
      <BackgroundUploadStatus session={session} focusTarget={focusTarget} />
    </>,
  );
  const video = new File(
    [new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50])],
    "recording.mp4",
    { type: "video/mp4" },
  );
  act(() =>
    sendInBackground(
      session,
      "general",
      "general",
      { name: "#General", link: "buzz://channel/general" },
      [{ id: crypto.randomUUID(), file: video, status: "queued" }],
      () => {},
      (files) => {
        recovered.push([...files]);
        return true;
      },
    ),
  );
  await waitFor(() =>
    expect(screen.getByText("Preparing video for #General")).toBeVisible(),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Cancel upload to #General" }),
  );
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  assert.exists(uploadSignal);
  expect(uploadSignal.aborted).toBe(true);
  expect(recovered).toHaveLength(1);
  expect(recovered[0]?.[0]).toMatchObject({
    status: "error",
    preparingVideo: undefined,
  });
});
