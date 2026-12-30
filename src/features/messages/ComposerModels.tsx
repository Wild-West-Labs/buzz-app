import { useProfiles } from "../relay/react";
import { Popover } from "@base-ui/react/popover";
import { EffortSlider } from "./composer-models/EffortSlider";
import { avatarMedia } from "../../shared/avatar-source";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import type { ProfileQueries } from "../relay/profile-directory";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  AgentsContext,
  useSessionState,
  useMentionModels,
  useAgentsSnapshot,
} from "../agents/react";
import type { MentionModelChoice } from "../agents/react";
import { onAutomatic } from "../agents/recommended";
import type { SessionPlace, SessionControlAction } from "../agents/service";
import type { MentionPicks, RunPick } from "../relay/messages";
import {
  CaretDownIcon,
  FoldIcon,
  CheckIcon,
  ArrowCounterClockwiseIcon,
  StopIcon,
  CircleNotchIcon,
  CircleDottedIcon,
  GaugeIcon,
  ArrowsSplitIcon,
} from "../../shared/design-system/icons/index";
import { routeOf, useLatestRoutedTurn } from "../agents/model-routes";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Button } from "../../shared/design-system/ui/Button";
import {
  MenuIcon,
  MenuItem,
  MenuRoot,
  MenuTrailing,
  MenuTrigger,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
} from "../../shared/design-system/ui/Menu";
import { useComposerMenu } from "../conversation/composer-menu";
import { useFinalFocusUnlessMoved } from "../../shared/design-system/ui/finalFocus";
import { Tooltip } from "../../shared/design-system/ui/Tooltip";
import { ShimmerText } from "../../shared/design-system/ui/ShimmerText";
import styles from "./ComposerModels.module.css";

const NO_PUBKEYS: readonly string[] = [];

/** The draft's picks, each with the agent type it was made under. */
export type DraftPicks = Readonly<
  Record<string, RunPick & Readonly<{ type?: string }>>
>;

const findVisibleAgent = (
  snapshot: ReturnType<typeof useAgentsSnapshot>,
  pubkey: string,
) =>
  snapshot?.agents.find((item) => item.pubkey === pubkey) ??
  snapshot?.communityAgents?.find((item) => item.pubkey === pubkey);

/** Model and effort for the next run of each mentioned agent of the viewer's
 * that offers a choice. Session controls act immediately on this conversation. */
