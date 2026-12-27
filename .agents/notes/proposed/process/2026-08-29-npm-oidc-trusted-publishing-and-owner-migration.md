# Agent Note: OIDC trusted publishing and npm owner migration

Status: proposed

## Problem

The `Release (abh)` workflow authenticates to npm with a long-lived automation token stored as the GitHub `NPM_TOKEN` secret. npm is deprecating tokens that bypass 2FA: account changes are restricted from August 2026 and direct token publishing from January 2027. A stored publish token for 234 packages is both the deprecation's target and a broad standing credential.

Separately, both npm organizations that carry the project — `agentbrain-harness` (the published scope, 234 packages) and `frontmatters` — have a single personal user account as their only owner. The owner intends to retire that personal account. An npm org can only hold user accounts as owners, never another org, so retiring the personal account requires a replacement user owner, not a move of one org under the other. The `@agentbrain-harness` scope stays; renaming 234 packages to `@frontmatters/*` is out of scope.

## Proposal

Move release publication to npm OIDC trusted publishing, and replace the personal account as org owner with a new npm user, in phases.

**CI over OIDC (repo scaffolding shipped in this change).** The `publish` job gains `id-token: write`, installs `npm@latest` (OIDC needs npm >= 11.5.1), and drops `NODE_AUTH_TOKEN`. `release:publish` already shells out to `npm publish <tarball>`, which performs the OIDC token exchange when a matching trusted-publisher config exists. Publishing over OIDC from a public repo also attaches provenance with no extra flag.

**Per-package trust config.** Trusted publishing is configured per package, not org-wide, but `npm trust` (npm v11, bulk GA February 2026) makes it scriptable. [`scripts/release/trust-github.sh`](../../../../scripts/release/trust-github.sh) reads the scope's published packages from `npm access list packages` and runs `npm trust github <pkg> --file release.yml --repo frontmatters/agentbrain-harness --env npm-publish --yes` for each. The config pins three claims the workflow's OIDC token must match — repository, workflow filename, and the `npm-publish` environment — so no other repo, workflow, or environment can publish. npm requires account-level 2FA on the trust writes; the script accepts `TRUST_OTP` and relies on npm's post-first-code auth window, and is idempotent for re-runs.

**Owner migration (phased, mostly external).** A new npm user is created with account-level 2FA, added as owner of both orgs, and the personal account is removed only after OIDC publishing is proven green. The GitHub `NPM_TOKEN` secret and the local personal publish-token secret are then removed. The trust configs are package-level and survive the owner change.

## Alternatives considered

**Keep the automation token.** Simplest today, but it is exactly what the 2FA-bypass deprecation restricts, and it leaves a broad standing publish credential in GitHub secrets. Rejected as the strategic default; OIDC removes the stored credential entirely.

**Rename the scope to `@frontmatters/*`.** Would fold the packages into the `frontmatters` org's scope, but it renames all 234 published package names, breaks every consumer's import, and discards the correct product name. The scope `@agentbrain-harness` is already an org and already the product name.

**Nest `agentbrain-harness` under the `frontmatters` org.** npm has no org-under-org model; an org owner must be a user. Not expressible.

**Configure trusted publishers by hand in the web UI.** The documented path, but per-package by hand across 234 packages is unworkable and error-prone. `npm trust` in a loop is the supported bulk mechanism.

## Acceptance criteria

- The `publish` job carries `id-token: write`, runs `npm@latest`, and passes no `NODE_AUTH_TOKEN`.
- `trust-github.sh` configures every published `@agentbrain-harness` package with the repo/workflow/environment trust triple.
- A dispatched `Release (abh)` run with `publish: true` publishes with no npm token present, and the published versions carry provenance.
- The new npm user owns both orgs; the personal account is removed; the `NPM_TOKEN` GitHub secret is deleted.

## Risks

- **npm version drift in CI.** OIDC needs npm >= 11.5.1; the workflow force-installs `npm@latest` to avoid a silent fall-back to a token that is no longer supplied.
- **2FA window during the bulk trust run.** If npm does not carry the first accepted OTP across all 234 calls, later calls fail on 2FA; the script reports failures and is safe to re-run with a fresh `TRUST_OTP`.
- **New-package gap.** A package published for the first time has no trust config yet and would fail an OIDC publish; the release checklist calls for re-running the script when the publish set grows.
- **Removing the personal account too early.** Done only after a green OIDC publish, with the personal account retained as a fallback owner until then.
