/** Detects, archives, and migrates extension configuration paths and schema versions. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	deserializeVersionedConfig,
	detectConfigSchemaVersion,
	type ParsedConfig,
} from "./config-schema.ts";
import { CONFIG_FILENAME, CONFIG_SCHEMA_VERSION } from "./constants.ts";
import type { NewConfig, ProviderEntry } from "./types.ts";

function getLegacyConfigPath(): string {
	return join(getAgentDir(), "extensions", CONFIG_FILENAME);
}

function parseConfig(path: string): ParsedConfig {
	return deserializeVersionedConfig(readFileSync(path, "utf-8"));
}

function formatBackupTimestamp(date: Date): string {
	const part = (value: number) => String(value).padStart(2, "0");
	return (
		part(date.getFullYear() % 100) +
		part(date.getMonth() + 1) +
		part(date.getDate()) +
		"-" +
		part(date.getHours()) +
		part(date.getMinutes()) +
		part(date.getSeconds())
	);
}

function nextBackupPath(configPath: string): string {
	const stem = CONFIG_FILENAME.endsWith(".json") ? CONFIG_FILENAME.slice(0, -5) : CONFIG_FILENAME;
	const timestamp = new Date();
	let backupPath: string;
	do {
		backupPath = join(dirname(configPath), `${stem}.${formatBackupTimestamp(timestamp)}.json.bak`);
		timestamp.setSeconds(timestamp.getSeconds() + 1);
	} while (existsSync(backupPath));
	return backupPath;
}

function archiveConfig(sourcePath: string, configPath: string): string {
	const dir = dirname(configPath);
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	const backupPath = nextBackupPath(configPath);
	renameSync(sourcePath, backupPath);
	return backupPath;
}

function writeConfigAt(configPath: string, config: unknown): void {
	const dir = dirname(configPath);
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`;
	writeFileSync(tmpPath, JSON.stringify(config, null, 2), "utf-8");
	renameSync(tmpPath, configPath);
}

function emptyConfig(): NewConfig {
	return { version: CONFIG_SCHEMA_VERSION, providers: {}, settings: {} };
}

function migrateCandidate(candidate: ParsedConfig): NewConfig {
	if (candidate.kind === "v1") return candidate.data;
	if (candidate.kind !== "v0") {
		throw new Error(`cannot migrate future config schema v${candidate.schemaVersion}`);
	}

	const providers: Record<string, ProviderEntry> = {};
	for (const [name, entry] of Object.entries(candidate.data.providers)) {
		providers[name] = {
			baseUrl: entry.baseUrl,
			...(entry.modelApiOverrides === undefined ? {} : { modelApiOverrides: entry.modelApiOverrides }),
		};
	}
	return {
		version: CONFIG_SCHEMA_VERSION,
		providers,
		settings: {
			onboardingWarnCountdown: candidate.data.settings?.onboardingWarnCountdown,
		},
	};
}

function configRecoveryGuidance(): string {
	return " Run /new-api recover to recover settings from config backups.";
}

/** Archive an invalid config and replace it with a valid empty canonical config. */
export function resetInvalidConfig(configPath: string, reason?: unknown): void {
	const detail = reason instanceof Error ? `: ${reason.message}` : reason === undefined ? "" : `: ${String(reason)}`;
	try {
		const backupPath = existsSync(configPath) ? archiveConfig(configPath, configPath) : undefined;
		writeConfigAt(configPath, emptyConfig());
		console.warn(
			`New: config at ${configPath} is invalid${detail}.` +
				(backupPath ? ` Moved it to ${backupPath}` : "") +
				" and created an empty config." +
				(backupPath ? configRecoveryGuidance() : ""),
		);
	} catch (error) {
		console.warn(
			`New: could not archive and reset invalid config at ${configPath}: ` +
				`${error instanceof Error ? error.message : String(error)}.`,
		);
	}
}

function archiveLegacyPath(legacyPath: string, configPath: string): void {
	let candidate: ParsedConfig | undefined;
	let parseError: unknown;
	try {
		candidate = parseConfig(legacyPath);
	} catch (error) {
		parseError = error;
	}

	const backupPath = archiveConfig(legacyPath, configPath);
	if (existsSync(configPath)) {
		console.warn(
			`New: moved legacy config from ${legacyPath} to ${backupPath}; ` +
				`the existing config at ${configPath} remains authoritative.` +
				configRecoveryGuidance(),
		);
		return;
	}

	if (!candidate) {
		writeConfigAt(configPath, emptyConfig());
		console.warn(
			`New: legacy config at ${legacyPath} is invalid` +
				`${parseError instanceof Error ? `: ${parseError.message}` : ""}. ` +
				`Moved it to ${backupPath} and created an empty config at ${configPath}.` +
				configRecoveryGuidance(),
		);
		return;
	}

	if (candidate.schemaVersion > CONFIG_SCHEMA_VERSION) {
		throw new Error(
			`New: legacy config schema version ${candidate.schemaVersion} was moved to ${backupPath} and is newer ` +
				`than supported version ${CONFIG_SCHEMA_VERSION}. Upgrade the extension before migrating it.` +
				configRecoveryGuidance(),
		);
	}

	writeConfigAt(configPath, migrateCandidate(candidate));
	console.warn(
		`New: moved legacy config from ${legacyPath} to ${backupPath} and migrated it to ${configPath}.` +
			configRecoveryGuidance(),
	);
}

/** Apply path and schema migrations, then return the canonical config path. */
export function migrateConfig(configPath: string): string {
	const legacyPath = getLegacyConfigPath();
	if (existsSync(legacyPath)) archiveLegacyPath(legacyPath, configPath);
	if (!existsSync(configPath)) return configPath;

	let candidate: ParsedConfig;
	try {
		candidate = parseConfig(configPath);
	} catch (error) {
		resetInvalidConfig(configPath, error);
		return configPath;
	}

	if (candidate.schemaVersion > CONFIG_SCHEMA_VERSION) {
		throw new Error(
			`New: config schema version ${candidate.schemaVersion} at ${configPath} is newer than supported ` +
				`version ${CONFIG_SCHEMA_VERSION}. Upgrade the extension before editing this configuration.`,
		);
	}

	if (candidate.schemaVersion < CONFIG_SCHEMA_VERSION) {
		const backupPath = archiveConfig(configPath, configPath);
		writeConfigAt(configPath, migrateCandidate(candidate));
		console.warn(
			`New: moved schema ${candidate.schemaVersion} config to ${backupPath} and migrated ${configPath} ` +
				`to schema ${CONFIG_SCHEMA_VERSION}.` +
				configRecoveryGuidance(),
		);
	}

	return configPath;
}
