/**
 * Internal platform-profile builders for the local sandbox provider.
 *
 * @module @agentbrain-harness/sandbox-local/profiles
 */

import { readdirSync, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { grantArgs as landlockGrantArgs } from '@agentbrain-harness/node-addon-landlock-run'
import {
  GIT_HOST_CONFIG_NAMES,
  GIT_WRITABLE_DIRS,
  GIT_WRITABLE_FILES,
  GIT_WRITABLE_PREFIXES,
  canonicalPathDeep,
  gitModulesGuardSource,
  hostConfigWriteDenyPaths,
  lexicallyUnder,
  localDaemonSocketDirs,
  protectedGitDirs,
  secretReadAllowPaths,
  secretReadDenyPaths,
  secretReadDenyPrefixes,
  workspaceGitLayout,
  writableRoots,
} from '@agentbrain-harness/sandbox'
import type { DenyPathOptions, SandboxPolicy, WorkspaceGitLayout } from '@agentbrain-harness/sandbox'

/** Stat (following symlinks); `undefined` when the path is absent or unreadable. */
function statIfPresent(path: string): Stats | undefined {
  try {
    return statSync(path)
  } catch {
    // Absent (or unreachable) paths are skipped: no profile rule, no profile error.
    return undefined
  }
}

/** Whether `path` is `root` or lies beneath it (both canonical, compared exactly as spelled). */
function isUnder(path: string, root: string): boolean {
  return lexicallyUnder(path, root, false)
}

/** Directory entries, empty when the directory is absent or unreadable. */
function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    // Absent or unreadable: nothing to mount over.
    return []
  }
}

/** Whether a direct child of a git dir is on the git write allow-list (`@agentbrain-harness/sandbox` deny.ts). */
function gitEntryWritable(name: string): boolean {
  const bare = name.endsWith('.lock') ? name.slice(0, -'.lock'.length) : name
  return (GIT_WRITABLE_DIRS as readonly string[]).includes(name)
    || (GIT_WRITABLE_FILES as readonly string[]).includes(bare)
    || GIT_WRITABLE_PREFIXES.some(prefix => name.startsWith(prefix))
}

/**
 * Data directories of a submodule REPOSITORY that the walk never needs to
 * enter. Skipped only inside a directory that is itself a repository (has a
 * `HEAD`): above that level the same names are submodule names
 * (`modules/info`, `modules/refs`), whose hooks and config must be found.
 */
const REPOSITORY_DATA_DIRS = new Set<string>(['objects', 'refs', 'logs', 'lfs', 'rr-cache', 'reftable', 'info'])

/** Bound on the `modules/` walk depth (nested submodule names and nested submodules). */
const MODULE_WALK_DEPTH = 8

/**
 * Existing hooks/config/commondir/gitdir paths of every submodule repository
 * under a git dir's `modules/`. Past {@link MODULE_WALK_DEPTH} the walk fails
 * CLOSED: the remaining subtree is returned whole, to be bound read-only.
 */
function existingModuleGuards(modulesDir: string, depth = 0): string[] {
  if (depth > MODULE_WALK_DEPTH) return [modulesDir]
  const isRepository = statIfPresent(join(modulesDir, 'HEAD'))?.isFile() === true
  const found: string[] = []
  for (const name of entriesOf(modulesDir)) {
    const path = join(modulesDir, name)
    if ((GIT_HOST_CONFIG_NAMES as readonly string[]).includes(name)) {
      found.push(path)
      continue
    }
    if (isRepository && REPOSITORY_DATA_DIRS.has(name)) continue
    if (statIfPresent(path)?.isDirectory() !== true) continue
    found.push(...existingModuleGuards(path, depth + 1))
  }
  return found
}

