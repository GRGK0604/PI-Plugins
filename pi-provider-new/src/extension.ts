/** Composes provider startup, onboarding warnings, and command registration for the extension. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readConfig, updateConfig } from "./config.ts";
import { ONBOARDING_WARN_MAX } from "./constants.ts";
import { registerCommands } from "./commands.ts";
import { registerConfiguredProviders } from "./provider.ts";
import type { ProviderRuntimeState } from "./provider.ts";

export default function newExtension(pi: ExtensionAPI): void {
	const config = readConfig();
	const state: ProviderRuntimeState = { registered: new Set<string>() };
	registerConfiguredProviders(pi, config, state);

	if (state.registered.size === 0) {
		// Persist a countdown so an unconfigured installation warns only on its first few starts.
		const countdown = config.settings.onboardingWarnCountdown ?? ONBOARDING_WARN_MAX;
		if (countdown > 0) {
			console.warn("New: no providers configured. Run /new-api add <name> to add a New gateway.");
			void updateConfig((latestConfig) => {
				latestConfig.settings.onboardingWarnCountdown = countdown - 1;
				return true;
			});
		}
	}

	registerCommands(pi, state);
}
