/** Reads, normalizes, and atomically updates extension-owned provider configuration. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { deserializeVersionedConfig } from "./config-schema.ts";
import { CONFIG_FILENAME, CONFIG_SCHEMA_VERSION } from "./constants.ts";
import { migrateConfig, resetInvalidConfig } from "./migration.ts";
import type { NewConfig } from "./types.ts";

function getConfigPath(): string {
	return join(getAgentDir(), "extension-settings", CONFIG_FILENAME);
}

/** Read the canonical configuration after migrations and validate its current schema. */
export function readConfig(): NewConfig {
	// Resolve legacy path and schema versions before interpreting the current config shape.
	const configPath = migrateConfig(getConfigPath());
	const empty: NewConfig = { version: CONFIG_SCHEMA_VERSION, providers: {}, settings: {} };

	if (!existsSync(configPath)) return empty;

	let raw: string;
	try {
		raw = readFileSync(configPath, "utf-8");
	} catch (err) {
		console.warn(`New: could not read config: ${err instanceof Error ? err.message : String(err)}`);
		return empty;
	}

	try {
		const parsed = deserializeVersionedConfig(raw);
		if (parsed.kind !== "v1") {
			throw new Error(`expected config schema v${CONFIG_SCHEMA_VERSION}, received schema v${parsed.schemaVersion}`);
		}
		return parsed.data;
	} catch (error) {
		resetInvalidConfig(configPath, error);
		return empty;
	}
}

/** Write configuration through a temporary file so readers never see a partial JSON document. */
function writeConfigAtomic(config: NewConfig): void {
	const configPath = getConfigPath();
	const dir = dirname(configPath);
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`;
	writeFileSync(tmpPath, JSON.stringify(config, null, 2), "utf-8");
	renameSync(tmpPath, configPath);
}

let configWriteQueue: Promise<void> = Promise.resolve();

/** Serialize read-modify-write operations so concurrent provider refreshes cannot clobber entries. */
export function updateConfig(mutator: (config: NewConfig) => boolean): Promise<void> {
	const run = configWriteQueue.then(async () => {
		const config = readConfig();
		if (mutator(config)) writeConfigAtomic(config);
	});
	configWriteQueue = run.catch(() => {});
	return run;
}