/**
 * The bwrap mounts that express the git write ban for one repository whose
 * git dirs lie under the writable workspace bind. Mounts act only on what
 * EXISTS at launch, so the allow-list becomes: each git dir is bound onto
 * itself (a mount point cannot be renamed away), then every existing entry
 * NOT on the allow-list is re-bound read-only (config, hooks, a parked
 * `core.hooksPath` dir, commondir, `worktrees/` of other checkouts) and so
 * is every submodule's hooks/config. A missing `hooks` directory gets an
 * empty read-only tmpfs, which makes bwrap create the empty mount point on
 * the host — the same empty directory `git init` creates, so nothing git
 * reads changes. Renaming the workspace (or the repository) away and back to
 * edit its config elsewhere is impossible here: the workspace and each git
 * dir are mount points, which `rename(2)` refuses with EBUSY, and host paths
 * under the ephemeral `/tmp` are not visible. A NEW top-level file
 * (`commondir` in a main checkout, `config.worktree`) cannot be blocked by a
 * mount without leaving a file behind that git would read; that residual is
 * documented, and Seatbelt and the fs fence do block it.
 */
function bwrapGitArgs(layout: WorkspaceGitLayout, workspace: string): string[] {
  const args: string[] = []
  const { dotGit } = layout
  if (isUnder(dotGit, workspace) && statIfPresent(dotGit) !== undefined) {
    args.push(layout.dotGitIsFile ? '--ro-bind' : '--bind', dotGit, dotGit)
  }
  for (const dir of protectedGitDirs(layout)) {
    if (!isUnder(dir, workspace) || statIfPresent(dir)?.isDirectory() !== true) continue
    if (dir !== dotGit) args.push('--bind', dir, dir)
    for (const name of entriesOf(dir)) {
      if (!gitEntryWritable(name)) args.push('--ro-bind', join(dir, name), join(dir, name))
    }
    const hooks = join(dir, 'hooks')
    if (statIfPresent(hooks) === undefined) args.push('--tmpfs', hooks, '--remount-ro', hooks)
    for (const guard of existingModuleGuards(join(dir, 'modules'))) args.push('--ro-bind', guard, guard)
  }
  return args
}

/**
 * Build the bwrap profile arguments for one file-effect policy. After the
 * base tree and the writable workspace bind come the shared deny lists
 * (`@agentbrain-harness/sandbox` deny.ts), later mounts shadowing earlier ones:
 *
 * - write ban: the repository the workspace belongs to is expressed by
 *   `bwrapGitArgs` (its `.git` node, git dirs and submodule metadata), then
 *   each existing write-denied path that lies under the writable workspace
 *   bind is re-bound read-only. Paths outside the workspace are already
 *   read-only through `/`; host paths under `/tmp` are invisible behind the
 *   fresh tmpfs.
 * - read ban: each existing read-denied directory is masked by an empty
 *   tmpfs (remounted read-only once its allow binds are in place) and each existing read-denied file by `/dev/null`. The harness home
 *   is one such directory, so a credentials document the harness rewrites
 *   during the run (temp copy, then rename) stays hidden; only its skill
 *   directory (`secretReadAllowPaths`) is re-bound read-only. Entries inside
 *   an already-masked directory are skipped, and a directory holding the
 *   workspace is not masked (its secret files and every `.credentials.yaml*`
 *   sibling present at launch are masked one by one instead). Masks under the
 *   ephemeral `/tmp` are skipped unless the workspace bind re-exposes them
 *   (the host path is not visible there otherwise).
 *
 * bwrap can only mount over existing paths, so other absent paths are skipped.
 *
 * `--unshare-user-try` gives the sandbox a user namespace where the host
 * allows one and continues without it where it does not. Run as root without
 * CAP_SYS_ADMIN (the usual container), bwrap otherwise assumes privilege and
 * fails to create its mount and PID namespaces; a setuid bwrap on a host
 * without unprivileged user namespaces keeps working as before.
 * @param policy - file-effect policy to express as bwrap mounts.
 * @param options - deny-list environment/home overrides (tests).
 * @returns profile arguments before the trailing separator and command argv.
 */
