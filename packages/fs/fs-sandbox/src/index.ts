/**
 * `SandboxedFileSystem`: the sandbox-enforcing implementation of the
 * `@agentbrain-harness/fs` Service Definition. It extends `LocalFileSystem` so all
 * text-storage mechanics — resolve, stat, read/stream, list, the atomic
 * write and the read-match-write edit critical section — are the local
 * implementation's, verbatim; this package adds only the POLICY fence: the
 * per-call fence on the two mutations, and the secret-read fence on reads.
 *
 * Reads are permitted in every mode EXCEPT the shared secret-read deny list
 * (`secretReadDenyPaths` in `@agentbrain-harness/sandbox`: the harness
 * credentials and `.env`, SSH/cloud/registry tokens, browser profiles) — the
 * same list the kernel profiles deny to confined commands, so the read tool
 * cannot hand the model what `cat` under the sandbox cannot. The read
 * methods take the calling session's policy like the mutations do (the
 * model-facing read tools pass it); the fence is lifted only when that mode
 * is `danger-full-access`, and a caller that passes none gets the
 * deployment's resolved policy. Mutations additionally refuse the host-config write
 * deny list (`hostConfigWriteDenyPaths`: `$ABH_HOME` and the repository's
 * config, hooks, commondir and gitdir), everything in the repository's git
 * dirs outside the git write allow-list (`isGitMetadataWriteDenied`, which
 * also covers a linked worktree's `.git` gitfile and submodule hooks) and
 * the secret paths themselves, even under a writable root.
 *
 * The fence is a policy check in TRUSTED code over a MODEL-CONTROLLED path,
 * NOT a kernel boundary — the operations are the seam's own (open, rename),
 * and only the target path is untrusted, so canonicalize-then-contain is the
 * complete answer to this surface. Kernel-grade isolation of untrusted CODE
 * stays `ctx.shell`'s job (`@agentbrain-harness/bash-sandbox`). This mirrors the
 * `code-runtime` stance: containment, not a security boundary. The residual
 * TOCTOU (an ancestor symlink swapped between the containment re-check and the
 * syscall) is narrowed by re-canonicalizing immediately before delegating and
 * is accepted for this threat model.
 *
 * Per-call policy: `read-only` denies every mutation; `workspace-write` allows
 * a mutation only when the target canonicalizes under the policy's workspace
 * root or a platform temp area (the SAME writable-root set Seatbelt grants,
 * derived from the one `writableRoots` function so bash and fs cannot drift);
 * `danger-full-access` delegates unfenced. A denial throws the structured
 * `FS_SANDBOX_DENIED` — no text inference is needed (unlike bash's kernel
 * stderr), because an in-process fence knows exactly what it refused. The
 * escalation retry lives in the tool layer (`@agentbrain-harness/tool-fs`),
 * exactly as bash's does.
 *
 * @module @agentbrain-harness/fs-sandbox
 */

import { Context } from '@agentbrain-harness/cordis'
import { LocalFileSystem } from '@agentbrain-harness/fs-local'
import type { Config as LocalConfig } from '@agentbrain-harness/fs-local'
import { FsError } from '@agentbrain-harness/fs'
import type { FsDirEntry, FsEditOutcome, FsEditRequest, FsTarget, FsVersion, FsWriteIntent, FsWriteOutcome } from '@agentbrain-harness/fs'
import {
  isSecretReadPath,
  hostConfigWriteDenyPaths,
  isGitMetadataWriteDenied,
  secretReadAllowPaths,
  secretReadDenyPaths,
  workspaceGitLayout,
  writableRoots,
} from '@agentbrain-harness/sandbox'
import type { SandboxExecutionPolicy, SandboxMode } from '@agentbrain-harness/sandbox'
import type {} from '@agentbrain-harness/sandbox-policy'
import { isPathUnder } from './containment.ts'

/**
 * Plugin config: the local backend's knobs verbatim (`cwd` resolution default
 * and `diffBasisMaxBytes` overwrite-presentation bound). The sandbox default
 * (mode + `workspace-write` fallback root) is NOT here — `ctx.sandboxPolicy`
 * resolves each calling session for every enforcing capability.
 */
export type Config = LocalConfig

/**
 * Sandbox-enforcing filesystem backend. Registers as `ctx.fs` (loading it
 * INSTEAD OF `abh-fs-local`, together with a `ctx.sandboxPolicy`, is the whole
 * swap — the model-facing tools are untouched). Its configured default mode is
 * the capability fact exposed by {@link sandboxMode}; `abh-tool-fs` resolves
 * each session's mode and cwd into a policy for every mutation, while an
 * approved escalation may stamp a strictly wider mode for one call.
 */
export class SandboxedFileSystem extends LocalFileSystem {
  static inject = ['sandboxPolicy']

  private readonly defaultMode: SandboxMode
  constructor(ctx: Context, config: Config) {
    super(ctx, config)
    this.defaultMode = ctx.sandboxPolicy.defaultMode
  }

  /** The deployment default mode — the capability fact the tool layer reads to advertise escalation. */
  override get sandboxMode(): SandboxMode {
    return this.defaultMode
  }

