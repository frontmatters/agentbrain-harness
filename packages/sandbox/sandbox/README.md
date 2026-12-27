# @agentbrain-harness/sandbox

Process-sandbox Service Definition. Owns the `ctx.sandbox` service contract ([`SandboxProvider`](src/index.ts)) and the confinement vocabulary the harness shares: `SandboxMode` (`read-only` / `workspace-write` / `danger-full-access`, file effects only), `SandboxEnforcement` (`full` / `partial`, per kernel ABI), `SandboxExecutionPolicy` (the complete per-call mode + workspace root), `SandboxPolicy` (its confined subset), and the fail-closed `SANDBOX_UNAVAILABLE` error. As the Service Definition role of the [capability-seam split](../../../.agents/notes/implemented/architecture/2026-06-13-capability-seams.md), it depends only on cordis (+ the harness error base, and `home-paths` to resolve `$ABH_HOME` the way the harness does), never on a backend.

The contract in one line: `ctx.sandbox.confine(argv, policy)` returns the argv to spawn INSTEAD of your own — wrapped so the process (and everything it spawns) runs confined — plus the selected backend's enforcement completeness, denial dialect (`denialSignatures`), and structured runner-failure evidence (`runnerFailureRules`); when no backend is usable it throws rather than passing the argv through unconfined. The [core type catalog](../../../docs/subsystems/sandbox.md#wrapped-argv-and-classification-dialects) owns the exact classifier shape.

Policy rides the call, not the provider: two consumers may confine under different policies at the same instant (bash under `read-only` while a confined child agent keeps its state directory writable), and an approved escalated retry is just a new call with a wider policy.

**Same-world confinement only.** A backend shares the host's filesystem and kernel (`bwrap`, Landlock, Seatbelt); `workspaceRoot` names the filesystem-canonical real host directory. Workspace identity is resolved before lexical normalization, so a valid cwd containing `symlink/..` grants the directory where `chdir` actually lands rather than an unrelated lexical parent. Containers, microVMs, and remote executors are NOT backends of this seam — they replace the Service Providers for whole capability seams (`ctx.shell`, `ctx.fs`) as environment-coherent groups. The boundary and its rationale: [the sandbox Agent Note](../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md).

**Shared deny lists.** `secretReadDenyPaths()`, `secretReadDenyPrefixes()` and `hostConfigWriteDenyPaths(workspaceRoot)` ([src/deny.ts](src/deny.ts)) name what no confined mode may read — the whole harness home (`$ABH_HOME`, so a credentials document rewritten during a run stays covered; `secretReadAllowPaths()` re-opens only its `skills` directory, read-only), the harness credentials document and every `.credentials.yaml*` temp copy (the atomic writer stages the full document as `.credentials.yaml.<hex>.tmp`, and a crash leaves it behind), `$ABH_HOME/.env`, and the credential files and token directories of SSH, GPG, cloud, cluster, registry, forge and AI CLIs, the macOS keychains and the browser profiles; the list itself lives only in [src/deny.ts](src/deny.ts) (credential files or token directories, never a tool's whole configuration) — and what may not be written even under a writable root: `$ABH_HOME` and the git metadata of the repository the workspace belongs to. `workspaceGitLayout(workspaceRoot)` finds that repository (the workspace or its nearest ancestor with a `.git` node) and resolves its git dir and common dir by reading the gitfile and `commondir` the way git does, without spawning git, so a linked worktree protects its `.git` gitfile, its `<common>/worktrees/<name>` dir and the shared common dir. Inside those git dirs writes are governed by an ALLOW-list (`GIT_WRITABLE_DIRS`, `GIT_WRITABLE_FILES`, `GIT_WRITABLE_PREFIXES`: `objects`, `refs`, `logs`, `info`, `index`, `HEAD`, the merge/rebase/bisect state files, their `.lock` siblings, temporary indexes, `modules`) rather than a deny list, because git keeps adding metadata that becomes code execution on the owner's next unconfined `git` (`config`, `config.worktree`, `hooks`, `commondir`, a `core.hooksPath` dir parked inside `.git`, another worktree's `commondir`); `GIT_HOST_CONFIG_NAMES` and `GIT_MODULES_GUARD` (submodule hooks and config at any depth) are denied explicitly as a second guard, and `isGitMetadataWriteDenied` is the predicate the in-process fence applies. `info/attributes` stays writable: it can only select drivers the (denied) config already defines. The `modules/` guard applies to every protected git dir, because a linked worktree keeps its submodules under `<common>/worktrees/<name>/modules`. Paths come back canonical (existing ancestors resolved) and absent paths are kept; each backend and the in-process file fence apply them in their own dialect, and `danger-full-access` skips them with the rest of confinement.

Implementations: [`@agentbrain-harness/sandbox-local`](../sandbox-local/) (Linux: `bwrap`, else the per-platform Landlock launcher; macOS: `sandbox-exec`/Seatbelt). Consumers: [`@agentbrain-harness/bash-sandbox`](../../shell/bash-sandbox/) (wraps `['bash', '-c', command]`).

## Model Experience

### Confinement error, indirectly

#### What the model sees

Through [`abh-bash-sandbox`](../../shell/bash-sandbox/README.md) and [`abh-tool-bash`](../../shell/tool-bash/README.md), failure to enforce a requested mode produces code `SANDBOX_UNAVAILABLE` and the exact error below. An execution-time runner failure adds ` Runner failure: <detail>`.

##### Exact error

```markdown
sandbox mode "<mode>" is requested but no sandbox backend is usable on this host; refusing to run the command unconfined. Install bubblewrap or run a Landlock-enforcing kernel (Linux), ensure sandbox-exec is usable (macOS), or ensure the ACL restricted-token runner can start (Windows) — otherwise switch the consumer to danger-full-access.
```

#### Token effect

Conditional error text is visible for that call and retained in history until compaction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

- **File effects are the whole policy vocabulary** — the seam expresses no network, process, syscall, device, or credential restrictions.
- **Same-world confinement only** — containers, microVMs, and remote execution require replacing capability implementations rather than adding a provider here.
- **Denial reporting is a stderr dialect** — the seam returns backend signatures instead of a typed runtime denial channel, so consumers that need classification must infer it from the child process's output.
- **Runner diagnostics are in-band** — exit status plus stderr evidence cannot prove which process wrote a matching line, so a confined child that deliberately mimics its runner can cause an availability/diagnostic false attribution. This cannot bypass confinement; an out-of-band runner-status channel is deferred.
- **One provider per context** — composing different sandbox mechanisms simultaneously requires a provider-level ladder or separate Cordis contexts; callers choose policy per call, not backend identity.