export function bwrapProfileArgs(policy: SandboxPolicy, options: DenyPathOptions = {}): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--unshare-user-try', '--proc', '/proc', '--die-with-parent']
  const workspace = canonicalPathDeep(policy.workspaceRoot)
  // Local-daemon sockets: the per-user runtime dir (systemd user bus, keyring
  // and agent sockets) is replaced by an empty tmpfs. bwrap cannot create a
  // mount point under root-owned /run/user, so only an existing dir is masked.
  for (const dir of localDaemonSocketDirs({ ...options, platform: 'linux' })) {
    if (statIfPresent(dir)?.isDirectory() === true && !isUnder(workspace, dir)) args.push('--tmpfs', dir)
  }
  // Host paths under the fresh /tmp tmpfs are invisible unless the workspace bind re-exposes them.
  const hidden = (path: string): boolean =>
    policy.mode === 'workspace-write' && isUnder(path, canonicalPathDeep('/tmp')) && !isUnder(path, workspace)
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    args.push('--bind', policy.workspaceRoot, policy.workspaceRoot)
    const layout = workspaceGitLayout(workspace)
    const gitArgs = layout === undefined ? [] : bwrapGitArgs(layout, workspace)
    args.push(...gitArgs)
    for (const path of hostConfigWriteDenyPaths(policy.workspaceRoot, options)) {
      // Skip paths the git mounts already cover (read-only bind or masked hooks).
      if (gitArgs.includes(path)) continue
      if (isUnder(path, workspace) && statIfPresent(path) !== undefined) args.push('--ro-bind', path, path)
    }
  }
  const prefixed = secretReadDenyPrefixes(options).flatMap(prefix =>
    entriesOf(dirname(prefix)).filter(name => name.startsWith(basename(prefix))).map(name => join(dirname(prefix), name)))
  // A path inside an already-masked directory is gone with it (the empty tmpfs
  // has no mount point for it). A directory holding the workspace is not
  // masked; its secret files are masked one by one instead.
  const masked: string[] = []
  for (const path of new Set([...secretReadDenyPaths(options), ...prefixed])) {
    if (hidden(path) || masked.some(dir => isUnder(path, dir))) continue
    const info = statIfPresent(path)
    if (info === undefined) continue
    if (info.isDirectory()) {
      if (isUnder(workspace, path)) continue
      args.push('--tmpfs', path)
      masked.push(path)
    } else {
      args.push('--ro-bind', '/dev/null', path)
    }
  }
  for (const path of secretReadAllowPaths(options)) {
    if (masked.some(dir => isUnder(path, dir)) && statIfPresent(path)?.isDirectory() === true) args.push('--ro-bind', path, path)
  }
  // Read-only only now: the allow binds above needed their mount points created in the tmpfs.
  for (const dir of masked) args.push('--remount-ro', dir)
  return args
}

/**
 * Build the Landlock launcher grants for one file-effect policy.
 *
 * Landlock is an allow-list: it cannot carve the shared read-deny paths out
 * of a readable `/`, nor a write-denied `.git/hooks` out of a writable
 * workspace grant. Expanding `/` into every sibling of every denied path
 * would also revoke listing and file creation in each expanded ancestor
 * (`ls ~`, `touch ~/x` when the workspace is the home), and the launcher has
 * no list-only grant to restore it. So the deny lists are NOT expressed here;
 * the provider reports Landlock as `partial` enforcement, and the Linux chain
 * already prefers bwrap, which expresses both bans.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy): string[] {
  const readWrite = ['/dev/null']
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', policy.workspaceRoot)
  }
  return landlockGrantArgs({ readOnly: ['/'], readWrite })
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/** Escape a path for an SBPL `#"…"` regex: every POSIX ERE metacharacter is matched literally. */
function sbplRegexLiteral(path: string): string {
  return path.replaceAll(/[.^$*+?()[\]{}|\\]/g, String.raw`\$&`)
}

/**
 * Mach services a confined command may not look up. `com.apple.SecurityServer`
 * and `com.apple.securityd.xpc` front the login keychain: through them
 * `security find-generic-password -s gh:github.com -w` handed the real gh
 * token to a confined command, a file-read deny on `~/Library/Keychains`
 * notwithstanding (the daemon reads the file, not the caller). TLS trust
 * evaluation goes through `trustd`, which stays reachable: curl, git and
 * node fetch over HTTPS keep working (pinned by the Seatbelt e2e).
 */
