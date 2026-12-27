# Agent Note: Rebrand rule gaps and provider-neutral SDK defaults

Status: implemented

## Problem

The fork regenerates its rebrand from [rebrand/rules.json](../../../../rebrand/rules.json) on top of each upstream snapshot, and `rebrand.py --verify` is the gate that proves no upstream product name survives. Measured on `sec/audit-2026-12` at `b7e00a5a28`, the gate reported 17 survivors, and it missed several hundred more because no rule matched their form. The missed forms were `Dsh` as an inner camelCase segment (`resolveDshHome`, 121 lines), `dsh` next to an underscore (`__dsh_main__`, `$dsh_e2b_env`, `plugin_dsh_base_*`, 266 lines), a trailing `-dsh` (`project-dsh`, `user-dsh`), the Rollup virtual id `'\0dsh-css:'` (the `0` of the escape counts as a word character for the module-prefix lookbehind), the GitHub owner `deepseek-ai/` without the npm `@`, the bare `@deepseek-ai` scope in prose and in split Python path segments, and the `DeepSeekHarness` SDK class names. `--verify` read file contents only, so `python/sdk/src/deepseek_harness/` and `python/sdk-runtime/src/deepseek_harness_runtime/` kept their upstream names while every import already said `agentbrain_harness`: the Python SDK could not be imported.

Separately, the TypeScript SDK client, the SDK subagent backend, the SDK server and the Python SDK defaulted to `deepseek-official` / `deepseek-v4-flash`, while the base bundle had already moved to the provider-neutral `default` route.

## Decision

Every missed form is a rule in `rules.json`, with upstream examples and vendor survivors pinned by `rebrand/test_rules.py`. `path_renames` also covers a trailing `dsh` (the `.dsh` directory), `deepseek_harness` and `deepseek-harness`. `--verify` fails on path names as well as contents.

A line containing `rebrand:keep` is preserved by `--apply` and passes `--verify`. It marks the deliberate survivors: deprecated aliases for names that `0.1.0-rc.12` published (`resolveDshHome`, `defaultDshHome`, `DeepSeekHarness`, `DeepSeekHarnessOptions`, the Python `DeepSeekHarness` / `DeepSeekHarnessConfig`) and the read-compat map for the skill sources `project-dsh` / `user-dsh`. The skill service maps those two values to `project-abh` / `user-abh` on every summary and loaded definition, so a provider built against upstream keeps working.

The SDK class is `AgentBrainHarness`, following the fork's `AgentBrain*` identifier casing. SDK defaults are `provider: 'default'` and `model: $ABH_LLM_MODEL` (else `gpt-5`), the base bundle's values. For an unowned `default` route the SDK server mounts `llm-pi-ai` with the base bundle's `default` profile (OpenAI-compatible, `ABH_LLM_BASE_URL` / `ABH_LLM_API_KEY`, the handshake's model). It keeps the `llm-deepseek` fallback for an explicit `deepseek-official`. When the composition already mounts `llm-pi-ai` without a `default` route, initialization fails with a message naming the missing route, because a second pi-ai instance would collide on the configurable-provider directory. The bundled Python runtime config mounts no model adapter. Python `base_url` / `api_key` set `ABH_LLM_*`, or `DEEPSEEK_*` when the route is `deepseek-official`.

## Alternatives considered

**Hand-edit the leftovers without new rules.** This loses the fix at the next upstream sync, because the sweep regenerates from upstream. The fork policy is that a mechanical rename is decided once, in the rules.

**Compat aliases in separate files excluded through `skip_paths`.** This keeps lines free of markers, but the Python `__all__` entries and the skill read-compat map live inside files that must still be swept. A line marker works in every file and `git grep rebrand:keep` lists every survivor.

**No compat aliases, under the pre-release stance.** `0.1.0-rc.12` shipped `@agentbrain-harness/sdk-client` and `@agentbrain-harness/home-paths` with the old names, so a removal without a deprecation release would break published consumers.

**Keep `llm-deepseek` preloaded in the Python runtime config.** A preloaded vendor adapter is the same vendor steering the base bundle removed. The server fallback still serves `deepseek-official` when a caller asks for it.

## Consequences

`rebrand.py --verify` reports 0 survivors and 0 path names. The Python SDK imports again, and its wheel contains `agentbrain_harness/`. Model-visible reserved names changed (`__abh_main__`, `__abh_program__`, `__abh_persistent_bash_status`). Recorded sessions that contain the old names are not rewritten. The sweep rewrote `apps/cli/composition.md` and the tool-cordis API catalog in place, together with the generator inputs that produce them. Code that calls the SDK with no provider now needs `ABH_LLM_API_KEY` instead of `DEEPSEEK_API_KEY`. The deprecated aliases are fork patch-series content that a later release removes.

## Follow-ups (owner, 2026-12-08)

- Remove the deprecated aliases (`DeepSeekHarness`, `DeepSeekHarnessOptions`, `DeepSeekHarnessConfig`, `resolveDshHome`, `defaultDshHome`, the `project-dsh`/`user-dsh` read mapping) at the first stable release.
- Make the SDK server's default-route settings configurable from `cordis.yml` instead of mirroring the base bundle in code.
- `LICENSE` keeps the upstream MIT notice, as MIT requires; the fork's own copyright line sits below it.