export function useComposerModels({
  pubkeys,
  profiles,
  media,
  value: given,
  resettable = false,
  explicitOnly = false,
  personalDefaults: givenPersonalDefaults,
  onPersonalDefaultChange,
  onChange,
  onResolved,
  startsThread,
  place,
  enabled = true,
}: {
  pubkeys: readonly string[];
  profiles: ProfileQueries;
  media: Parameters<typeof avatarMedia>[1];
  value: DraftPicks;
  /** Solo chat picks are defaults for the chat until explicitly reset. */
  resettable?: boolean;
  /** A new Solo chat keeps provider defaults unchanged unless picked. */
  explicitOnly?: boolean;
  /** Per-agent personal defaults saved by this viewer on this device. */
  personalDefaults?: DraftPicks;
  onPersonalDefaultChange?(
    pubkey: string,
    next: DraftPicks[string] | undefined,
  ): void;
  onChange(value: DraftPicks, resetPubkeys?: readonly string[]): void;
  /** null waits for choices; undefined invalidates the picker's snapshot. */
  onResolved(value: MentionPicks | null | undefined, error?: string): void;
  /** The message starts a thread of its own, as a channel's top-level one
   * does, so a thread-scoped agent has no session to act on. */
  startsThread: boolean;
  place: SessionPlace;
  /** False where the composer shows no model control: nothing is read and
   * nothing is resolved, as if it weren't there. */
  enabled?: boolean;
}) {
  const agents = useContext(AgentsContext);
  // Read again as agents change, such as one switching to or from Automatic.
  const agentSnapshot = useAgentsSnapshot(enabled ? agents : undefined);
  // An agent on Automatic (Recommended) runs on the recommendation, so it
  // offers only its session controls, and a pick saved for it before it
  // switched is left out of what is sent.
  const allKeys = [
    ...new Set([
      ...Object.keys(given),
      ...Object.keys(givenPersonalDefaults ?? {}),
    ]),
  ];
  const automatic = allKeys
    .filter((pubkey) => {
      const agent = findVisibleAgent(agentSnapshot, pubkey);
      const type =
        agent && agents?.types().find((item) => item.key === agent.type);
      return !!type && onAutomatic(agent.config, type.id);
    })
    .join(":");
  const value = useMemo(
    () =>
      automatic
        ? Object.fromEntries(
            Object.entries(given).filter(
              ([pubkey]) => !automatic.split(":").includes(pubkey),
            ),
          )
        : given,
    [given, automatic],
  );
  const personalDefaults = useMemo(
    () =>
      givenPersonalDefaults && automatic
        ? Object.fromEntries(
            Object.entries(givenPersonalDefaults).filter(
              ([pubkey]) => !automatic.split(":").includes(pubkey),
            ),
          )
        : givenPersonalDefaults,
    [givenPersonalDefaults, automatic],
  );
  const matchingPersonalDefaults = useMemo<DraftPicks>(() => {
    if (!personalDefaults) return {};
    return Object.fromEntries(
      Object.entries(personalDefaults).filter(([pubkey, saved]) => {
        const now = findVisibleAgent(agentSnapshot, pubkey)?.type;
        return !saved.type || !now || now === saved.type;
      }),
    );
  }, [personalDefaults, agentSnapshot]);
  const [retry, setRetry] = useState(0);
  const mentioned = useMentionModels(enabled ? pubkeys : NO_PUBKEYS, retry);
  const choices = useMemo<readonly MentionModelChoice[]>(
    () =>
      mentioned.flatMap((choice) => {
        const { session, ...catalog } = choice;
        const visible: MentionModelChoice =
          startsThread && session === "thread" ? catalog : choice;
        const unavailablePick = unavailableSavedPick(
          visible,
          value[visible.pubkey] ?? {},
          resettable,
          explicitOnly,
        );
        const personal = matchingPersonalDefaults[visible.pubkey];
        const hasPersonal = Boolean(personal?.model || personal?.effort);
        return visible.loading ||
          visible.failed ||
          visible.models.length > 1 ||
          visible.models.some((model) => model.efforts.length) ||
          visible.session ||
          unavailablePick ||
          hasPersonal
          ? [visible]
          : [];
      }),
    [
      mentioned,
      startsThread,
      resettable,
      explicitOnly,
      value,
      matchingPersonalDefaults,
    ],
  );
  // Off, the control reads no profiles. A mentioned agent need not be a member
  // yet, so its profile may not be loaded.
  const portraits = useProfiles(profiles, enabled ? pubkeys : NO_PUBKEYS);
  const unavailableType =
    resettable &&
    pubkeys.some((pubkey) => {
      const agent = agentSnapshot?.agents.find(
        (item) => item.pubkey === pubkey,
      );
      return (
        (value[pubkey]?.model || value[pubkey]?.effort) &&
        agent &&
        !agents?.types().some((type) => type.key === agent.type)
      );
    });
  const unresolvedInventory =
    unavailableType ||
    (resettable &&
      (agentSnapshot?.status === "loading" ||
        agentSnapshot?.status === "error") &&
      pubkeys.some(
        (pubkey) =>
          (value[pubkey]?.model || value[pubkey]?.effort) &&
          !agentSnapshot.agents.some((agent) => agent.pubkey === pubkey),
      ));
  const inventoryFailed =
    unavailableType ||
    (unresolvedInventory && agentSnapshot?.status === "error");
  // A pick keeps the type it was made under: a retype drops it, even while
  // the new type's choices load or once they fail to, as none showed it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mentioned` follows the agents' snapshot, so a retype reruns this.
  useLayoutEffect(() => {
    if (!enabled) return;
    const kept = Object.fromEntries(
      Object.entries(value).filter(([pubkey, { type }]) => {
        const now = agents?.find(pubkey)?.type;
        return !type || !now || now === type;
      }),
    );
    if (Object.keys(kept).length !== Object.keys(value).length) onChange(kept);
  }, [agents, mentioned, value, onChange, enabled]);
  // Publish the displayed defaults separately from the user's draft picks.
  // A settings refresh or model-only pick must still follow the new default.
  useLayoutEffect(() => {
    if (!enabled) return;
    const waitingForSavedChoices =
      resettable &&
      (unresolvedInventory ||
        mentioned.some(
          (choice) =>
            (choice.loading || choice.failed) &&
            (value[choice.pubkey]?.model || value[choice.pubkey]?.effort),
        ));
    if (waitingForSavedChoices) {
      onResolved(
        null,
        inventoryFailed || mentioned.some((choice) => choice.failed)
          ? "Saved model and effort choices could not be loaded. Open model and effort controls to retry or reset them."
          : undefined,
      );
      return () => onResolved(undefined);
    }
    const resolved: Record<string, RunPick> = resettable
      ? {}
      : Object.fromEntries(
          Object.entries(value).map(([pubkey, { model, effort }]) => [
            pubkey,
            { ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
          ]),
        );
    for (const choice of resettable ? mentioned : choices) {
      const saved = value[choice.pubkey] ?? {};
      const personal = matchingPersonalDefaults[choice.pubkey];
      if (choice.loading) {
        if (
          !choice.automatic &&
          !saved.model &&
          !saved.effort &&
          (personal?.model || personal?.effort)
        ) {
          resolved[choice.pubkey] = {
            ...(personal.model ? { model: personal.model } : {}),
            ...(personal.effort ? { effort: personal.effort } : {}),
          };
        }
        continue;
      }
      if (choice.failed || choice.automatic) continue;
      const effective = resolveAgentSelection(
        choice,
        saved,
        personal,
        resettable,
      );
      if (!effective.runs.id) continue;
      if (choice.sendDefaults && !explicitOnly) {
        resolved[choice.pubkey] = {
          model: effective.runs.id,
          ...(effective.effectiveEffort
            ? { effort: effective.effectiveEffort }
            : {}),
        };
      } else if (effective.hasOverride) {
        const model =
          effective.selectedModel?.id ?? effective.personalModel?.id;
        resolved[choice.pubkey] = {
          ...(model ? { model } : {}),
          ...(effective.selectedEffort
            ? { effort: effective.selectedEffort }
            : {}),
        };
      } else if (effective.hasValidPersonal) {
        resolved[choice.pubkey] = {
          ...(effective.personalModel
            ? { model: effective.personalModel.id }
            : {}),
          ...(effective.personalEffort
            ? { effort: effective.personalEffort }
            : {}),
        };
      }
    }
    onResolved(resolved);
    return () => onResolved(undefined);
  }, [
    choices,
    mentioned,
    value,
    matchingPersonalDefaults,
    onResolved,
    resettable,
    explicitOnly,
    unresolvedInventory,
    inventoryFailed,
    enabled,
  ]);
  const canReset =
    resettable &&
    pubkeys.some((pubkey) => value[pubkey]?.model || value[pubkey]?.effort);
  const shown =
    enabled && (choices.length > 0 || !!inventoryFailed || canReset);
  const picked = choices.flatMap((choice) => {
    if (choice.loading || choice.automatic) return [];
    const saved = value[choice.pubkey] ?? {};
    const personal = matchingPersonalDefaults[choice.pubkey];
    const effective = resolveAgentSelection(
      choice,
      saved,
      personal,
      resettable,
    );
    const unavailable =
      unavailableSavedPick(choice, saved, resettable, explicitOnly) ??
      (!effective.hasOverride
        ? unavailablePersonalDefault(choice, personal, explicitOnly)
        : undefined);
    const activeModelLabel =
      (effective.selectedModel ||
        (!effective.hasOverride && effective.personalModel)) &&
      effective.runs.label;
    const activeEffortId =
      effective.selectedEffort ??
      (!effective.hasOverride ? effective.personalEffort : undefined);
    const activeEffortLabel = activeEffortId
      ? effective.runs.efforts.find((item) => item.id === activeEffortId)?.label
      : undefined;
    const text =
      unavailable ??
      [activeModelLabel, activeEffortLabel].filter(Boolean).join(" · ");
    return text ? [choices.length > 1 ? `${choice.name}: ${text}` : text] : [];
  });
  const unavailableDescription = choices.flatMap((choice) => {
    if (choice.automatic) return [];
    const saved = value[choice.pubkey] ?? {};
    const personal = matchingPersonalDefaults[choice.pubkey];
    const effective = resolveAgentSelection(
      choice,
      saved,
      personal,
      resettable,
    );
    const unavailable =
      unavailableSavedPick(choice, saved, resettable, explicitOnly) ??
      (!effective.hasOverride
        ? unavailablePersonalDefault(choice, personal, explicitOnly)
        : undefined);
    return unavailable
      ? [choices.length > 1 ? `${choice.name}: ${unavailable}` : unavailable]
      : [];
  });
  const pick = (pubkey: string, next: RunPick) => {
    const { [pubkey]: _, ...rest } = value;
    const type = agents?.find(pubkey)?.type;
    onChange(
      next.model || next.effort
        ? { ...rest, [pubkey]: { ...next, ...(type ? { type } : {}) } }
        : rest,
    );
  };
  const label =
    choices.length > 0 && choices.every((choice) => choice.automatic)
      ? `Session controls${resettable ? " for this chat" : ""}`
      : choices.some((choice) => choice.session)
        ? `Model, effort, and session controls${resettable ? " for this chat" : ""}`
        : resettable
          ? "Model and effort for this chat"
          : "Model and effort for the next run";
  const target = resettable ? "this chat" : "next run";
  const menuLabel =
    choices.length > 0 && choices.every((choice) => choice.automatic)
      ? "Session controls"
      : "Model";
  // The row ends with what runs: the picks, or else one agent's own model.
  const only = choices.length === 1 ? choices[0] : undefined;
  const current = picked.length
    ? picked.join(", ")
    : only && !only.loading && !only.failed
      ? runModel(only, undefined).label
      : undefined;
  const unavailableDescriptionText = unavailableDescription.join(" ");
  return {
    shown,
    choices,
    value,
    matchingPersonalDefaults,
    onPersonalDefaultChange,
    agentTypeOf: (pubkey: string) =>
      findVisibleAgent(agentSnapshot, pubkey)?.type,
    pubkeys,
    resettable,
    explicitOnly,
    onChange,
    inventoryFailed: !!inventoryFailed,
    canReset,
    portraits,
    media,
    place,
    picked,
    label,
    target,
    menuLabel,
    current,
    unavailableDescriptionText,
    pick,
    retry: () => setRetry((attempt) => attempt + 1),
  };
}

/** What `useComposerModels` resolved, for `ComposerModelsControl` to draw. */
export type ComposerModelsState = ReturnType<typeof useComposerModels>;

/** The model and effort control: a toolbar button, or in a folded composer's
 * menu a row that opens the same controls from the menu's button, holding the
 * fold while they're open. It draws what the composer's `useComposerModels`
 * resolved, so the answer lasts while the control moves or hides. */
export function ComposerModelsControl({
  models,
  disabled,
  focusAfterPickerRemoval,
  onRetryInventory,
}: {
  models: ComposerModelsState;
  disabled: boolean;
  focusAfterPickerRemoval(): void;
  onRetryInventory?(): void;
}) {
  const {
    choices,
    value,
    matchingPersonalDefaults,
    onPersonalDefaultChange,
    agentTypeOf,
    pubkeys,
    resettable,
    explicitOnly,
    onChange,
    inventoryFailed,
    canReset,
    portraits,
    media,
    place,
    picked,
    label,
    target,
    menuLabel,
    current,
    unavailableDescriptionText,
    pick,
    retry,
  } = models;
  const [open, setOpen] = useState(false);
  // Turned off while open, it closes for good, releasing the fold.
  if (open && disabled) setOpen(false);
  const menu = useComposerMenu();
  useEffect(() => {
    if (menu && open) return menu.hold();
  }, [menu, open]);
  const unavailableDescriptionId = useId();
  const thumb = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreComposerFocusAfterReset = useRef(false);
  useLayoutEffect(() => {
    if (!restoreComposerFocusAfterReset.current || open) return;
    restoreComposerFocusAfterReset.current = false;
    // From the menu, the row stays while the control is shown. The popup's
    // unmount in this commit queued its own focus return; go after it.
    if (!(menu ? models.shown : trigger.current?.isConnected))
      queueMicrotask(focusAfterPickerRemoval);
  }, [open, focusAfterPickerRemoval, menu, models.shown]);
  // From the menu, focus goes back to the menu's button unless it moved on,
  // to the draft for one.
  const focus = useFinalFocusUnlessMoved(
    menu ? () => menu.anchor() ?? true : undefined,
    undefined,
  );
  if (!models.shown) return null;
  return (
    <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
      {unavailableDescriptionText && (
        <span id={unavailableDescriptionId} className="sr-only">
          {unavailableDescriptionText}
        </span>
      )}
      {menu ? (
        <MenuItem
          label={menuLabel}
          disabled={disabled}
          aria-describedby={
            unavailableDescriptionText ? unavailableDescriptionId : undefined
          }
          // The menu hands focus back to its button first, then this opens.
          onClick={() => requestAnimationFrame(() => setOpen(true))}
        >
          <MenuIcon>
            <GaugeIcon size={16} />
          </MenuIcon>
          {menuLabel}
          {current && (
            <MenuTrailing value>
              {/* Several agents' picks read as a count; the picker lists them. */}
              {picked.length > 1 ? `${picked.length} agents` : current}
            </MenuTrailing>
          )}
        </MenuItem>
      ) : (
        <Popover.Trigger
          disabled={disabled}
          render={
            <IconButton
              ref={trigger}
              size="toolbar"
              type="button"
              disabled={disabled}
              data-selected={picked.length ? "" : undefined}
              aria-label={label}
              aria-describedby={
                unavailableDescriptionText
                  ? unavailableDescriptionId
                  : undefined
              }
              title={
                picked.length
                  ? `${label}. ${target}: ${picked.join(", ")}`
                  : label
              }
              icon={<GaugeIcon size={18} aria-hidden="true" />}
            />
          }
        />
      )}
      <Popover.Portal>
        {/* The controls are the whole popup: it has no surface of its own. */}
        <Popover.Positioner
          className="buzz-popover-positioner"
          side="top"
          align="end"
          sideOffset={8}
          anchor={() => {
            const origin = menu?.anchor() ?? trigger.current;
            return origin?.closest("form") ?? origin;
          }}
          collisionPadding={8}
        >
          <Popover.Popup
            ref={focus.ref}
            className={styles.popup}
            aria-label={label}
            initialFocus={thumb}
            finalFocus={focus.finalFocus}
          >
            <div
              className="sr-only"
              role="status"
              aria-label="Saved model and effort availability"
              aria-atomic="true"
            >
              <span className={styles.statusCopy}>
                {unavailableDescriptionText}
              </span>
            </div>
            {inventoryFailed && (
              <div className={`${styles.agent} floating-surface`}>
                <PanelHeader
                  variant="card"
                  title={<PanelHeaderLabel title="Model and effort" />}
                />
                <div className={styles.controls}>
                  <div className={styles.status}>
                    <span className={styles.statusCopy} role="alert">
                      Agents could not be loaded.
                    </span>
                    {onRetryInventory && (
                      <Button
                        size="sm"
                        onClick={() => {
                          onRetryInventory();
                          setOpen(false);
                        }}
                      >
                        Retry agents
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}
            {canReset && (
              <Button
                variant="subtle"
                size="sm"
                onClick={() => {
                  restoreComposerFocusAfterReset.current = true;
                  const addressed = new Set(pubkeys);
                  onChange(
                    Object.fromEntries(
                      Object.entries(value).filter(
                        ([pubkey]) => !addressed.has(pubkey),
                      ),
                    ),
                    [...addressed],
                  );
                  setOpen(false);
                }}
              >
                Reset model and effort
              </Button>
            )}
            {choices.map((choice, index) => {
              const saved = value[choice.pubkey] ?? {};
              const personal = matchingPersonalDefaults[choice.pubkey];
              const effective = resolveAgentSelection(
                choice,
                saved,
                personal,
                resettable,
              );
              const availability =
                unavailableSavedPick(choice, saved, resettable, explicitOnly) ??
                (!effective.hasOverride
                  ? unavailablePersonalDefault(choice, personal, explicitOnly)
                  : undefined);
              const agentType = agentTypeOf(choice.pubkey);
              return (
                <AgentChoice
                  key={choice.pubkey}
                  choice={choice}
                  availability={availability}
                  avatarSrc={avatarMedia(
                    portraits.get(choice.pubkey)?.picture,
                    media,
                  )}
                  place={place}
                  value={saved}
                  personalDefault={personal}
                  onPersonalDefaultChange={
                    onPersonalDefaultChange
                      ? (next) => {
                          onPersonalDefaultChange(
                            choice.pubkey,
                            next
                              ? {
                                  ...next,
                                  ...(agentType ? { type: agentType } : {}),
                                }
                              : undefined,
                          );
                          if (next) {
                            pick(choice.pubkey, {});
                          } else if (
                            !resettable &&
                            (saved.model || saved.effort)
                          ) {
                            const nextModel =
                              saved.model && saved.model !== choice.current
                                ? saved.model
                                : undefined;
                            const restingModel = runModel(choice, nextModel);
                            const nextEffort =
                              saved.effort &&
                              saved.effort !== restingModel.effort
                                ? saved.effort
                                : undefined;
                            if (
                              nextModel !== saved.model ||
                              nextEffort !== saved.effort
                            ) {
                              pick(choice.pubkey, {
                                ...(nextModel ? { model: nextModel } : {}),
                                ...(nextEffort ? { effort: nextEffort } : {}),
                              });
                            }
                          }
                        }
                      : undefined
                  }
                  disabled={disabled}
                  chatScoped={resettable}
                  retry={retry}
                  pick={(next) => pick(choice.pubkey, next)}
                  {...(index === 0 ? { thumb } : {})}
                />
              );
            })}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The control with its own resolution, for a host that draws it in one
 * place. */
export function ComposerModels({
  disabled,
  focusAfterPickerRemoval,
  onRetryInventory,
  ...input
}: Parameters<typeof useComposerModels>[0] &
  Omit<Parameters<typeof ComposerModelsControl>[0], "models">) {
  const models = useComposerModels(input);
  return (
    <ComposerModelsControl
      models={models}
      disabled={disabled}
      focusAfterPickerRemoval={focusAfterPickerRemoval}
      {...(onRetryInventory && { onRetryInventory })}
    />
  );
}

/** The model a run uses: the picked one, or else the agent's own. */
const runModel = (choice: MentionModelChoice, picked: string | undefined) =>
  choice.models.find((item) => item.id === picked) ??
  choice.models.find((item) => item.id === choice.current) ??
  choice.models[0] ?? { id: "", label: "", efforts: [] };

function resolveAgentSelection(
  choice: MentionModelChoice,
  saved: RunPick,
  personal: RunPick | undefined,
  resettable: boolean,
) {
  const agentModel = choice.models.find((item) => item.id === choice.current) ??
    choice.models[0] ?? { id: "", label: "", efforts: [] };
  const personalModel = choice.models.find(
    (item) => item.id === personal?.model,
  );
  const baseModel = personalModel ?? agentModel;
  const personalEffort =
    !personal?.model || personalModel !== undefined
      ? baseModel.efforts.find((item) => item.id === personal?.effort)?.id
      : undefined;
  const hasPersonal = Boolean(personal?.model || personal?.effort);
  const hasValidPersonal = Boolean(personalModel || personalEffort);

  const selectedModel = choice.models.find((item) => item.id === saved.model);
  const runs = selectedModel ?? baseModel;
  const savedEffortApplies =
    !resettable || !saved.model || selectedModel !== undefined;
  const selectedEffort = savedEffortApplies
    ? runs.efforts.find((item) => item.id === saved.effort)?.id
    : undefined;
  const restingEffort =
    !selectedModel && personalEffort !== undefined
      ? personalEffort
      : runs.efforts.some((item) => item.id === runs.effort)
        ? runs.effort
        : undefined;
  const effectiveEffort = selectedEffort ?? restingEffort;
  const hasOverride = Boolean(selectedModel || selectedEffort);
  return {
    agentModel,
    personalModel,
    baseModel,
    personalEffort,
    hasPersonal,
    hasValidPersonal,
    selectedModel,
    runs,
    selectedEffort,
    restingEffort,
    effectiveEffort,
    hasOverride,
  };
}

function unavailablePersonalDefault(
  choice: MentionModelChoice,
  personal: RunPick | undefined,
  explicitOnly: boolean,
) {
  if (!personal || choice.loading || choice.failed) return undefined;
  const personalModel = choice.models.find(
    (item) => item.id === personal.model,
  );
  const runs = personalModel ?? runModel(choice, undefined);
  const unavailableModel = Boolean(personal.model && !personalModel);
  const unavailableEffort = Boolean(
    personal.effort &&
      (!personal.model || personalModel !== undefined) &&
      !runs.efforts.some((item) => item.id === personal.effort),
  );
  if (!unavailableModel && !unavailableEffort) return undefined;
  const defaultEffort = runs.efforts.find((item) => item.id === runs.effort);
  const modelIsKnown =
    Boolean(personalModel) ||
    (choice.sendDefaults && !explicitOnly) ||
    choice.current === runs.id;
  const fallback = runs.id
    ? !modelIsKnown
      ? "Send omits model and effort overrides; the agent or provider decides which model runs"
      : `Using ${runs.label}${
          defaultEffort
            ? ` with its default effort (${defaultEffort.label})`
            : runs.efforts.length
              ? " with the provider's default effort"
              : ""
        }`
    : "No supported model is listed in the loaded catalog. Send omits model and effort overrides and uses the agent's defaults";
  const reason = unavailableModel
    ? "Your default model is unavailable."
    : modelIsKnown && runs.id
      ? `Your default effort is unavailable for ${runs.label}.`
      : "Your default effort is unavailable.";
  return `${reason} ${fallback}. Reset default to clear it.`;
}

function unavailableSavedPick(
  choice: MentionModelChoice,
  value: RunPick,
  resettable: boolean,
  explicitOnly: boolean,
) {
  if (!resettable || choice.loading || choice.failed) return undefined;
  const selectedModel = choice.models.some((item) => item.id === value.model);
  const runs = runModel(choice, value.model);
  const unavailableModel = Boolean(value.model && !selectedModel);
  const unavailableEffort = Boolean(
    value.effort &&
      (!value.model || selectedModel) &&
      !runs.efforts.some((item) => item.id === value.effort),
  );
  if (!unavailableModel && !unavailableEffort) return undefined;
  const defaultEffort = runs.efforts.find((item) => item.id === runs.effort);
  const modelIsKnown =
    selectedModel ||
    (choice.sendDefaults && !explicitOnly) ||
    choice.current === runs.id;
  const fallback = runs.id
    ? !modelIsKnown
      ? "Send omits model and effort overrides; the agent or provider decides which model runs"
      : `Using ${runs.label}${
          defaultEffort
            ? ` with its default effort (${defaultEffort.label})`
            : runs.efforts.length
              ? " with the provider's default effort"
              : ""
        }`
    : "No supported model is listed in the loaded catalog. Send omits model and effort overrides and uses the agent's defaults";
  const reason = unavailableModel
    ? "Saved model is unavailable."
    : modelIsKnown && runs.id
      ? `Saved effort is unavailable for ${runs.label}.`
      : "Saved effort is unavailable.";
  return `${reason} ${fallback}. Your saved choice is retained until you reset it.`;
}

/** `text` with a line break allowed after each `.`, `_` and `/`, where a
 * long model id such as `provider.family.model-name` reads best split. */
function breakable(text: string) {
  let at = 0;
  return text.split(/(?<=[._/])/).flatMap((part) => {
    const start = at;
    at += part.length;
    return start ? [<wbr key={start} />, part] : [part];
  });
}

function AgentChoice({
  choice,
  availability,
  avatarSrc,
  place,
  value,
  personalDefault,
  onPersonalDefaultChange,
  disabled,
  chatScoped,
  retry,
  pick,
  thumb,
}: {
  choice: MentionModelChoice;
  availability: string | undefined;
  avatarSrc: string | undefined;
  place: SessionPlace;
  value: RunPick;
  personalDefault: RunPick | undefined;
  onPersonalDefaultChange: ((next: RunPick | undefined) => void) | undefined;
  disabled: boolean;
  chatScoped: boolean;
  retry(): void;
  pick(next: RunPick): void;
  thumb?: Ref<HTMLInputElement>;
}) {
  const [feedback, setFeedback] = useState("");
  const latest = useLatestRoutedTurn(choice.pubkey);
  if (choice.loading)
    return (
      <div
        className={`${styles.loading} floating-surface`}
        role="status"
        aria-busy="true"
      >
        <PanelHeader
          variant="card"
          title={<PanelHeaderLabel title={choice.name} />}
        />
        <div className={styles.controls}>
          <div className={styles.status}>
            <span className={styles.statusIcon}>
              <CircleNotchIcon
                size={20}
                className="motion-safe:animate-spin"
                aria-hidden="true"
              />
            </span>
            <div className={styles.statusCopy}>
              <ShimmerText>Loading model and effort…</ShimmerText>
            </div>
          </div>
        </div>
      </div>
    );
  const effective = resolveAgentSelection(
    choice,
    value,
    personalDefault,
    chatScoped,
  );
  const { runs, restingEffort, effectiveEffort, hasPersonal, hasOverride } =
    effective;
  const selectedModel = effective.selectedModel?.id;
  const selectedEffort = effective.selectedEffort;
  const restingModelId = effective.personalModel?.id ?? choice.current;
  const several = choice.models.length > 1;
  const onRoute = !!routeOf(runs.id);
  const personalUnavailable = Boolean(
    unavailablePersonalDefault(choice, personalDefault, false),
  );
  const matchesPersonalDefault = Boolean(
    hasPersonal &&
      !personalUnavailable &&
      (effective.personalModel?.id ?? effective.agentModel.id) === runs.id &&
      (runs.efforts.length === 0 ||
        effective.personalEffort === effectiveEffort),
  );
  const effectiveEffortLabel = effectiveEffort
    ? runs.efforts.find((item) => item.id === effectiveEffort)?.label
    : undefined;
  const personalSummary = effective.hasValidPersonal
    ? [
        effective.baseModel.label,
        effective.personalEffort
          ? effective.baseModel.efforts.find(
              (item) => item.id === effective.personalEffort,
            )?.label
          : undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;
  // What its route chose for its latest turn here: the one running, or the
  // last one. Only while it still runs on a route.
  const chose =
    latest && (onRoute || choice.automatic)
      ? `${latest.fallback ? "Latest turn fell back to" : "Latest turn:"} ${latest.label}`
      : undefined;
  // Chat choices stay explicit even when they match the provider default.
  // An effort the new model lacks falls back to its default.
  const chooseModel = (id: string) => {
    const next = choice.models.find((item) => item.id === id);
    const nextRestingEffort =
      id === effective.personalModel?.id &&
      effective.personalEffort !== undefined
        ? effective.personalEffort
        : next?.effort;
    const keptEffort = next?.efforts.some((item) => item.id === value.effort)
      ? value.effort
      : undefined;
    const effort =
      !chatScoped && keptEffort === nextRestingEffort ? undefined : keptEffort;
    pick({
      ...(chatScoped || id !== restingModelId ? { model: id } : {}),
      ...(effort ? { effort } : {}),
    });
  };
  const model = (level?: string) =>
    several ? (
      <div className={styles.model}>
        <MenuRoot>
          <MenuTrigger
            disabled={disabled}
            aria-label={
              chatScoped
                ? `Model for ${choice.name} in this chat`
                : `Model for ${choice.name}'s next run`
            }
            render={
              <Button variant="subtle" size="sm">
                <span className={styles.about}>{runs.label}</span>
                {level && <span className={styles.level}>{level}</span>}
                <CaretDownIcon size={12} aria-hidden="true" />
              </Button>
            }
          />
          <MenuPopup size="compact" side="top" align="end">
            <MenuRadioGroup value={runs.id} onValueChange={chooseModel}>
              {choice.models.map((item) => (
                <MenuRadioItem key={item.id} value={item.id} closeOnClick>
                  {routeOf(item.id) && (
                    <ArrowsSplitIcon size={16} aria-hidden="true" />
                  )}
                  {item.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuPopup>
        </MenuRoot>
      </div>
    ) : (
      <span className={styles.fixedModel}>
        {runs.label}
        {level && <span className={styles.level}>{level}</span>}
      </span>
    );
  return (
    <div
      className={`${styles.agent} floating-surface`}
      data-agent-model-card=""
    >
      <PanelHeader
        variant="card"
        title={<PanelHeaderLabel title={choice.name} />}
        actions={
          choice.session && (
            <SessionActions
              key={`${choice.pubkey}:${place.channelId}:${place.root ?? ""}`}
              pubkey={choice.pubkey}
              name={choice.name}
              place={place}
              onFeedback={setFeedback}
            />
          )
        }
      />
      {/* On Automatic it runs on the recommendation: only the session row. */}
      {!choice.automatic && availability && (
        <div className={styles.status} aria-hidden="true">
          <span className={styles.statusCopy}>{availability}</span>
        </div>
      )}
      {!choice.automatic && (
        <div className={styles.controls}>
          {choice.failed ? (
            <div className={styles.status}>
              <span className={styles.statusCopy} role="alert">
                Model and effort could not be loaded.
              </span>
              <Button size="sm" disabled={disabled} onClick={retry}>
                Retry
              </Button>
            </div>
          ) : runs.efforts.length > 0 ? (
            <EffortSlider
              name={choice.name}
              chatScoped={chatScoped}
              avatarSrc={avatarSrc}
              model={model}
              efforts={runs.efforts}
              resting={restingEffort}
              value={selectedEffort}
              disabled={disabled}
              pick={(effort) =>
                pick({
                  ...(selectedModel ? { model: selectedModel } : {}),
                  ...(effort ? { effort } : {}),
                })
              }
              {...(thumb ? { thumb } : {})}
            />
          ) : (
            <div className={styles.status}>
              <span className={styles.statusIcon}>
                {onRoute ? (
                  <ArrowsSplitIcon size={20} aria-hidden="true" />
                ) : (
                  <CircleDottedIcon size={20} aria-hidden="true" />
                )}
              </span>
              <div className={styles.statusCopy}>
                {runs.id && several ? (
                  model()
                ) : (
                  <span>
                    {runs.id
                      ? `${runs.label} · No thinking options`
                      : "Model unavailable"}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {!choice.automatic &&
        onPersonalDefaultChange &&
        ((!choice.failed && runs.id) || hasPersonal) && (
          <div className={styles.defaultRow}>
            <span
              className={styles.defaultLabel}
              title={
                hasOverride && personalSummary
                  ? `Your default: ${personalSummary}`
                  : undefined
              }
            >
              {!choice.failed && runs.id
                ? matchesPersonalDefault
                  ? "Your default"
                  : hasOverride
                    ? chatScoped
                      ? "This chat only"
                      : "Next run only"
                    : "Agent default"
                : "Your default"}
            </span>
            <div className={styles.defaultActions}>
              {!choice.failed && runs.id && !matchesPersonalDefault && (
                <Button
                  variant="subtle"
                  size="sm"
                  disabled={disabled}
                  title={`Use ${runs.label}${effectiveEffortLabel ? ` · ${effectiveEffortLabel}` : ""} by default for ${choice.name}`}
                  onClick={() =>
                    onPersonalDefaultChange({
                      model: runs.id,
                      ...(effectiveEffort ? { effort: effectiveEffort } : {}),
                    })
                  }
                >
                  Set as default
                </Button>
              )}
              {hasPersonal && (
                <Button
                  variant={matchesPersonalDefault ? "subtle" : "ghost"}
                  size="sm"
                  disabled={disabled}
                  title={`Use ${choice.name}'s default model and effort`}
                  onClick={() => onPersonalDefaultChange(undefined)}
                >
                  Reset default
                </Button>
              )}
            </div>
          </div>
        )}
      {chose && (
        <span
          className={`${styles.latest} ${styles.controls}`}
          title={
            latest?.rationale
              ? `${latest.route}: ${latest.rationale}`
              : latest?.route
          }
        >
          {breakable(chose)}
        </span>
      )}
      {feedback && (
        <span className={`${styles.about} ${styles.controls}`} role="status">
          {feedback}
        </span>
      )}
    </div>
  );
}

function SessionActions({
  pubkey,
  name,
  place,
  onFeedback,
}: {
  pubkey: string;
  name: string;
  place: SessionPlace;
  onFeedback(message: string): void;
}) {
  const agents = useContext(AgentsContext);
  const state = useSessionState(agents, [pubkey], place);
  const [started, setStarted] = useState<object>();
  const [hintDismissed, setHintDismissed] = useState(false);
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setStarted(undefined), 3000);
    return () => clearTimeout(timer);
  }, [started]);
  const act = async (action: SessionControlAction) => {
    // Clearing first empties the live region, so a repeated success is
    // announced again.
    onFeedback("");
    setStarted(undefined);
    try {
      // Its membership in the selected community; a pubkey alone is refused.
      await agents?.session(agents.find(pubkey)?.key ?? pubkey, place, action);
      if (action === "new") {
        setHintDismissed(false);
        setStarted({});
      } else {
        onFeedback(
          action === "compact" ? "Session compacted" : "Interrupt requested",
        );
      }
    } catch (error) {
      onFeedback(
        error instanceof Error ? error.message : "Session action failed",
      );
    }
  };
  return (
    <fieldset className={styles.actions} aria-label={`${name}'s session`}>
      <span className="sr-only" role="status">
        {started ? "New session started" : ""}
      </span>
      {(
        [
          ["compact", "Compact session", FoldIcon],
          ["new", "Start a new session", ArrowCounterClockwiseIcon],
          ["interrupt", "Interrupt", StopIcon],
        ] as const
      ).map(([action, label, Icon]) => {
        const enabled =
          action === "interrupt"
            ? state === "active" || state === "compacting"
            : state === "idle";
        const title =
          state === "unavailable"
            ? `${label}: session controls unavailable. Check the agent's connection and the app running it.`
            : state === "compacting"
              ? action === "interrupt"
                ? "Interrupt compaction"
                : "Compacting session. Wait for it to finish, or interrupt it."
              : enabled
                ? label
                : action === "interrupt"
                  ? "Nothing to interrupt. The session is idle."
                  : `Wait for the active turn to finish before ${action === "compact" ? "compacting" : "starting a new session"}.`;
        const succeeded = action === "new" && !!started;
        return (
          <Tooltip
            key={action}
            content={succeeded ? "New session started" : title}
            {...(succeeded && !hintDismissed ? { open: true } : {})}
            onOpenChange={(open) => {
              if (!open && succeeded) setHintDismissed(true);
            }}
          >
            <IconButton
              size="sm"
              type="button"
              icon={
                succeeded ? (
                  <CheckIcon aria-hidden="true" />
                ) : (
                  <Icon aria-hidden="true" />
                )
              }
              aria-label={label}
              disabled={!enabled}
              loading={action === "compact" && state === "compacting"}
              focusableWhenDisabled
              onClick={() => void act(action)}
            />
          </Tooltip>
        );
      })}
    </fieldset>
  );
}
