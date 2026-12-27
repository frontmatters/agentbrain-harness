/**
 * Shared path resolution and regular-file validation for model-facing read tools.
 * @module @agentbrain-harness/tool-fs/src/read-target
 */

import type { Context } from '@agentbrain-harness/cordis'
import { FsError } from '@agentbrain-harness/fs'
import type { FsInfo, FsTarget } from '@agentbrain-harness/fs'
import type { SandboxExecutionPolicy } from '@agentbrain-harness/sandbox'
import type {} from '@agentbrain-harness/sandbox-policy'
import type { ToolExecution } from '@agentbrain-harness/tools'
import { sessionResolveOptions } from './session-cwd.ts'

/**
 * The calling session's sandbox policy for a read, so a confining backend
 * fences secret reads by THIS session's mode (a `danger-full-access`
 * session reads unfenced even when the deployment default confines).
 * @param ctx - the plugin context; consults the optional `sandboxPolicy` service.
 * @param exec - the current tool execution (its session selects the policy).
 * @returns the policy, or `undefined` when the filesystem does not confine.
 */
export function sessionReadPolicy(ctx: Context, exec: ToolExecution): SandboxExecutionPolicy | undefined {
  if (ctx.fs.sandboxMode === undefined) return undefined
  return ctx.get('sandboxPolicy')?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })
}

/**
 * Resolve a model-supplied path, observe absence, and require a regular file.
 * @param ctx - the plugin context providing filesystem resolution and observation events.
 * @param exec - the current tool execution, including session cwd and cancellation.
 * @param requestedPath - the raw path supplied to the tool.
 * @returns the resolved target and its single stat result.
 */
export async function resolveRegularReadTarget(
  ctx: Context,
  exec: ToolExecution,
  requestedPath: string,
): Promise<{ target: FsTarget; info: FsInfo }> {
  const target = await ctx.fs.resolve(requestedPath, sessionResolveOptions(exec, requestedPath))
  const info = await ctx.fs.stat(target, exec.signal)
  if (info === undefined) {
    ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
    throw new FsError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND')
  }
  if (info.type !== 'file') {
    throw new FsError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
  }
  return { target, info }
}
