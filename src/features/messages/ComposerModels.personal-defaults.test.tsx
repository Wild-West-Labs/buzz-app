// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearViewScope } from "../../shared/view-state";
import { AgentsContext } from "../agents/react";
import { setRuntimeRecommendation } from "../agents/recommended";
import type { Agents, Models } from "../agents/service";
import type { MentionPicks } from "../relay/messages";
import type { ProfileQueries } from "../relay/profile-directory";
import { ComposerModels, type DraftPicks } from "./ComposerModels";
import {
  readPersonalModelDefaults,
  setPersonalModelDefault,
  usePersonalModelDefaults,
} from "./personal-model-defaults";

const AGENT_PUBKEY = "a".repeat(64);
const SCOPE_A = "https://community.example:viewer-a";
const SCOPE_B = "https://community.example:viewer-b";

const catalog: Models = {
  current: "provider:default-model",
  models: [
    {
      id: "provider:default-model",
      label: "Default Model",
      effort: "medium",
      efforts: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    },
    {
      id: "provider:preferred-model",
      label: "Preferred Model",
      effort: "high",
      efforts: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra" },
      ],
    },
    {
      id: "provider:third-model",
      label: "Third Model",
      effort: "low",
      efforts: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
    },
  ],
};

const profiles: ProfileQueries = {
  snapshot: () => new Map(),
  subscribe: () => () => {},
  ensure: async () => {},
};