const DENIED_MACH_SERVICES = ['com.apple.SecurityServer', 'com.apple.securityd.xpc'] as const

/**
 * The SBPL write-ban forms for the repository the workspace belongs to:
 * each protected git dir is denied wholesale, the allow-list is re-granted
 * for git dirs that lie under a writable root (an allow there must never
 * widen writes beyond the policy), and the explicit guards close the list:
 * the `.git` node itself (a gitfile rewritten to a fake repository, or a
 * directory renamed away), the workspace's own `.git` literal when the
 * repository is an ancestor (a planted gitfile would shadow it), the
 * configuration names, and submodule hooks/config at any depth. Seatbelt
 * matches absent paths, so a not-yet-created `hooks` or `commondir` is
 * covered too.
 */
function seatbeltGitForms(layout: WorkspaceGitLayout, workspace: string, roots: readonly string[]): string[] {
  const dirs = protectedGitDirs(layout)
  const forms: string[] = []
  if (dirs.length > 0) forms.push(`(deny file-write* ${dirs.map(dir => `(subpath ${sbplString(dir)})`).join(' ')})`)
  const allows = dirs.filter(dir => roots.some(root => isUnder(dir, root))).flatMap(dir => [
    ...GIT_WRITABLE_DIRS.map(name => `(subpath ${sbplString(join(dir, name))})`),
    ...GIT_WRITABLE_FILES.flatMap(name => [`(literal ${sbplString(join(dir, name))})`, `(literal ${sbplString(join(dir, `${name}.lock`))})`]),
    ...GIT_WRITABLE_PREFIXES.map(prefix => `(prefix ${sbplString(join(dir, prefix))})`),
  ])
  if (allows.length > 0) forms.push(`(allow file-write* ${allows.join(' ')})`)
  const guards = [
    `(literal ${sbplString(layout.dotGit)})`,
    `(literal ${sbplString(join(workspace, '.git'))})`,
    ...dirs.flatMap(dir => GIT_HOST_CONFIG_NAMES.map(name => `(subpath ${sbplString(join(dir, name))})`)),
  ]
  for (const dir of dirs) {
    const modules = join(dir, 'modules')
    guards.push(modules.includes('"')
      ? `(subpath ${sbplString(modules)})`
      : `(regex #"^${sbplRegexLiteral(modules)}/${gitModulesGuardSource()}")`)
  }
  guards.push(...renameGuards([workspace, layout.dotGit, ...dirs], roots).map(path => `(literal ${sbplString(path)})`))
  forms.push(`(deny file-write* ${[...new Set(guards)].join(' ')})`)
  return forms
}

/**
 * Every directory a rename could carry protected git metadata away through:
 * each target and each of its ancestors that lies under a writable root.
 * Seatbelt checks a rename against its source and destination paths only,
 * and `(subpath <root>)` matches the root itself, so without these literals
 * `mv "$WS" /tmp/x` moved the workspace (and its `.git`) to an unprotected
 * path, where its config was edited, and back again (W6). A literal deny on
 * a directory refuses renaming, removing or replacing that directory while
 * creating, writing and deleting entries inside it stays allowed.
 */
