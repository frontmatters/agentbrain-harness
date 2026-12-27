# Agent Note: provider connection stoplight on the Models page

Status: implemented

## Problem

The Models page row dot reported only whether a stored credential existed: green for a configured key, red for a missing one. A route whose key resolves but whose endpoint is unreachable — a stopped local server, a wrong base URL, a gateway that is down — still read green, so the light claimed "configured" while the provider could not answer a request. The user asked for a traffic light where green means the provider is actually reachable, applied wherever a row already shows status.

## Decision

The dot becomes a live traffic light over an endpoint probe rather than a credential-presence flag. After each load the store interrogates every usable route through the existing `llm.discoverModels({ settingsNs, provider })` wire call — the same interrogation the provider editor uses to list models — and records the outcome on the row. Each `ProviderRow` carries a `connection` state that moves `unknown` → `checking` → `connected` | `error`; a per-load `generation` counter guards the write so a superseded load's late probe never overwrites newer reachability.

`ModelsSection` maps that state to three dot classes: a missing key stays red before any probe runs, then reachability decides — green (`credentialDotConfigured`) when the endpoint answers, amber (`credentialDotChecking`, a new `--ab-web-alias-state-warn-primary` token) while it is still being interrogated, red (`credentialDotMissing`) when the probe fails. The accessible label follows the same split (`connectionOk` / `connectionChecking` / `connectionError`, plus the existing `credentialMissing` for a genuinely absent key), in `en` and `nl`.

The light stays scoped to routes that name a credential reference (`apiKeyEnv`). Native and ambient-auth routes — which authenticate through their own path and carried no dot before — remain unmarked, so the light appears only where reachability is a question the route owes an answer to. The probe fires only for `providerUsable` rows, so an unconfigured route spends no interrogation.

Each keyed row also carries a "Test connection" button that re-probes on demand, so a backend that just came up flips the dot without reloading the page. The button and the load-time sweep share one `probeOne` helper; the manual retest runs on the current generation, so a load in flight still supersedes it.

## Consequences

Every Models-page open now interrogates each usable keyed endpoint once, so a page with several configured providers issues that many `discoverModels` calls on load, each row passing through amber before it settles; unconfigured and native routes still cost no probe. A green dot now promises reachability rather than a stored key, so a keyed provider whose backend is down reads red where it previously read green — the intended correction, but a changed meaning for anyone who read the old dot as "configured". The surface gains one design token (`--ab-web-alias-state-warn-primary`) and three copy keys (`connectionOk`, `connectionChecking`, `connectionError`) in `en` and `nl`. The provider-form test mount helper now clears the mount-time probe from its shared `discoverModels` mock so each case reads only the interrogation it triggers; callers that assert the first probe rely on that clear.

## Alternatives considered

**Keep credential-presence only (green = key stored).** Rejected: that is exactly the lie the change removes. A stored key says nothing about whether the endpoint answers, and the user's own LiteLLM route made the gap concrete — a valid key against a backend that is up only when swapped in.

**An explicit "test connection" button instead of auto-probe.** Rejected at the user's direction: a traffic light should show live status when the page opens, not hide it behind a click. Auto-probe on load, amber while in flight, was the chosen trade despite interrogating each usable endpoint on every open.

**Mark every provider, including native and ambient-auth routes.** Prototyped (the dot rendered on all rows) and rejected: native routes had no dot by design, and a reachability light there asks a question they do not owe — it also broke the standing "leaves native or unavailable state unmarked" contract. Scoping to keyed routes keeps the light meaningful and the existing contract intact.