beforeEach(() => {
  localStorage.clear();
  setRuntimeRecommendation(undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  setRuntimeRecommendation(undefined);
  localStorage.clear();
  cleanup();
});

function mountPicker(
  options: {
    scope?: string;
    communityAgent?: boolean;
    agentType?: string;
    config?: object;
    solo?: boolean;
    explicitOnly?: boolean;
    initialValue?: DraftPicks;
    modelsLoader?: () => Promise<Models>;
  } = {},
) {
  const scope = options.scope ?? SCOPE_A;
  const agentType = options.agentType ?? "test/provider";
  const agent = {
    pubkey: AGENT_PUBKEY,
    key: AGENT_PUBKEY,
    name: "Helper",
    type: agentType,
    config: options.config ?? {},
  };
  const snapshot = {
    status: "ready",
    agents: options.communityAgent ? [] : [agent],
    ...(options.communityAgent ? { communityAgents: [agent] } : {}),
  };
  const models = vi.fn(options.modelsLoader ?? (async () => catalog));
  const types = [
    {
      key: agentType,
      id: agentType.split("/")[1] ?? "provider",
      models,
    },
  ];
  const agents = {
    find: (key: string) => snapshot.agents.find((item) => item.pubkey === key),
    subscribe: () => () => {},
    snapshot: () => snapshot,
    types: () => types,
  } as unknown as Agents;
  const resolved = vi.fn<(next: MentionPicks | null | undefined) => void>();

  function Harness() {
    const [value, setValue] = useState<DraftPicks>(options.initialValue ?? {});
    const personalDefaults = usePersonalModelDefaults(scope);
    return (
      <AgentsContext.Provider value={agents}>
        <ComposerModels
          pubkeys={[AGENT_PUBKEY]}
          profiles={profiles}
          media={() => undefined}
          value={value}
          disabled={false}
          resettable={!!options.solo}
          explicitOnly={!!options.explicitOnly}
          personalDefaults={personalDefaults}
          onPersonalDefaultChange={(pubkey, next) => {
            setPersonalModelDefault(scope, pubkey, next);
          }}
          startsThread={false}
          place={{ channelId: "chan-1" }}
          onChange={(next) => setValue(next)}
          focusAfterPickerRemoval={() => {}}
          onResolved={(next) => resolved(next)}
        />
      </AgentsContext.Provider>
    );
  }

  const view = render(<Harness />);
  return { view, resolved, models };
}

it("saves, applies, overrides for one run, and resets a personal default for a community agent", async () => {
  const { resolved } = mountPicker({ communityAgent: true });
  const trigger = await screen.findByRole("button", {
    name: "Model and effort for the next run",
  });
  expect(trigger).not.toHaveAttribute("data-selected");

  fireEvent.click(trigger);
  const modelButton = await screen.findByRole("button", {
    name: "Model for Helper's next run",
  });
  expect(modelButton).toHaveTextContent("Default Model");
  expect(screen.getByText("Agent default")).toBeVisible();

  // Pick Preferred Model and adjust effort to Extra, then save as personal default.
  fireEvent.click(modelButton);
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Preferred Model" }),
  );
  const slider = screen.getByLabelText("Effort for Helper's next run");
  act(() => slider.focus());
  fireEvent.keyDown(slider, { key: "End" });
  expect(screen.getByText("Next run only")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Set as default" }));
  expect(screen.getByText("Your default")).toBeVisible();
  expect(readPersonalModelDefaults(SCOPE_A)).toEqual({
    [AGENT_PUBKEY]: {
      model: "provider:preferred-model",
      effort: "xhigh",
      type: "test/provider",
    },
  });
  await waitFor(() =>
    expect(resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:preferred-model", effort: "xhigh" },
    }),
  );

  // Remounting (simulating a new message/thread/channel) keeps the personal default.
  cleanup();
  const nextRun = mountPicker({ communityAgent: true });
  const nextTrigger = await screen.findByRole("button", {
    name: "Model and effort for the next run",
  });
  await waitFor(() =>
    expect(nextRun.resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:preferred-model", effort: "xhigh" },
    }),
  );
  expect(nextTrigger).toHaveAttribute("data-selected", "");

  // Override for one run back to the agent's shared default without changing personal default.
  fireEvent.click(nextTrigger);
  fireEvent.click(
    await screen.findByRole("button", { name: "Model for Helper's next run" }),
  );
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Default Model" }),
  );
  expect(screen.getByText("Next run only")).toBeVisible();
  await waitFor(() =>
    expect(nextRun.resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:default-model" },
    }),
  );
  expect(readPersonalModelDefaults(SCOPE_A)[AGENT_PUBKEY]?.model).toBe(
    "provider:preferred-model",
  );

  // Override ONLY effort on top of the personal default: keeps personal default model on wire.
  fireEvent.click(
    screen.getByRole("button", { name: "Model for Helper's next run" }),
  );
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Preferred Model" }),
  );
  const nextSlider = screen.getByLabelText("Effort for Helper's next run");
  act(() => nextSlider.focus());
  fireEvent.keyDown(nextSlider, { key: "Home" });
  await waitFor(() =>
    expect(nextRun.resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:preferred-model", effort: "low" },
    }),
  );

  // Resetting clears the personal default and reverts cleanly to the agent default.
  fireEvent.click(screen.getByRole("button", { name: "Reset default" }));
  expect(readPersonalModelDefaults(SCOPE_A)).toEqual({});
});

it("emits the saved personal default while the model catalog is still loading", async () => {
  setPersonalModelDefault(SCOPE_A, AGENT_PUBKEY, {
    model: "provider:preferred-model",
    effort: "high",
    type: "test/provider",
  });
  let release!: (value: Models) => void;
  const gate = new Promise<Models>((resolve) => {
    release = resolve;
  });
  const { resolved } = mountPicker({
    communityAgent: true,
    modelsLoader: () => gate,
  });

  await waitFor(() =>
    expect(resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:preferred-model", effort: "high" },
    }),
  );

  await act(async () => {
    release(catalog);
    await gate;
  });
  await waitFor(() =>
    expect(resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:preferred-model", effort: "high" },
    }),
  );
});

