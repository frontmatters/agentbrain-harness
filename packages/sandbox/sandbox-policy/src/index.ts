/**
 * The sandbox POLICY home (`ctx.sandboxPolicy`): the single owner of the
 * deployment's sandbox fallbacks plus per-session resolution: the file-effect
 * {@link SandboxMode}, the `workspace-write` root, and the override kit (the
 * `sandbox/mode` event, its fold, and its write path, from `./session-mode.ts`).
 * Before each agent request, the owner also contributes the resolved policy to
 * the cache-safe runtime-context snapshot. The agent loop logs that snapshot as
 * model history, so replay reconstructs the same mode and root the enforcing
 * consumers resolve without rewriting the stable system prompt.
 *
 * Enforcing filesystem, one-shot bash, and terminal backends read the SAME
 * resolved policy here. The context describes that policy without inventorying
 * capabilities, while each backend retains its own enforcement dialect and each
 * tool owns its operation-specific denial and escalation guidance. The service
 * reads session state once at each operation boundary; executors and providers
 * remain session-free.
 *
 * @module @agentbrain-harness/sandbox-policy
 */

import { homedir } from 'node:os'
import { resolve as resolvePath } from 'node:path'
import { Context, Service } from '@agentbrain-harness/cordis'
import z from '@agentbrain-harness/schemastery'
import type {} from '@agentbrain-harness/agent'
import { canonicalPath, type SandboxExecutionPolicy, type SandboxMode } from '@agentbrain-harness/sandbox'
import type { Session } from '@agentbrain-harness/session'
import type {} from '@agentbrain-harness/system-prompt'
import { effectiveSandboxMode } from './session-mode.ts'

export { SANDBOX_MODES, effectiveSandboxMode, setSandboxMode } from './session-mode.ts'

/**
 * Host messages this plugin emits, keyed for translation (English is the
 * source). `sandbox.workspace-is-home` fires once per session whose
 * workspace root is the user's home directory: the deny lists keep the
 * harness home, credential files and git hooks out of reach, but everything
 * else in the home (shell startup files, `~/.gitconfig`, launch agents) is a
 * writable root under `workspace-write`.
 */
export const SANDBOX_POLICY_MESSAGES = {
  'sandbox.workspace-is-home':
    'abh: session {sessionId} uses your home directory as its workspace; under workspace-write its confined commands can write '
    + 'anywhere in your home (shell startup files, ~/.gitconfig, launch agents) except the harness home, credential files and git hooks. '
    + 'Open a project directory as the workspace instead.',
} as const

/** A key of {@link SANDBOX_POLICY_MESSAGES}. */
export type SandboxPolicyMessageKey = keyof typeof SANDBOX_POLICY_MESSAGES

/**
 * Render one keyed host message with `{name}` placeholders filled.
 * @param key - the message key.
 * @param values - placeholder values.
 * @returns the rendered English message.
 */
export function sandboxPolicyMessage(key: SandboxPolicyMessageKey, values: Record<string, string>): string {
  return SANDBOX_POLICY_MESSAGES[key].replaceAll(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole)
}

/** Resolve filesystem identity before lexical normalization can erase symlink-sensitive components. */
function resolveWorkspaceRoot(path: string): string {
  return resolvePath(canonicalPath(path))
}

/** Render the policy without claiming which capabilities are mounted. */
function renderPolicyContext(policy: SandboxExecutionPolicy): string {
  switch (policy.mode) {
    case 'read-only':
      return 'Current ABH file policy: read-only. Any available operation enforced by the ABH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.'
    case 'workspace-write':
      return `Current ABH file policy: workspace-write. Any available operation enforced by the ABH file sandbox may modify files under the session workspace: ${JSON.stringify(policy.workspaceRoot)}. Some platform temporary areas may also be writable.`
    case 'danger-full-access':
      return 'Current ABH file policy: danger-full-access. The ABH file sandbox does not restrict file modifications by available operations.'
    /* v8 ignore next 4 -- SandboxMode is a typed same-process closed union; this branch is only the static exhaustiveness guard. */
    default: {
      const mode: never = policy.mode
      throw new Error(`unreachable sandbox mode: ${String(mode)}`)
    }
  }
}

declare module '@agentbrain-harness/cordis' {
  interface Context {
    sandboxPolicy: SandboxPolicyService
  }
}

