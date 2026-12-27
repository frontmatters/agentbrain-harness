# Agent Note: How dependency advisories are fixed or accepted

Status: implemented

## Problem

`pnpm audit --prod` on the 0.1.1 development line reported 136 advisories (3 critical, 62 high). The audit fixes of 2026-12-05 and 2026-12-09 had reduced that to 38 on `main`, but 38 remained: vite 8.0.16 (critical, dev-server remote code execution) and parse5 through `vitest` in the published test kits `acp-snapshot` and `client-test-runtime`, tar 7 (21 high) and glob 11 through `e2b`, katex 0.16 in `client-ui-primitives`, and semver. The `.trivyignore` accepted tar 7 and vite 8 because no fix in a compatible range existed on 2026-12-09; by 2026-12-27 both reasons had stopped being true. Development-only installs carried 33 more.

## Decision

An advisory is handled in this order, and the first step that clears it wins:

1. Upgrade the parent that pins the vulnerable range. `e2b` 2.68.0 requires `tar ^8.1.4`, `glob ^14.0.8` and `undici ^8.14.1` itself, so raising the exact `e2b` pin cleared 24 advisories without an override.
2. Refresh within the declared ranges (`pnpm update -r --depth Infinity <pkg>`), and raise a direct dependency's own minimum so consumers get the fix too (`vitest ^4.1.12`, `katex ^0.18.11`).
3. Declare an auto-installed peer explicitly where pnpm will not move it. pnpm does not update an auto-installed peer, and `vitest` declares `vite` as both dependency and peer, so `vite ^8.4.6` is a `devDependency` next to `vitest` in the root and both kits. A devDependency does not reach consumers; `vitest`'s own `vite` range already gives fresh installs 8.4.x.
4. Add a security floor under `overrides` in `pnpm-workspace.yaml` only when a parent pins the range and the override cannot change another consumer's resolution. Prefer a parent-scoped key (`'micromark-extension-math>katex'`). A range-keyed `vite` override is not used: it also rewrites `vitest`'s peer range and breaks `apps/web`'s vite 6.
5. Accept, with the reason and date next to the id, when no compatible fix exists: in `.trivyignore` for what `security.yml`'s Trivy step reports (production, HIGH and CRITICAL with a fix), and in `auditConfig.ignoreGhsas` for what only `pnpm audit` reports. Remove an entry when its reason stops being true.

A fix that changes user-visible output follows the normal rules for that surface. KaTeX 0.18 prefixes its internal classes (`base`, `strut`, `sizing`), so the two math DOM-parity fixtures in `client-ui-primitives` were updated for exactly those renames, checked by the web math e2e and by screenshots at 1280 and 390 px in light and dark.

After this round `pnpm audit --prod` reports 0. `pnpm audit` reports 14, all accepted: vite 5 and esbuild 0.21 through `vitepress` 1.6.4 (website), glob 13 and minimatch 10 through `@modelcontextprotocol/server-filesystem` (the `mcp-client` e2e fixture), and katex 0.16 through `mermaid` (doc gates and website build).

## Alternatives considered

- **`auditConfig.ignoreGhsas` for production advisories.** Rejected: pnpm matches by advisory id across all paths, so an accepted id would also hide a production copy. Production acceptances go in `.trivyignore`, which only the production Trivy scan reads; the maintainer's OSV check (outside this repository) reads the production closure of `pnpm-lock.yaml` and ignores both lists.
- **Moving `vitest` in the test kits to `peerDependencies`.** It would take vite out of the kits' production closure entirely, but it changes the install contract of two published packages; deferred to a release that can carry that change.
- **katex 0.19.** Younger than `minimumReleaseAge` on 2026-12-27; 0.18.11 carries the fix.
- **An override to tar 8 under e2b 2.29.1.** Unnecessary once e2b itself moved to tar 8, and an untested major below a pinned parent.

## Consequences

- The proposed [supply-chain checks](../../proposed/process/2026-06-11-supply-chain-and-vendor-drift.md) item 2 (advisory monitoring on the lockfile) is covered by `security.yml`'s nightly Trivy run for production; `pnpm audit` remains a manual check.
- Each `auditConfig.ignoreGhsas` block names the parent and the version that would clear it (vitepress 2.0, a `server-filesystem` release on glob 14, a `mermaid` release on katex 0.18).
- The `e2b` composition e2e needs `E2B_API_KEY`; the 2.68.0 upgrade is verified by type checks of `fs-e2b` and `subprocess-e2b` and the unit specs, not against the live service.
