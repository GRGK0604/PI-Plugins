/** Registers configured New gateways as dynamic Pi model providers. */

import { getProviders } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { refreshProviderModels } from "./discovery.ts";
import { DEFAULT_MODEL_API } from "./constants.ts";
import type { NewConfig, ProviderEntry } from "./types.ts";

export interface ProviderRuntimeState {
	registered: Set<string>;
}

export function registerNewProvider(pi: ExtensionAPI, name: string, entry: ProviderEntry): void {
	pi.registerProvider(name, {
		name: `New (${name})`,
		baseUrl: entry.baseUrl.replace(/\/+$/, ""),
		api: DEFAULT_MODEL_API,
		// The empty startup catalog makes /login available before authenticated discovery runs.
		models: [],
		refreshModels(context) {
			return refreshProviderModels(name, context);
		},
	});
}

export function registerConfiguredProviders(
	pi: ExtensionAPI,
	config: NewConfig,
	state: ProviderRuntimeState,
): void {
	const builtinProviderIds = getProviders() as unknown as string[];
	for (const [name, entry] of Object.entries(config.providers)) {
		// Invalid or colliding entries are isolated so other configured gateways still register.
		if (builtinProviderIds.includes(name)) {
			console.warn(`New: skipping provider "${name}" — name collides with a built-in pi provider.`);
			continue;
		}
		if (!entry || typeof entry.baseUrl !== "string" || !entry.baseUrl.trim()) {
			console.warn(`New: skipping provider "${name}" — missing baseUrl.`);
			continue;
		}
		registerNewProvider(pi, name, entry);
		state.registered.add(name);
	}
}
