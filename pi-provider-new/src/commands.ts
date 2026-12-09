/** Registers the unified New command for provider and model management. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getProviders } from "@earendil-works/pi-ai/compat";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readConfig, updateConfig } from "./config.ts";
import { REACHABILITY_FETCH_TIMEOUT_MS } from "./constants.ts";
import {
	buildGeneratedModelsJson,
	getGeneratedModelsPath,
	writeGeneratedModelsJson,
} from "./generated-models.ts";
import { fetchWithTimeout } from "./http.ts";
import { registerNewProvider } from "./provider.ts";
import type { ProviderRuntimeState } from "./provider.ts";
import type { ProviderEntry } from "./types.ts";

function terminalFileLink(path: string, enabled: boolean): string {
	if (!enabled) return path;
	return `\u001b]8;;${pathToFileURL(path).href}\u0007${path}\u001b]8;;\u0007`;
}

export function registerCommands(pi: ExtensionAPI, state: ProviderRuntimeState): void {
	pi.registerCommand("new-api", {
		description: "Manage New providers and models (add, remove, list, model, generate, recover)",
		handler: async (args, ctx) => {
			const input = args.trim();
			const separator = input.search(/\s/);
			const action = (separator < 0 ? input : input.slice(0, separator)).toLowerCase();
			const rest = separator < 0 ? "" : input.slice(separator).trim();

			if (action === "add") {
				let name = rest;
				if (!name) {
					const value = await ctx.ui.input("Provider name", "my_gateway");
					if (value === undefined) return;
					name = value.trim();
				}

				if (!name) {
					ctx.ui.notify("Provider name cannot be empty.", "error");
					return;
				}
				if (/[\s/\\]/.test(name)) {
					ctx.ui.notify("Provider name must not contain spaces or slashes.", "error");
					return;
				}

				const builtins = getProviders() as unknown as string[];
				if (builtins.includes(name)) {
					ctx.ui.notify(`Cannot add "${name}": name collides with a built-in pi provider.`, "error");
					return;
				}

				const current = readConfig();
				if (current.providers[name]) {
					ctx.ui.notify(`Provider "${name}" already exists. Run /new-api remove ${name} first.`, "error");
					return;
				}

				const baseUrlRaw = await ctx.ui.input("Base URL", "https://ai.example.com");
				if (baseUrlRaw === undefined) return;
				const baseUrl = baseUrlRaw.trim().replace(/\/+$/, "");
				if (!baseUrl) {
					ctx.ui.notify("Base URL cannot be empty.", "error");
					return;
				}

				// Reachability is advisory: authenticated gateways may reject this probe, so setup still proceeds.
				try {
					const response = await fetchWithTimeout(`${baseUrl}/v1/models`, {
						signal: ctx.signal,
						timeoutMs: REACHABILITY_FETCH_TIMEOUT_MS,
					});
					if (!response.ok && response.status !== 401 && response.status !== 403) {
						ctx.ui.notify(
							`Warning: ${baseUrl} responded ${response.status} ${response.statusText}. Saving anyway.`,
							"warning",
						);
					}
				} catch (err) {
					ctx.ui.notify(
						`Warning: could not reach ${baseUrl} (${err instanceof Error ? err.message : String(err)}). Saving anyway.`,
						"warning",
					);
				}

				const entry: ProviderEntry = { baseUrl };
				await updateConfig((config) => {
					config.providers[name] = entry;
					return true;
				});
				registerNewProvider(pi, name, entry);
				state.registered.add(name);
				ctx.ui.notify(
					`Provider "${name}" added. Run /login ${name} to enter its API key; Pi will then discover its models.`,
					"info",
				);
				return;
			}

			if (action === "model") {
				const providerNames = Object.keys(readConfig().providers);
				if (providerNames.length === 0) {
					ctx.ui.notify("No New providers are configured. Run /new-api add <name> first.", "info");
					return;
				}

				let providerName: string | undefined;
				let modelInput = rest;
				const firstSpace = rest.search(/\s/);
				const firstWord = firstSpace < 0 ? rest : rest.slice(0, firstSpace);
				if (providerNames.includes(firstWord)) {
					providerName = firstWord;
					modelInput = firstSpace < 0 ? "" : rest.slice(firstSpace).trim();
				}
				if (!providerName && providerNames.length === 1) providerName = providerNames[0];
				if (!providerName) {
					const selected = await ctx.ui.select("Select provider to configure", providerNames);
					if (selected === undefined) return;
					providerName = selected;
				}
				if (!providerName) return;
				const targetProviderName = providerName;

				const provider = readConfig().providers[targetProviderName];
				if (!provider) {
					ctx.ui.notify(`Provider "${targetProviderName}" not found in config.`, "error");
					return;
				}
				if (!modelInput) {
					modelInput = (await ctx.ui.input(
						`Model IDs for "${targetProviderName}" (comma or newline separated; use "all" or "none")`,
						provider.modelAllowlist?.join(", ") ?? "all",
					)) ?? "";
					if (modelInput === "") return;
				}

				const normalizedInput = modelInput.trim().toLowerCase();
				const showAll = normalizedInput === "all" || normalizedInput === "*";
				const modelIds =
					showAll || normalizedInput === "none"
						? []
						: [...new Set(modelInput.split(/[\n,]/).map((modelId) => modelId.trim()).filter(Boolean))];
				const allowlist = normalizedInput === "none" ? [] : modelIds;
				let saved = false;
				await updateConfig((config) => {
					const currentProvider = config.providers[targetProviderName];
					if (!currentProvider) return false;
					if (showAll) delete currentProvider.modelAllowlist;
					else currentProvider.modelAllowlist = allowlist;
					saved = true;
					return true;
				});
				if (!saved) {
					ctx.ui.notify(`Provider "${targetProviderName}" was removed before its model list could be updated.`, "error");
					return;
				}

				ctx.ui.notify("Refreshing the model catalog...", "info");
				let refreshError: string | undefined;
				try {
					await ctx.modelRegistry.refresh();
				} catch (error) {
					refreshError = error instanceof Error ? error.message : String(error);
				}

				const visibleIds = new Set(
					ctx.modelRegistry.getAll().filter((model) => model.provider === targetProviderName).map((model) => model.id),
				);
				const missingIds = showAll ? [] : modelIds.filter((modelId) => !visibleIds.has(modelId));
				const warnings = [
					...(refreshError ? [`Model refresh failed: ${refreshError}`] : []),
					...(missingIds.length > 0
						? [`These IDs are not currently present in the provider catalog: ${missingIds.join(", ")}`]
						: []),
				];
				const selection = showAll ? "all discovered models" : `${allowlist.length} selected model(s)`;
				ctx.ui.notify(
					`Saved ${selection} for "${targetProviderName}". Available models are shown in /model.` +
						(warnings.length > 0 ? `\n\n${warnings.join("\n")}` : ""),
					warnings.length > 0 ? "warning" : "info",
				);
				return;
			}

			if (action === "remove") {
				const current = readConfig();
				const providerNames = Object.keys(current.providers);
				if (providerNames.length === 0) {
					ctx.ui.notify("No New providers are configured.", "info");
					return;
				}

				let name = rest;
				if (!name) {
					const selected = await ctx.ui.select("Select provider to remove", providerNames);
					if (selected === undefined) return;
					name = selected;
				}
				if (!current.providers[name]) {
					ctx.ui.notify(`Provider "${name}" not found in config.`, "error");
					return;
				}

				// Pi owns credentials, so provider removal can only warn about a separate /logout step.
				const status = ctx.modelRegistry.getProviderAuthStatus(name);
				const credentialNote = status.configured
					? `A Pi credential is still configured for "${name}". Run /logout ${name} to remove it — this command does not edit auth.json.\n\n`
					: "";
				const confirmed = await ctx.ui.confirm(
					`Remove provider "${name}"?`,
					`${credentialNote}This will unregister "${name}" and delete its config entry.`,
				);
				if (!confirmed) return;

				pi.unregisterProvider(name);
				await updateConfig((config) => {
					if (!config.providers[name]) return false;
					delete config.providers[name];
					return true;
				});
				state.registered.delete(name);
				ctx.ui.notify(
					status.configured
						? `Provider "${name}" removed. Run /logout ${name} to delete its stored credential.`
						: `Provider "${name}" removed.`,
					"info",
				);
				return;
			}

			if (action === "list") {
				const current = readConfig();
				const names = Object.keys(current.providers);
				if (names.length === 0) {
					ctx.ui.notify("No New providers configured. Run /new-api add <name> to add one.", "info");
					return;
				}

				const lines = names.map((name) => {
					const entry = current.providers[name];
					const status = ctx.modelRegistry.getProviderAuthStatus(name);
					const overrideCount = Object.keys(entry.modelApiOverrides ?? {}).length;
					const modelCount = entry.modelAllowlist?.length ?? "all";
					const stateLabel = state.registered.has(name) ? "active" : "inactive";
					return (
						`  ${name}  |  ${entry.baseUrl}  |  ` +
						`auth: ${status.configured ? "✓" : "✗"}  |  ` +
						`models: ${modelCount}  |  API overrides: ${overrideCount}  |  ${stateLabel}`
					);
				});
				ctx.ui.notify(`New providers (${names.length}):\n${lines.join("\n")}`, "info");
				return;
			}

			if (action === "generate") {
				const config = readConfig();
				const providerNames = Object.keys(config.providers);
				if (providerNames.length === 0) {
					ctx.ui.notify("No New providers are configured.", "info");
					return;
				}

				ctx.ui.notify("Reloading available New models before generating templates...", "info");
				let refreshError: string | undefined;
				try {
					await ctx.modelRegistry.refresh();
				} catch (error) {
					refreshError = error instanceof Error ? error.message : String(error);
				}

				const currentModels = ctx.modelRegistry.getAll();
				const generated = buildGeneratedModelsJson(providerNames, currentModels);
				const generatedPath = getGeneratedModelsPath();
				try {
					writeGeneratedModelsJson(generated, generatedPath);
				} catch (error) {
					ctx.ui.notify(
						`Could not write ${generatedPath}: ${error instanceof Error ? error.message : String(error)}`,
						"error",
					);
					return;
				}

				const modelsPath = join(getAgentDir(), "models.json");
				const generatedLink = terminalFileLink(generatedPath, ctx.mode === "tui");
				const modelsLink = terminalFileLink(modelsPath, ctx.mode === "tui");
				const count = Object.values(generated.providers).reduce(
					(total, provider) => total + Object.keys(provider.modelOverrides).length,
					0,
				);
				const providersWithoutModels = providerNames.filter(
					(name) => !currentModels.some((model) => model.provider === name),
				);
				const warnings = [
					...(refreshError ? [`Model reload failed: ${refreshError}`] : []),
					...(providersWithoutModels.length > 0
						? [
								`No discovered models were available for: ${providersWithoutModels.join(", ")}. ` +
									"Open /model to refresh discovery, then run /new-api generate again.",
							]
						: []),
				];
				const warning = warnings.length > 0 ? `\n\nWarnings:\n${warnings.map((item) => `  ${item}`).join("\n")}` : "";
				ctx.ui.notify(
					`Generated ${count} unknown-model override template${count === 1 ? "" : "s"}:\n${generatedLink}\n\n` +
						`Copy and merge the relevant provider entries from that file into Pi's models.json:\n${modelsLink}\n\n` +
						"Do not replace existing providers or modelOverrides entries when pasting; merge them by provider and model ID." +
						warning,
					warnings.length > 0 ? "warning" : "info",
				);
				return;
			}

			if (action === "recover") {
				try {
					const prompt = readFileSync(new URL("../prompts/recovery-instructions.md", import.meta.url), "utf-8")
						.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
						.trim();
					pi.sendUserMessage(prompt, { deliverAs: "followUp" });
				} catch (error) {
					ctx.ui.notify(
						`Could not load the config recovery instructions: ${error instanceof Error ? error.message : String(error)}`,
						"error",
					);
				}
				return;
			}

			ctx.ui.notify(
				"Usage: /new-api add <name> | remove [name] | list | model [provider] <model-id[,model-id...]> | generate | recover. " +
					"Use /new-api model with no IDs to edit the list, or /new-api model all to show every model.",
				"info",
			);
		},
	});
}
