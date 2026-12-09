/** Discovers New models and maintains Pi's provider-scoped catalog cache. */

import type { Api, Model, RefreshModelsContext } from "@earendil-works/pi-ai";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { readConfig } from "./config.ts";
import { RATIO_CONFIG_FETCH_TIMEOUT_MS } from "./constants.ts";
import { fetchWithTimeout, NewError } from "./http.ts";
import { buildProviderModels, parseModelsResponse, parseRatioConfig } from "./models.ts";
import { EMPTY_RATIOS } from "./types.ts";

/** Refresh the provider catalog while retaining the last good cached result on failure. */
export async function refreshProviderModels(
	providerName: string,
	context: RefreshModelsContext,
): Promise<ProviderModelConfig[]> {
	const config = readConfig();
	const entry = config.providers[providerName];
	if (!entry) return [];

	const allowedModelIds = entry.modelAllowlist === undefined ? undefined : new Set(entry.modelAllowlist);
	const filterAllowedModels = (models: ProviderModelConfig[]) =>
		allowedModelIds === undefined ? models : models.filter((model) => allowedModelIds.has(model.id));
	const cachedModels = filterAllowedModels((context.stored?.models ?? []) as unknown as ProviderModelConfig[]);
	// Offline startup and cancelled refreshes must never discard the last usable catalog.
	if (!context.allowNetwork || context.signal.aborted) return cachedModels;

	const credential = context.credential;
	const apiKey = credential?.type === "api_key" && credential.key ? credential.key : undefined;

	try {
		const baseUrl = entry.baseUrl.replace(/\/+$/, "");
		// Ratio metadata improves cost reporting but is not required for model discovery.
		let ratios = EMPTY_RATIOS;
		try {
			const ratioResponse = await fetchWithTimeout(`${baseUrl}/api/ratio_config`, {
				signal: context.signal,
				timeoutMs: RATIO_CONFIG_FETCH_TIMEOUT_MS,
			});
			if (ratioResponse.ok) ratios = parseRatioConfig(await ratioResponse.json());
		} catch (err) {
			if (err instanceof NewError && err.code === "aborted") throw err;
			console.warn(
				`New [${providerName}]: /api/ratio_config unavailable — ${err instanceof Error ? err.message : String(err)}`,
			);
		}

		const headers: Record<string, string> = {};
		if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
		const modelsResponse = await fetchWithTimeout(`${baseUrl}/v1/models`, {
			headers,
			signal: context.signal,
		});
		if (modelsResponse.status === 401 || modelsResponse.status === 403) {
			throw new NewError(
				"auth",
				`GET /v1/models: ${modelsResponse.status} ${modelsResponse.statusText} — check the API key`,
			);
		}
		if (!modelsResponse.ok) {
			throw new NewError("http", `GET /v1/models: ${modelsResponse.status} ${modelsResponse.statusText}`);
		}

		const apiModels = parseModelsResponse(await modelsResponse.json());
		const selectedApiModels =
			allowedModelIds === undefined ? apiModels : apiModels.filter((model) => allowedModelIds.has(model.id));
		const models = buildProviderModels({
			providerName,
			baseUrl,
			apiModels: selectedApiModels,
			ratios,
			modelApiOverrides: entry.modelApiOverrides ?? {},
		});

		// Treat a transient empty response as a failed refresh when a prior catalog exists.
		if (models.length === 0 && cachedModels.length > 0) {
			console.warn(`New [${providerName}]: /v1/models returned zero models — keeping cached catalog.`);
			return cachedModels;
		}

		if (context.signal.aborted) return cachedModels;
		await context.publish({
			persist: {
				models: models as unknown as Model<Api>[],
				checkedAt: Date.now(),
			},
		});
		return models;
	} catch (err) {
		// Discovery failures are isolated to this refresh; Pi can continue with cached models.
		if (err instanceof NewError && err.code === "aborted") return cachedModels;
		console.warn(
			`New [${providerName}]: refresh failed — ${err instanceof Error ? err.message : String(err)}` +
				(cachedModels.length > 0 ? " (serving cached catalog)" : ""),
		);
		return cachedModels;
	}
}
