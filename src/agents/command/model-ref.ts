import { resolveChannelModelOverride } from "../../channels/model-overrides.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  sessionDeliveryChannel,
  sessionDeliveryOrigin,
} from "../../utils/delivery-context.read.js";
import { isDeliverableMessageChannel } from "../../utils/message-channel.js";
import { allowsPluginModelNormalization } from "../configured-provider-model.js";
import type { ModelManifestNormalizationContext } from "../model-ref-shared.js";
import {
  buildModelAliasIndex,
  normalizeModelRef,
  resolveModelRefFromString,
} from "../model-selection.js";
import { normalizeProviderModelIdWithRuntime } from "../provider-model-normalization.runtime.js";
import type { AgentCommandOpts, AgentRunContext } from "./types.js";

const OVERRIDE_VALUE_MAX_LENGTH = 256;

export function normalizeExplicitOverrideInput(raw: string, kind: "provider" | "model"): string {
  const trimmed = raw.trim();
  const label = kind === "provider" ? "Provider" : "Model";
  if (!trimmed) {
    throw new Error(`${label} override must be non-empty.`);
  }
  if (trimmed.length > OVERRIDE_VALUE_MAX_LENGTH) {
    throw new Error(`${label} override exceeds ${String(OVERRIDE_VALUE_MAX_LENGTH)} characters.`);
  }
  if (/\p{Cc}/u.test(trimmed)) {
    throw new Error(`${label} override contains invalid control characters.`);
  }
  return trimmed;
}

export function normalizeAgentCommandModelRef(
  cfg: OpenClawConfig,
  provider: string,
  model: string,
  modelManifestContext: ModelManifestNormalizationContext,
) {
  return normalizeModelRef(provider, model, {
    ...modelManifestContext,
    cfg,
    allowShortenedConfiguredRef: true,
    allowPluginNormalization: allowsPluginModelNormalization({ cfg, provider, model }),
  });
}

export function parseAgentCommandModelRef(
  cfg: OpenClawConfig,
  agentId: string,
  raw: string,
  defaultProvider: string,
  modelManifestContext: ModelManifestNormalizationContext,
) {
  const parsed = resolveModelRefFromString({
    cfg,
    agentId,
    raw,
    defaultProvider,
    aliasIndex: buildModelAliasIndex({
      cfg,
      agentId,
      defaultProvider,
      ...modelManifestContext,
      allowPluginNormalization: false,
    }),
    ...modelManifestContext,
    allowPluginNormalization: false,
  })?.ref;
  if (!parsed || !allowsPluginModelNormalization({ cfg, ...parsed })) {
    return parsed ?? null;
  }
  // Parsing already applied manifest aliases; the runtime hook only refines that identity.
  return {
    provider: parsed.provider,
    model:
      normalizeProviderModelIdWithRuntime({
        provider: parsed.provider,
        context: { provider: parsed.provider, modelId: parsed.model },
      }) ?? parsed.model,
  };
}

export function resolveAgentCommandChannelModel(
  params: {
    cfg: OpenClawConfig;
    sessionAgentId: string;
    runContext: AgentRunContext;
    opts: Pick<AgentCommandOpts, "replyChannel" | "channel">;
    modelManifestContext?: ModelManifestNormalizationContext;
  },
  sessionEntry: SessionEntry | undefined,
  defaultProvider: string,
) {
  const { cfg, runContext, opts } = params;
  if (!cfg.channels?.modelByChannel) {
    return null;
  }
  const currentRunModelChannel = [runContext.messageChannel, opts.replyChannel, opts.channel].find(
    (channel): channel is string => Boolean(channel && isDeliverableMessageChannel(channel)),
  );
  const channelOverrideGroupId = currentRunModelChannel
    ? (runContext.groupId ?? sessionEntry?.groupId ?? runContext.currentChannelId)
    : (sessionEntry?.groupId ?? runContext.groupId ?? runContext.currentChannelId);
  const channelModelOverride = resolveChannelModelOverride({
    cfg,
    channel: currentRunModelChannel ?? sessionDeliveryChannel(sessionEntry),
    groupId: channelOverrideGroupId,
    groupChatType: sessionEntry?.chatType ?? sessionDeliveryOrigin(sessionEntry)?.chatType,
    groupChannel: runContext.groupChannel ?? sessionEntry?.groupChannel,
    groupSubject: sessionEntry?.subject,
    parentSessionKey: sessionEntry?.parentSessionKey ?? params.sessionKey,
    directUserIds: [
      sessionDeliveryOrigin(sessionEntry)?.nativeDirectUserId,
      sessionDeliveryOrigin(sessionEntry)?.from,
      sessionDeliveryOrigin(sessionEntry)?.to,
    ],
  });
  return channelModelOverride
    ? parseAgentCommandModelRef(
        cfg,
        params.sessionAgentId,
        channelModelOverride.model,
        defaultProvider,
        params.modelManifestContext ?? {},
      )
    : null;
}
