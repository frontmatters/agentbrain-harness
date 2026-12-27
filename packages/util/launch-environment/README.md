# abh-launch-environment

This run's environment as one immutable snapshot that remembers **which layer supplied each value**. Consumers resolve user-facing values against it instead of `process.env`, because the layers are not equally trusted and a flattened view cannot tell them apart.

| Layer | Source id | What it is |
|---|---|---|
| Inherited process environment | `process` | What the launching shell, CI job, or container passed in — this run's explicit intent |
| `<invocation cwd>/.env` | `project-env` | The project the harness was launched in, which the product trusts to configure its own agent, except for model providers (below) |
| `$ABH_HOME/.env` | `user-env` | The user's own machine-level defaults |

Values do also reach `process.env` — a user's `--config` tree and third-party libraries read it — but that flattened view is not the authority for anything the harness resolves.

## Resolving

`get(name)` searches every layer, most trusted first. `getFrom(name, sources)` searches only the named layers without changing that trust order.

**Omitting a layer is a refusal, not a demotion** — a caller that must never accept a layer leaves it out of the list, so no future reordering can let it back in. The provider adapters name all three, because the product trusts the project it runs in; the mechanism exists for the decisions where that is not true.

Names match the way the platform matches them: exactly on POSIX, case-insensitively on Windows. A case-sensitive lookup there would rank the wrong layer — a shell's `deepseek_api_key` and a project `.env`'s `DEEPSEEK_API_KEY` are one variable to the OS, and treating them as two would let the project win.

```ts
import type { Context } from '@agentbrain-harness/cordis'
import { launchEnvironmentOf } from '@agentbrain-harness/launch-environment'

declare const ctx: Context
const endpoint = launchEnvironmentOf(ctx).get('DEEPSEEK_BASE_URL')?.value
```

`launchEnvironmentOf(ctx)` returns the launcher's snapshot when the product CLI booted the tree, and otherwise the inherited environment as the only layer. That fallback does not weaken the rules: an SDK host or a bare `cordis.yml` discovered no files, so everything it has really is the environment it was launched with.

## Provider configuration and child processes

Two rules share one provider list, and they differ on purpose: a destination is dangerous where a project sets it, not where a child reads it.

`isProviderEnvName(name)` is the launcher's rule. It covers provider credentials (`*_API_KEY`, the token names pi-ai's registry declares, `*_CUSTOM_HEADERS`) and destinations (`*_BASE_URL`, `*_ENDPOINT`, `*_OAUTH_HOST`, `*_CALLBACK_HOST`, `AWS_ENDPOINT_URL*`, the AWS config and credentials files, `AZURE_OPENAI_RESOURCE_NAME`).

The invoking directory's `.env` may not set any of them: the launcher skips those entries, neither applying nor snapshotting them, and prints one warning naming them. A repository you run `abh` in must not choose where your stored token or API key is sent; put such settings in the inherited environment, `$ABH_HOME/.env`, or Settings.

`isScrubbedChildEnvEntry(name, value)` is the spawners' rule, applied by `scrubbedParentEnv()`. It withholds what carries a secret: `ABH_*` names, provider credentials, credential-shaped names and any value with a password in a URL.

Plain destinations such as `OTEL_EXPORTER_OTLP_ENDPOINT`, `AWS_ENDPOINT_URL=http://localhost:4566` or `AWS_CONFIG_FILE` still reach the child; credential-file pointers (`AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONTAINER_CREDENTIALS_*_URI`) do not.

Credential-shaped names (`SENSITIVE_ENV_PATTERN`) are words separated by any non-alphanumeric character, with an optional trailing number. `PASSWORD`, `SECRET`, `TOKEN`, `APIKEY` and similar also match at the end of a concatenation (`GITHUBTOKEN`, `DBPASSWORD`); `KEY`, `PASS`, `AUTH`, `CRED(ENTIALS)`, `COOKIE`, `PAT` and `PWD` only as whole words. `GIT_AUTHOR_NAME`, `GIT_ASKPASS`, `KEYBOARD` and `TOKENIZERS_PARALLELISM` survive.

`PATH`, `HOME`, `LANG`, `LC_*`, `TERM`, `TMPDIR`, `USER`, `SHELL`, `PWD`, `OLDPWD` and `SSH_AUTH_SOCK` always survive. [`abh-subprocess`](../../subprocess/subprocess/README.md) re-exports the scrub for spawners, and the E2B sandbox applies the same rule to its remote environment.

The `abh-llm-pi-ai` drift test scans pi-ai and the SDK clients it constructs, and fails when one reads a destination-, header- or config-shaped name the launcher rule does not classify.

## Known Limitations and Deferred Work

- **Proxies with credentials do not reach children** — a proxy URL with an embedded password (`HTTPS_PROXY=http://user:pass@proxy`) is a credential-bearing value, so the agent's shell and other children do not inherit it. Behind an authenticated proxy, configure the proxy for those tools another way (a tool's own config file, or an explicit `env` from the spawner).
- **The snapshot is not a subprocess boundary** — every layer is also materialized into `process.env`, so ordinary project variables reach child processes under [`abh-subprocess`](../../subprocess/subprocess/README.md)'s scrub. The product launcher's [`.env` contract](../../boot/app-boot/README.md#profiles) rejects bootstrap variables before materialization.
- **No per-workspace layer** — the project layer is the *invoking* directory, fixed at launch. A workspace selected later in the Web UI contributes nothing, deliberately: following it would let a model's own workspace change the harness environment mid-session.