  /**
   * Refuse a read of a secret path, then delegate. See {@link readableTarget}.
   * @param target - the resolved target to read.
   * @param signal - aborts the read.
   * @param sandboxPolicy - the calling session's policy; omit for the deployment fallback.
   * @returns the full decoded UTF-8 content.
   */
  override async readText(target: FsTarget, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<string> {
    return super.readText(await this.readableTarget(target, sandboxPolicy), signal)
  }

  /**
   * Refuse a streamed read of a secret path, then delegate. See {@link readableTarget}.
   * @param target - the resolved target to read.
   * @param signal - aborts the stream.
   * @param sandboxPolicy - the calling session's policy; omit for the deployment fallback.
   * @returns the decoded chunk iterable.
   */
  override async streamText(
    target: FsTarget,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<AsyncIterable<string>> {
    return super.streamText(await this.readableTarget(target, sandboxPolicy), signal)
  }

  /**
   * Refuse a byte read of a secret path, then delegate. See {@link readableTarget}.
   * @param target - the resolved target to read.
   * @param signal - aborts the read.
   * @param maxBytes - inclusive byte cap on the complete content.
   * @param sandboxPolicy - the calling session's policy; omit for the deployment fallback.
   * @returns the full raw content.
   */
  override async readBytes(
    target: FsTarget,
    signal: AbortSignal | undefined,
    maxBytes: number,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<Uint8Array> {
    return super.readBytes(await this.readableTarget(target, sandboxPolicy), signal, maxBytes)
  }

  /**
   * Refuse listing a secret directory, then delegate. See {@link readableTarget}.
   * @param target - the resolved directory target.
   * @param signal - aborts the listing.
   * @param sandboxPolicy - the calling session's policy; omit for the deployment fallback.
   * @returns the directory entries.
   */
  override async listDir(target: FsTarget, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsDirEntry[]> {
    return super.listDir(await this.readableTarget(target, sandboxPolicy), signal)
  }

  /**
   * Fence the write by the per-call policy, then delegate to the inherited
   * atomic write. See {@link checkedTarget}.
   * @param target - the resolved target to write.
   * @param content - the full new file content.
   * @param expected - the write intent guarding the write; omit for unconditional.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root; omit to use
   *   the deployment fallback.
   * @returns the write outcome from the inherited backend.
   */
  override async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    return super.writeText(await this.checkedTarget(target, sandboxPolicy), content, expected, signal)
  }

  /**
   * Fence the edit by the per-call policy, then delegate to the inherited
   * atomic edit. See {@link checkedTarget}.
   * @param target - the resolved target to edit.
   * @param edit - the literal search/replace request.
   * @param expected - the version guard; omit for an unconditional edit.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root; omit to use
   *   the deployment fallback.
   * @returns the edit outcome from the inherited backend.
   */
  override async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return super.editText(await this.checkedTarget(target, sandboxPolicy), edit, expected, signal)
  }

  /**
   * Enforce the per-call policy against `target` and return the EXACT target the
   * mutation must use, so the checked identity is the mutated one (no
   * check-here-write-there TOCTOU). `read-only` denies; `workspace-write`
   * re-canonicalizes NOW (`resolve` realpaths the deepest existing ancestor,
   * reflecting a concurrently swapped symlink), requires containment under a
   * writable root, and returns THAT fresh target; `danger-full-access` returns
   * the caller's target unfenced. Throws the structured `FS_SANDBOX_DENIED` on
   * refusal — the tool layer maps it to the model-facing `[sandbox: …]` marker
   * and the escalation hint.
   */
  private async checkedTarget(target: FsTarget, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsTarget> {
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    const { mode } = policy
    if (mode === 'danger-full-access') return target
    if (mode === 'read-only') {
      throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, 'FS_SANDBOX_DENIED')
    }
    // workspace-write: containment on the FRESH canonical path (catches a
    // symlink ancestor swapped since the tool resolved this target), and the
    // mutation delegates with THIS fresh target — never the stale one.
    const fresh = await this.resolve(target.displayPath)
    let contained = false
    for (const root of writableRoots(policy)) {
      if (await isPathUnder(fresh.targetKey, root)) {
        contained = true
        break
      }
    }
    if (!contained) {
      throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, 'FS_SANDBOX_DENIED')
    }
    if (
      await isUnderAny(fresh.targetKey, [...hostConfigWriteDenyPaths(policy.workspaceRoot), ...secretReadDenyPaths()])
      || isSecretReadPath(fresh.targetKey)
      || isGitMetadataWriteDenied(fresh.targetKey, workspaceGitLayout(policy.workspaceRoot))
    ) {
      throw new FsError(`cannot write "${target.displayPath}": host configuration and secrets are not writable under workspace-write mode`, 'FS_SANDBOX_DENIED')
    }
    return fresh
  }

  /**
   * Refuse a read whose FRESH canonical path (symlinks resolved now, so a
   * link inside the workspace pointing at a secret is caught) lies under the
   * shared secret-read deny list, unless the calling session's policy (the
   * deployment fallback when the caller passes none) is
   * `danger-full-access`. Returns the fresh target so the checked identity
   * is the one read.
   */
  private async readableTarget(target: FsTarget, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsTarget> {
    if ((sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()).mode === 'danger-full-access') return target
    const fresh = await this.resolve(target.displayPath)
    // Awaited one per statement: v8 miscounts a branch whose operands await
    // inside one && / || chain, which the per-file coverage gate reads as a gap.
    const underSecretDir = await isUnderAny(fresh.targetKey, secretReadDenyPaths())
    const reopened = underSecretDir && await isUnderAny(fresh.targetKey, secretReadAllowPaths())
    if (isSecretReadPath(fresh.targetKey) || (underSecretDir && !reopened)) {
      throw new FsError(`cannot read "${target.displayPath}": secrets are not readable through the file sandbox`, 'FS_SANDBOX_DENIED')
    }
    return fresh
  }
}


/** Whether a canonical path lies under (or is) any of `roots`. */
async function isUnderAny(path: string, roots: readonly string[]): Promise<boolean> {
  for (const root of roots) {
    if (await isPathUnder(path, root)) return true
  }
  return false
}

export default SandboxedFileSystem