/**
 * Plugin config: the deployment's sandbox default. All optional — `Config`
 * supplies the defaults (`mode: 'read-only'` is the fail-safe default; a
 * deployment that wants a workspace-writable agent opts in explicitly). The
 * runner choice is NOT here (it is the `ctx.sandbox` provider's config), nor
 * is any per-family knob: this is the one shared policy home.
 */
export interface Config {
  /** File-sandbox mode a session starts from (default: `read-only`). */
  mode?: SandboxMode
  /**
   * Fallback root for agentless calls and sessions without a cwd (default:
   * `process.cwd()`). Normal agent calls use their session cwd instead.
   */
  workspaceRoot?: string
}

/** Inputs that select the sandbox policy for one capability call. */
export interface SandboxPolicyRequest {
  /** Calling session; its immutable cwd becomes the workspace boundary. */
  session?: Session
  /** Explicit approved mode override, which outranks session policy. */
  mode?: SandboxMode
}

/**
 * The sandbox-policy service (`ctx.sandboxPolicy`). Owns the deployment
 * default mode, fallback workspace root, and current request-time policy
 * section. Tool layers call {@link resolve} for each execution so a session's
 * mode log and immutable cwd travel together to every enforcing capability.
 */
export class SandboxPolicyService extends Service {
  // Inline schema call: the config catalog walks `static Config` statically.
  static Config: z<Config> = z.object({
    mode: z.union(['read-only', 'workspace-write', 'danger-full-access'] as const).default('read-only'),
    // No schema default: process.cwd() is resolved in the constructor so the
    // stored root is always absolute regardless of how it was supplied.
    workspaceRoot: z.string(),
  })

  /** The deployment default mode — the fallback beneath a session override. */
  readonly defaultMode: SandboxMode
  /** The absolute `workspace-write` fallback root for calls without a session cwd. */
  readonly workspaceRoot: string
  /** Sessions already warned that their workspace is the home directory (warn once per session). */
  private readonly warnedHomeSessions = new Set<string>()
  constructor(ctx: Context, config: Config) {
    super(ctx, 'sandboxPolicy')
    // schemastery (static Config) already filled `mode`; the cast records that
    // runtime fact. `workspaceRoot` has NO schema default, so its fallback to
    // the process cwd is real branching, resolved absolute either way.
    this.defaultMode = config.mode as SandboxMode
    this.workspaceRoot = resolveWorkspaceRoot(config.workspaceRoot ?? process.cwd())

    ctx.inject(['systemPrompt'], (scope: Context) => {
      scope.systemPrompt.context({
        name: 'sandbox:policy',
        order: 110,
        text: (context) => {
          const session = context.agent?.session
          return session === undefined
            ? ''
            : renderPolicyContext(this.resolve({ session }))
        },
      })
    })
  }

  /**
   * Resolve the complete policy for one capability call. An approved explicit
   * mode outranks the session's last `sandbox/mode` event, which outranks the
   * deployment default. A session cwd is its workspace-write boundary; the
   * configured root is the fallback for agentless calls and sessions without a
   * cwd.
   * @param request - optional session and approved mode override.
   * @returns the fully resolved per-call mode and absolute workspace root.
   */
  resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy {
    const { session } = request
    const workspaceRoot = resolveWorkspaceRoot(session?.header.cwd ?? this.workspaceRoot)
    if (session !== undefined) this.warnIfHomeWorkspace(String(session.id), workspaceRoot)
    return {
      mode: request.mode ?? (session === undefined ? undefined : this.overrideOf(session)) ?? this.defaultMode,
      workspaceRoot,
      ...session === undefined ? {} : { sessionId: session.id },
    }
  }

  /**
   * Warn once per session whose workspace root IS the user's home directory
   * (`sandbox.workspace-is-home`). Sessions resolve their workspace here
   * before every enforcing capability call, so the first resolution is the
   * session's start as far as confinement is concerned.
   */
  private warnIfHomeWorkspace(sessionId: string, workspaceRoot: string): void {
    if (this.warnedHomeSessions.has(sessionId)) return
    if (workspaceRoot !== resolveWorkspaceRoot(homedir())) return
    this.warnedHomeSessions.add(sessionId)
    this.ctx.logger.warn(sandboxPolicyMessage('sandbox.workspace-is-home', { sessionId }))
  }

  /**
   * Read the session override without applying the deployment default.
   * @param session - session whose log supplies the override.
   * @returns the last logged mode, or `undefined` without one.
   */
  overrideOf(session: Session): SandboxMode | undefined {
    return effectiveSandboxMode(session.events)
  }
}

export default SandboxPolicyService
