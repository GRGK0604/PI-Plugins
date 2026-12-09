/** Shared contracts for configuration and discovery payloads. */

export type { NewConfig, NewModelApi, ProviderEntry } from "./config-schema.ts";

export interface NewModelEntry {
	/** Model ID, e.g. "claude-opus-4-7". */
	id: string;
	/** Endpoint types the gateway serves for each model, e.g. ["anthropic", "openai"]. */
	supportedEndpointTypes: string[];
}

export interface Ratios {
	modelRatios: Record<string, number>;
	completionRatios: Record<string, number>;
	cacheRatios: Record<string, number>;
	createCacheRatios: Record<string, number>;
}

export const EMPTY_RATIOS: Ratios = {
	modelRatios: {},
	completionRatios: {},
	cacheRatios: {},
	createCacheRatios: {},
};
