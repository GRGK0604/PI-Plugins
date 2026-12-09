# AGENTS.md

`pi-provider-new` is a [pi](https://github.com/earendil-works/pi) coding-agent extension that exposes self-hosted [New](https://github.com/QuantumNous/new-api-api) gateways as pi model providers. It targets **pi SDK v0.84.0+** (`@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent`).

`index.ts` is the single Pi entry point and exports only the extension factory. Implementation modules live under `src/`. There is no build step — pi loads the `.ts` entry directly (`package.json` → `pi.extensions`).

## Commands

```bash
pnpm run typecheck  # tsc --noEmit (checks index.ts and src/)
```

Interactive smoke test against the source checkout (needs a TTY; will hang in non-interactive shells):

```bash
../../pi-src/pi-test.sh -e ./index.ts
```

Node's strip-only TS loader powers pi's direct `.ts` loading: **no TS-only runtime syntax** (no `enum`, no parameter properties, no decorators). Keep types erasable.

## Hard constraints (v0.84.0 contract)

- **Pi owns credentials.** Never read/write `auth.json`, never touch the removed `modelRegistry.authStorage`. Users enter keys via `/login <name>` and remove them via `/logout <name>`.
- **Providers register once with `models: []` + `refreshModels(context)`.** The empty catalog is intentional — it makes the provider selectable in `/login` before any model is discovered, which bootstraps credential entry. Do not re-`registerProvider` per discovery.
- **Discovery is Pi-driven.** `/model` background refresh and `pi update --models` call `refreshModels(context)`. Honor `context.allowNetwork`, `context.force`, `context.signal`, `context.credential`, restore from `context.stored`, and persist through generation-checked `context.publish()`.
- Never copy the API key into provider config, logs, notifications, model definitions, or the model store.

## Implementation map (`src/`)

Data flow: **config + Pi credential → discover → enrich → route API → build model configs → register/persist.**

- **`config-schema.ts`**: defines strict TypeBox schemas for config versions `0` and `1`, exports their inferred TypeScript types, and selects the schema solely from the declared `version` field during JSON deserialization. Validation errors identify full field paths.
- **`config.ts`** (`readConfig`/`updateConfig`): stores configuration at `<agentDir>/extension-settings/provider-new.json` as `{ version, providers: { <name>: { baseUrl, modelAllowlist?, modelApiOverrides? } }, settings }`. `updateConfig` is a serialized read-modify-write (module-level promise queue) with atomic temp-file+rename, so concurrent provider setup operations never clobber each other's entries. Invalid config is moved to a timestamped `.json.bak` and reset.
- **`migration.ts`**: owns legacy configuration compatibility. It archives `<agentDir>/extensions/provider-new.json`, upgrades TypeBox schema `0` files to schema `1`, and directs users to `/new-api recover` whenever it creates a backup.
- **`prompts/recovery-instructions.md`**: instructions sent by `/new-api recover` to guide reconciliation of valid, legacy, or malformed config backups into the canonical extension config, merge `models-generated.json` templates into Pi's `models.json`, and preserve existing values; backup deletion requires explicit user confirmation before `/reload`.
- **`http.ts`** (`fetchWithTimeout`): combines a local timeout with `context.signal` via `AbortSignal.any`; throws a `NewError` tagged `aborted | timeout | auth | http | payload | network`.
- **`models.ts`** (pure, exported logic): parses `/v1/models` and ratio configuration, enriches models from Pi's built-in catalog, applies regex `modelApiOverrides`, computes costs, and builds provider model configs. Metadata and compatibility overrides belong to Pi's `models.json`.
- **`generated-models.ts`**: builds unknown-model `modelOverrides` templates and atomically writes `<agentDir>/models-generated.json`; it never edits Pi's user-owned `models.json`.
- **`discovery.ts`**: fetches ratio config (best-effort) + `/v1/models` (required), reads the API key from `context.credential`, calls `buildProviderModels`, and implements `context.stored` cache fallback plus generation-checked persistence through `context.publish()`.
- **`provider.ts`**: registers configured New providers with `models: []` and dynamic `refreshModels` callbacks.
- **`commands.ts`**: registers provider management, model allowlist, and metadata generation commands.
- **`extension.ts`**: composition root for startup provider registration, onboarding, and commands.
- **`index.ts`**: stable Pi entry point that exports only the extension factory. Keep `package.json` → `pi.extensions` pointed at `./index.ts` so internal `src/` paths do not change the startup display label.

## Commands (user-facing)

- `/new-api add [name]` — prompt for a name and base URL, persist config, register live, and tell the user to run `/login`. Only a best-effort unauthenticated reachability check; auth verification happens later in `refreshModels`.
- `/new-api remove [name]` — unregister and delete a config entry. Warns to run `/logout` first because Pi exposes no extension-safe credential deletion. Never edits `auth.json`.
- `/new-api list` — uses `ctx.modelRegistry.getProviderAuthStatus(name).configured`; never prints secrets.
- `/new-api model [provider] <model-id[,model-id...]>` — sets exact IDs in `modelAllowlist`, refreshes the catalog, and controls which provider models appear in `/model`.
- `/new-api generate` — reloads available catalogs and writes unknown-model metadata templates to `<agentDir>/models-generated.json`; users manually merge relevant entries into Pi's `models.json`.
- `/new-api recover` — sends the guided recovery instructions from `prompts/recovery-instructions.md` to the agent.

## Conventions

- Use pnpm for all package operations, including dependency management, scripts, versioning, packing, and publishing; do not use npm for release operations.
- Tabs for indentation; TypeBox is the only direct runtime dependency beyond the two pi peer packages + Node built-ins.
- Extract pure, deterministic logic as exported functions and unit-test it; keep I/O (fetch, fs, Pi APIs) thin.
- Keep `package.json` `version` and the top `CHANGELOG.md` entry in sync; update `README.md` when user-facing behavior changes.
- Bump versions only with `pnpm version <version> --sign-git-tag` (commits the bump and creates the signed `v<version>` tag).
