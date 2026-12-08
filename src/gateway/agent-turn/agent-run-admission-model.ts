import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import {
  hasLegacyAutoFallbackWithoutOrigin,
  resolveAutoFallbackPrimaryProbe,
  hasSessionAutoModelFallbackProvenance,
} from "../../agents/agent-scope.js";
import { resolveAgentCommandChannelModel } from "../../agents/command/model-ref.js";
import { DEFAULT_PROVIDER } from "../../agents/defaults.js";
import { resolveModelFallbackAvailability } from "../../agents/model-selection-config.js";
import {
  NO_MODEL_CONFIGURED_MESSAGE,
  resolvePersistedOverrideModelRef,
} from "../../agents/model-selection.js";
import { resolveProviderIdForAuth } from "../../agents/provider-auth-aliases.js";
import { resolveSessionConfiguredDefault } from "../../agents/session-model-ref.js";
import { resolveEffectiveAgentRuntime } from "../../agents/thinking-runtime.js";
import { INTERNAL_MESSAGE_CHANNEL } from "../../utils/message-channel.js";
import { resolveGatewaySessionTurnModelSelection } from "../session-utils-store-lineage.js";
import type { PrepareAgentRunDispatchParams } from "./agent-run-admission-types.js";

export function resolveAgentTurnModelChannelContext(params: {
  delivery?: PrepareAgentRunDispatchParams["delivery"];
  groupId?: string;
  groupChannel?: string;
  request: Pick<PrepareAgentRunDispatchParams["request"], "to">;
  resolvedSessionKey?: string;
}) {
  const messageChannel = params.delivery?.originMessageChannel;
  return {
    messageChannel,
    groupId: params.groupId,
    groupChannel: params.groupChannel,
    // A WebChat continuation addresses its own session, as chat.send does.
    currentChannelId:
      messageChannel === INTERNAL_MESSAGE_CHANNEL &&
      params.request.to?.trim() === params.resolvedSessionKey
        ? params.resolvedSessionKey
        : undefined,
  };
}

/** Resolves the run's model; with none configured, rejects the request and returns undefined. */
export async function resolveAgentRunAdmissionModel(
  params: Pick<
    PrepareAgentRunDispatchParams,
    | "cfg"
    | "cfgForAgent"
    | "sessionEntry"
    | "resolvedSessionKey"
    | "activeSessionAgentId"
    | "providerOverride"
    | "modelOverride"
    | "allowModelOverride"
    | "lifecycleStorePath"
  > &
    Partial<Pick<PrepareAgentRunDispatchParams, "delivery" | "groupId" | "groupChannel">> & {
      request: Pick<PrepareAgentRunDispatchParams["request"], "thinking" | "to">;
      io: Pick<PrepareAgentRunDispatchParams["io"], "emitAcceptance">;
    },
) {
  const effectiveProviderOverride = params.providerOverride;
  const effectiveModelOverride = params.modelOverride;
  const effectiveThinking = params.request.thinking;
  const effectiveAllowModelOverride = params.allowModelOverride;
  const runtimeConfig = params.cfgForAgent ?? params.cfg;
  // A request naming both provider and model never consults the session's selection.
  const sessionModel =
    effectiveProviderOverride?.trim() && effectiveModelOverride?.trim()
      ? undefined
      : await resolveGatewaySessionTurnModelSelection({
          cfg: runtimeConfig,
          agentId: params.activeSessionAgentId,
          sessionKey: params.resolvedSessionKey,
          entry: params.sessionEntry,
        });
  const activeModel = effectiveModelOverride
    ? (resolvePersistedOverrideModelRef({
        defaultProvider: effectiveProviderOverride ?? sessionModel?.provider,
        overrideProvider: effectiveProviderOverride,
        overrideModel: effectiveModelOverride,
      }) ?? sessionModel)
    : sessionModel && {
        provider: effectiveProviderOverride ?? sessionModel.provider,
        model: sessionModel.model,
      };
  if (!activeModel) {
    params.io.emitAcceptance([
      false,
      undefined,
      errorShape(ErrorCodes.INVALID_REQUEST, NO_MODEL_CONFIGURED_MESSAGE),
    ]);
    return undefined;
  }
  const entry = params.sessionEntry;
  const requestOverride = Boolean(effectiveProviderOverride || effectiveModelOverride);
  const resolveRuntime = (ref: { provider: string; model: string }) => ({
    provider: ref.provider,
    model: ref.model,
    harness: resolveEffectiveAgentRuntime({
      cfg: runtimeConfig,
      provider: ref.provider,
      modelId: ref.model,
      agentId: params.activeSessionAgentId,
      sessionKey: params.resolvedSessionKey,
      sessionEntry: entry,
    }),
  });
  const resolvedRuntime = resolveRuntime(activeModel);
  let listingRuntime = resolvedRuntime;
  if (!requestOverride && !entry?.modelSelectionLocked && entry?.modelOverrideFallbackOriginModel) {
    const configured = resolveSessionConfiguredDefault(runtimeConfig, params.activeSessionAgentId);
    const messageChannel = params.delivery?.originMessageChannel;
    const channel = resolveAgentCommandChannelModel(
      {
        cfg: runtimeConfig,
        sessionAgentId: params.activeSessionAgentId,
        runContext: resolveAgentTurnModelChannelContext(params),
        opts: { channel: messageChannel ? params.delivery?.resolvedChannel : undefined },
      },
      entry,
      configured?.provider ?? DEFAULT_PROVIDER,
    );
    const primary = channel ?? configured;
    const probe =
      primary &&
      resolveAutoFallbackPrimaryProbe({
        entry,
        sessionKey: params.resolvedSessionKey,
        primaryProvider: primary.provider,
        primaryModel: primary.model,
      });
    if (probe) {
      listingRuntime = resolveRuntime(probe);
    }
  }
  return {
    resolvedRuntime,
    listingRuntime,
    hasModelFallbacks: () => {
      const ownOverride =
        sessionModel?.storedOverrideSource === "session" &&
        !hasLegacyAutoFallbackWithoutOrigin(entry);
      return (
        resolveModelFallbackAvailability({
          cfg: runtimeConfig,
          agentId: params.activeSessionAgentId,
          sessionKey: params.resolvedSessionKey,
          selectedModel: activeModel,
          hasSessionModelOverride:
            requestOverride || ownOverride || sessionModel?.storedOverrideSource === "parent",
          modelOverrideSource: requestOverride
            ? "user"
            : ownOverride && entry?.modelOverrideSource !== "default"
              ? entry?.modelOverrideSource
              : undefined,
          hasAutoFallbackProvenance:
            !requestOverride && ownOverride && hasSessionAutoModelFallbackProvenance(entry),
          modelSelectionLocked: entry?.modelSelectionLocked,
          subagentSpawnLineage: (entry?.spawnDepth ?? 0) > 0,
        }).kind === "active"
      );
    },
    providerFacts: {
      providerId: activeModel.provider,
      authProviderId: resolveProviderIdForAuth(activeModel.provider, { config: runtimeConfig }),
    },
    modelSelection: {
      effectiveProviderOverride,
      effectiveModelOverride,
      effectiveThinking,
      effectiveAllowModelOverride,
      lifecycleStorePath: params.lifecycleStorePath,
    },
  };
}