it("isolates personal defaults by viewer/community scope and clears them on scope purge", async () => {
  setPersonalModelDefault(SCOPE_A, AGENT_PUBKEY, {
    model: "provider:preferred-model",
    effort: "high",
    type: "test/provider",
  });

  const otherViewer = mountPicker({ scope: SCOPE_B, communityAgent: true });
  await screen.findByRole("button", {
    name: "Model and effort for the next run",
  });
  await waitFor(() =>
    expect(otherViewer.resolved).toHaveBeenLastCalledWith({}),
  );

  clearViewScope(SCOPE_A);
  expect(readPersonalModelDefaults(SCOPE_A)).toEqual({});
});

it("preserves explicit Solo chat overrides over personal defaults and falls back on reset", async () => {
  setPersonalModelDefault(SCOPE_A, AGENT_PUBKEY, {
    model: "provider:preferred-model",
    effort: "high",
    type: "test/provider",
  });

  const { resolved } = mountPicker({
    solo: true,
    initialValue: {
      [AGENT_PUBKEY]: {
        model: "provider:third-model",
        effort: "low",
        type: "test/provider",
      },
    },
  });
  const trigger = await screen.findByRole("button", {
    name: "Model and effort for this chat",
  });
  await waitFor(() =>
    expect(resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:third-model", effort: "low" },
    }),
  );

  // Resetting the Solo chat override returns this chat to the personal default.
  fireEvent.click(trigger);
  fireEvent.click(
    await screen.findByRole("button", { name: "Reset model and effort" }),
  );
  await waitFor(() =>
    expect(resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:preferred-model", effort: "high" },
    }),
  );
});

it("applies personal defaults in new Solo drafts (explicitOnly) without mutating chat overrides", async () => {
  setPersonalModelDefault(SCOPE_A, AGENT_PUBKEY, {
    model: "provider:preferred-model",
    effort: "high",
    type: "test/provider",
  });
  const { resolved } = mountPicker({ solo: true, explicitOnly: true });
  await screen.findByRole("button", {
    name: "Model and effort for this chat",
  });
  await waitFor(() =>
    expect(resolved).toHaveBeenLastCalledWith({
      [AGENT_PUBKEY]: { model: "provider:preferred-model", effort: "high" },
    }),
  );
});

it("ignores saved personal defaults when the agent is on Automatic (Recommended) or retyped", async () => {
  setRuntimeRecommendation({
    candidates: [
      {
        harness: "codex",
        model: "provider:default-model",
        effort: "high",
        label: "Default Model",
      },
    ],
  });
  setPersonalModelDefault(SCOPE_A, AGENT_PUBKEY, {
    model: "provider:preferred-model",
    effort: "high",
    type: "test/codex",
  });

  const automatic = mountPicker({
    agentType: "test/codex",
    config: { preset: "recommended" },
  });
  await act(async () => {});
  expect(automatic.resolved).toHaveBeenLastCalledWith({});
  cleanup();

  // Retyped agent ignores a personal default saved under an older type.
  setPersonalModelDefault(SCOPE_A, AGENT_PUBKEY, {
    model: "provider:preferred-model",
    effort: "high",
    type: "test/old-harness",
  });
  const retyped = mountPicker({ agentType: "test/new-harness" });
  await screen.findByRole("button", {
    name: "Model and effort for the next run",
  });
  await waitFor(() => expect(retyped.resolved).toHaveBeenLastCalledWith({}));
});

it("falls back safely and offers Reset default when a saved personal default is removed from the catalog", async () => {
  setPersonalModelDefault(SCOPE_A, AGENT_PUBKEY, {
    model: "provider:retired-model",
    effort: "high",
    type: "test/provider",
  });
  const { resolved } = mountPicker({ communityAgent: true });
  const trigger = await screen.findByRole("button", {
    name: "Model and effort for the next run",
  });
  await waitFor(() => expect(resolved).toHaveBeenLastCalledWith({}));
  expect(trigger).toHaveAccessibleDescription(
    /Your default model is unavailable\. Using Default Model with its default effort \(Medium\)\. Reset default to clear it\./,
  );
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("button", { name: "Reset default" }));
  expect(readPersonalModelDefaults(SCOPE_A)).toEqual({});
});