function renameGuards(targets: readonly string[], roots: readonly string[]): string[] {
  const guarded = new Set<string>()
  for (const target of targets) {
    let path = target
    while (roots.some(root => isUnder(path, root))) {
      guarded.add(path)
      const parent = dirname(path)
      if (parent === path) break
      path = parent
    }
  }
  return [...guarded]
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * writable roots come from the shared {@link writableRoots} helper (canonical,
 * deduplicated) so the Seatbelt grant and the in-process fs fence
 * (`@agentbrain-harness/fs-sandbox`) can never drift apart.
 *
 * The shared deny lists follow the allows: for the same operation the LAST
 * matching SBPL rule wins (verified with `sandbox-exec` — a deny placed
 * before the workspace allow is overridden by it), so a trailing
 * `(deny file-read* …)` / `(deny file-write* …)` carves the paths out of
 * `(allow default)` and out of the writable roots. Read denies are emitted
 * for absent paths too (Seatbelt accepts them, and the rule then also covers
 * a file created later), plus a name prefix for every `.credentials.yaml*`
 * sibling (the atomic writer's temp copy). When the workspace belongs to a
 * repository, its git metadata is protected by `seatbeltGitForms`, absent
 * paths included; without one, write denies are emitted only for existing
 * paths so `git init` can still create a repository's hooks and config.
 *
 * Every confined mode also denies LaunchServices (`lsopen`: `open x.app`
 * of a bundle built in the workspace starts the app OUTSIDE the sandbox,
 * where it read the credentials file), Apple Events (`appleevent-send`:
 * scripting another, unconfined app; macOS already refuses System Events,
 * this is defence in depth), the keychain daemons
 * ({@link DENIED_MACH_SERVICES}) and unix sockets of local daemons
 * (`localDaemonSocketDirs` in `@agentbrain-harness/sandbox`). Under `workspace-write` the workspace, the `.git`
 * node, the git dirs and their ancestors under a writable root are denied as
 * literals so none can be renamed away (`renameGuards`).
 * @param policy - file-effect policy to express as an SBPL profile.
 * @param options - deny-list environment/home overrides (tests).
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy, options: DenyPathOptions = {}): string[] {
  const forms = [
    '(version 1)',
    '(allow default)',
    '(deny lsopen)',
    '(deny appleevent-send)',
    `(deny mach-lookup ${DENIED_MACH_SERVICES.map(name => `(global-name ${sbplString(name)})`).join(' ')})`,
    // One clause per directory: several filters inside one `remote unix-socket` clause do not OR
    // (verified with sandbox-exec, only the first matched).
    `(deny network-outbound ${localDaemonSocketDirs({ ...options, platform: 'darwin' }).map(dir => `(remote unix-socket (subpath ${sbplString(dir)}))`).join(' ')})`,
    '(deny file-write*)',
    `(allow file-write* (literal ${sbplString('/dev/null')}))`,
  ]
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
    const workspace = canonicalPathDeep(policy.workspaceRoot)
    const layout = workspaceGitLayout(workspace)
    if (layout !== undefined) forms.push(...seatbeltGitForms(layout, workspace, roots))
    const writeDenied = hostConfigWriteDenyPaths(policy.workspaceRoot, options)
      .filter(path => layout !== undefined || statIfPresent(path) !== undefined)
      .map(path => `(subpath ${sbplString(path)})`)
    if (writeDenied.length > 0) forms.push(`(deny file-write* ${writeDenied.join(' ')})`)
    // Read denies match paths and a rename is a write: with the workspace at
    // the home, `mv ~/.ssh ~/s; cat ~/s/id_rsa` got past them. Each secret
    // and its ancestors under a writable root are write-denied literals, so
    // none can be moved away while files inside ordinary directories stay
    // writable.
    const secretGuards = renameGuards(secretReadDenyPaths(options), roots)
    if (secretGuards.length > 0) {
      forms.push(`(deny file-write* ${secretGuards.map(path => `(literal ${sbplString(path)})`).join(' ')})`)
    }
  }
  const readDenied = [
    ...secretReadDenyPaths(options).map(path => `(subpath ${sbplString(path)})`),
    ...secretReadDenyPrefixes(options).map(prefix => `(prefix ${sbplString(prefix)})`),
  ]
  forms.push(`(deny file-read* ${readDenied.join(' ')})`)
  // Last matching rule wins: the allow-listed paths stay readable inside a denied directory.
  forms.push(`(allow file-read* ${secretReadAllowPaths(options).map(path => `(subpath ${sbplString(path)})`).join(' ')})`)
  return ['-p', forms.join(' ')]
}
