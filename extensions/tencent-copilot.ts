/**
 * Tencent Copilot (CodeBuddy gateway) provider for pi.
 *
 * Gateway: https://copilot.tencent.com/v2/chat/completions
 * OpenAI Chat Completions compatible + SSE, auth via `Authorization: Bearer <key>`.
 *
 * Setup: run `/login` and select "Tencent Copilot (CodeBuddy Gateway)" to store
 * the key in auth.json (the only auth source — there is no env-var fallback).
 * Then select a `tencent-copilot/<model>` entry via /model.
 *
 * Model snapshot and gateway quirks verified against the live gateway
 * on 2026-12-24 (earlier entries 2026-11-21, 2026-11-09, 2026-11-04,
 * 2026-10-26, 2026-10-12, 2026-10-08, 2026-09-10 and 2026-08-18).
 * Hy4.1 Flash (`hy4.1-flash`) and Kimi K3.2 Flash (`kimi-k3.2-flash`) added
 * 2026-12-24: chunk `model` echoes the requested id verbatim (no `-ioa`
 * suffix). Hy4 went GA: the entry
 * points at `hy4`, the production id (chunk `model` field echoes `hy4-ioa`);
 * the legacy `hy4-preview-ioa` id still answers but is the retired preview
 * name. Hy4 Flash (`hy4-flash`) added 2026-11-09: chunk `model` echoes
 * `hy4-flash-ioa`. Kimi K3.1 Pro Highspeed added 2026-11-21: chunk `model`
 * echoes `kimi-k3.1-highspeed`; the bare `kimi-k3.1-highspeed` id is
 * unavailable while the plain `kimi-k3.1-pro` id also answers.
 * The DeepSeek Flash entry points at `deepseek-v4.1-flash-ioa`,
 * the explicit V4.1 id; the legacy `deepseek-v4-flash-ioa` alias still answers
 * — images included — but upstream lists it as a retired name whose requests
 * are routed to V4.1-Flash.
 * Hot-reloadable via /reload after edits.
 */

import {
	type ApiKeyAuth,
	type AuthContext,
	createProvider,
	type Model,
	openAICompletionsApi,
	type ProviderAuthInteraction,
} from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

const BASE_URL = "https://copilot.tencent.com/v2"

// Headers the gateway expects on every request (CodeBuddy CLI identity).
const GATEWAY_HEADERS = {
	"User-Agent": "CLI/2.113.0 CodeBuddy/2.113.0 CLI/2.113.0 CodeBuddy/2.113.0",
	"x-codebuddy-request": "1",
	"x-agent-intent": "craft",
	"x-agent-purpose": "conversation",
	"x-private-data": "false",
	"x-ide-type": "CLI",
	"x-ide-name": "CLI",
	"x-ide-version": "2.113.0",
}

// Gateway quirks vs standard OpenAI Chat Completions.
const COMPAT = {
	supportsStore: false, // no `store` field
	supportsDeveloperRole: false, // use "system" role
	supportsReasoningEffort: true, // `reasoning_effort` accepted
	supportsStrictMode: false, // no `strict` on tools
	maxTokensField: "max_tokens", // not `max_completion_tokens`
} as const

// Api-key auth resolved only from the stored credential (auth.json, written
// by /login). No env-var fallback: if no credential is stored the provider is
// simply not configured until /login is run.
const credentialApiKeyAuth: ApiKeyAuth = {
	name: "Tencent Copilot (CodeBuddy) API key",
	login: async (interaction: ProviderAuthInteraction) => {
		interaction.signal.throwIfAborted()
		const key = await interaction.prompt({
			type: "secret",
			message: "Enter Tencent Copilot (CodeBuddy) API key",
		})
		interaction.signal.throwIfAborted()
		return { type: "api_key", key }
	},
	resolve: async ({ credential }: { ctx: AuthContext; credential?: { key?: string } }) => {
		if (!credential?.key) return undefined
		return { auth: { apiKey: credential.key }, source: "stored credential" }
	},
}

const ALL_EFFORTS = {
	off: null,
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
}

// [id, name, contextWindow, maxTokens, supportsImages, efforts]
// efforts: "all" | null (null = no effort control, gateway rejects it)
const SNAPSHOT: Array<[string, string, number, number, boolean, "all" | null]> = [
	["claude-opus-5.5", "Claude Opus 5.5", 1000000, 128000, true, "all"],
	["claude-sonnet-5.5", "Claude Sonnet 5.5", 1000000, 128000, true, "all"],
	["gemini-3.1-pro", "Gemini 3.1 Pro", 400000, 64000, true, "all"],
	["gemini-3.5-flash", "Gemini 3.5 Flash", 1000000, 65536, true, "all"],
	["gpt-6-sol", "GPT-6 Sol", 1050000, 128000, true, "all"],
	["gpt-6.1-sol", "GPT-6.1 Sol", 1050000, 128000, true, "all"],
	["gpt-6-luna", "GPT-6 Luna", 1050000, 128000, true, "all"],
	["gpt-5.6-terra", "GPT-5.6 Terra", 1000000, 128000, true, "all"],
	["glm-5.3-ioa", "GLM-5.3", 1000000, 48000, true, "all"],
	["glm-5.3-flash-ioa", "GLM-5.3 Flash", 1000000, 48000, true, "all"],
	["glm-5.3-flashx-ioa", "GLM-5.3 Flash X", 1000000, 48000, true, "all"],
	["mimo-v2.6-pro", "MiMo V2.6 Pro", 1000000, 128000, true, "all"],
	["minimax-m3-ioa", "MiniMax M3", 512000, 48000, true, "all"],
	["kimi-k3-ioa", "Kimi K3", 1000000, 32000, true, "all"],
	["kimi-k3.1-pro-highspeed", "Kimi K3.1 Pro Highspeed", 1000000, 384000, true, "all"],
	["kimi-k3.2-flash", "Kimi K3.2 Flash", 1000000, 384000, true, "all"],
	["hy4", "Hy4", 1000000, 384000, true, "all"],
	["hy4-flash", "Hy4 Flash", 1000000, 384000, true, "all"],
	["hy4.1-flash", "Hy4.1 Flash", 1000000, 384000, true, "all"],
	["deepseek-v4.1-flash-ioa", "DeepSeek V4.1 Flash", 1000000, 384000, true, "all"],
	["deepseek-v4-pro-ioa", "DeepSeek V4 Pro", 1000000, 384000, true, "all"],
]

const models: Model<"openai-completions">[] = SNAPSHOT.map(
	([id, name, contextWindow, maxTokens, supportsImages, efforts]) => ({
		id,
		name,
		api: "openai-completions" as const,
		provider: "tencent-copilot",
		baseUrl: BASE_URL,
		reasoning: efforts !== null,
		input: (supportsImages ? ["text", "image"] : ["text"]) as ("text" | "image")[],
		contextWindow,
		maxTokens,
		// Gateway is not billed per token; keep usage tracking cost-free.
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		compat: COMPAT,
		...(efforts === "all" ? { thinkingLevelMap: ALL_EFFORTS } : {}),
	}),
)

export default function (pi: ExtensionAPI) {
	pi.registerProvider(
		createProvider({
			id: "tencent-copilot",
			name: "Tencent Copilot (CodeBuddy Gateway)",
			baseUrl: BASE_URL,
			headers: GATEWAY_HEADERS,
			// Auth is credential-only: the key stored via /login in
			// ~/.pi/agent/auth.json. No env-var fallback.
			auth: {
				apiKey: credentialApiKeyAuth,
			},
			models,
			api: openAICompletionsApi(),
		}),
	)
}
