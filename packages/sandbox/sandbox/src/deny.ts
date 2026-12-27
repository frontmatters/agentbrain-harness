/**
 * The confinement DENY lists shared by every enforcement dialect: the paths a
 * confined execution may not READ (secrets the harness and the user's tools
 * keep on disk) and the paths it may not WRITE even under a writable root
 * (host configuration and git hooks a later unconfined process would act on).
 *
 * Why reads are denied at all: `workspace-write` confinement is a write
 * boundary, but the harness's own HMAC grant for the browser cookie lives in
 * `$ABH_HOME/.credentials.yaml`. A confined command that can read that file
 * can sign its own cookie for `$ABH_WEB_URL` and drive the whole Host API
 * (security audit 2026-12). The same file holds provider API keys; the other
 * entries are the well-known homes of SSH keys, cloud and registry tokens,
 * and browser profiles (the launch token sits in browser history, and Firefox
 * stores cookies in plaintext).
 *
 * Why writes are denied under a writable root: the confined command must not
 * plant configuration that a later UNCONFINED process executes — the
 * harness's own home (`cordis.patch.yml`, profiles, credentials) and the
 * git metadata of the repository the workspace belongs to (`core.hooksPath`,
 * `core.fsmonitor` and friends run on the user's next `git` command). The
 * repository is resolved like git resolves it — through a linked worktree's
 * gitfile and `commondir` — and its git dirs are governed by an allow-list
 * (security audit 2026-12 follow-up: a planted `commondir`, a hooks dir that
 * did not exist yet, a rewritten gitfile and submodule hooks all ran a hook
 * under the earlier hooks/config deny list).
 *
 * The Seatbelt profile, the bwrap mounts and the in-process fs fence
 * (`@agentbrain-harness/fs-sandbox`) all derive from these two functions so
 * the dialects cannot drift. Every path is returned canonical (symlinks of
 * its existing ancestors resolved) because each enforcement layer compares
 * resolved paths. Absent paths are KEPT here — a rule for a path that does
 * not exist yet still protects the file created later where the dialect can
 * express that (Seatbelt, the fs fence); a dialect that can only act on
 * existing paths (bwrap mounts) filters with `existsSync` itself.
 *
 * `danger-full-access` bypasses confinement entirely, so none of this
 * applies to it; callers only consult these lists for confined modes.
 *
 * @module abh-sandbox/deny
 */

import { lstatSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { resolveAbhHome } from '@agentbrain-harness/home-paths'
import { canonicalPath } from './roots.ts'

/** Inputs for the deny-list derivation; every field defaults to the running process. */
export interface DenyPathOptions {
  /** Environment used for `$ABH_HOME`, `%APPDATA%` and `%LOCALAPPDATA%` (default `process.env`). */
  env?: Record<string, string | undefined>
  /** The user's home directory (default `os.homedir()`). */
  home?: string
  /** Platform whose well-known secret locations apply (default `process.platform`). */
  platform?: NodeJS.Platform
  /** User id for the Linux runtime dir `/run/user/<uid>` (default `process.getuid()`). */
  uid?: number
}

/**
 * Secret files and directories relative to the user's home, on every
 * platform. Only the credential store itself is listed where it is separable
 * from the tool's configuration: `~/.cargo/credentials.toml`, not `~/.cargo`;
 * `~/.gnupg/private-keys-v1.d` and `secring.gpg`, not `~/.gnupg`, so
 * `gpg --verify` keeps working (the gpg-agent socket is caught by the
 * local-daemon socket deny). Some files mix the two and are denied whole
 * because the credentials dominate: `~/.kube/config` usually embeds the
 * cluster tokens, so kubectl does not work inside the sandbox. A directory is
 * listed when the tool keeps its tokens inside it under changing names
 * (`~/.config/gcloud`, `~/.azure`) or documents no single credential file:
 * `~/.config/anthropic` has none, and API-key settings sit beside the other
 * files there, so the directory is denied whole.
 */
const HOME_SECRETS = [
  '.ssh',
  '.aws',
  '.azure',
  join('.gnupg', 'private-keys-v1.d'),
  join('.gnupg', 'secring.gpg'),
  join('.config', 'gh'),
  join('.config', 'hub'),
  join('.config', 'gcloud'),
  join('.config', 'anthropic'),
  join('.config', 'github-copilot'),
  join('.config', 'glab-cli', 'config.yml'),
  join('.config', 'rclone', 'rclone.conf'),
  join('.kube', 'config'),
  join('.codex', 'auth.json'),
  join('.claude', '.credentials.json'),
  join('.cache', 'huggingface', 'token'),
  join('.huggingface', 'token'),
  join('.wrangler', 'config', 'default.toml'),
  join('.config', 'netlify', 'config.json'),
  join('.cargo', 'credentials'),
  join('.cargo', 'credentials.toml'),
  join('.gem', 'credentials'),
  join('.terraform.d', 'credentials.tfrc.json'),
  '.vault-token',
  '.netrc',
  join('.docker', 'config.json'),
  '.npmrc',
  '.pypirc',
  '.pgpass',
  '.s3cfg',
  '.git-credentials',
] as const

/** macOS keychains and browser profiles (history, cookies) relative to the home. */
const DARWIN_HOME_SECRETS = [
  join('Library', 'Keychains'),
  ...['Google/Chrome', 'Chromium', 'BraveSoftware', 'Microsoft Edge', 'Arc', 'Firefox']
    .map(app => join('Library', 'Application Support', ...app.split('/'))),
  join('Library', 'Safari'),
  join('Library', 'Cookies'),
  join('Library', 'Preferences', 'netlify', 'config.json'),
] as const

/** Linux browser profiles relative to the home. */
const LINUX_HOME_SECRETS = [
  ...['google-chrome', 'chromium', 'BraveSoftware', 'microsoft-edge'].map(app => join('.config', app)),
  '.mozilla',
] as const

/** The harness-home files that hold secrets: the credentials document (grants, provider keys) and the home `.env`. */
const ABH_HOME_SECRETS = ['.credentials.yaml', '.env'] as const

/**
 * Canonicalize a path whose tail may not exist yet: resolve the deepest
 * existing ancestor and re-append the missing suffix. Enforcement layers
 * compare resolved paths (`/tmp` is `/private/tmp` on darwin), so a rule for
 * a not-yet-created file must still carry the resolved spelling of its
 * existing parent.
 * @param path - an absolute path; a path that is not absolute on this host
 *   (a foreign-platform spelling) is returned unchanged.
 * @returns the path with its existing ancestor resolved.
 */
export function canonicalPathDeep(path: string): string {
  if (!isAbsolute(path)) return path
  const resolved = canonicalPath(path)
  if (resolved !== path) return resolved
  const parent = dirname(path)
  if (parent === path) return path
  const canonicalParent = canonicalPathDeep(parent)
  return canonicalParent === parent ? path : join(canonicalParent, basename(path))
}

/**
 * The harness home a confined execution must not read secrets from or write
 * to — resolved exactly like the credentials provider and the shell's
 * `$ABH_HOME` (`$ABH_HOME`, else `~/.abh`).
 * @param options - environment and home overrides.
 * @returns the canonical harness home.
 */
export function confinedAbhHome(options: DenyPathOptions = {}): string {
  const env = options.env ?? process.env
  const fromEnv = env.ABH_HOME
  const home = fromEnv !== undefined && fromEnv.trim().length > 0
    ? resolveAbhHome(undefined, env)
    : join(options.home ?? homedir(), '.abh')
  return canonicalPathDeep(home)
}

/**
 * The paths a confined execution may not READ, in every confined mode.
 * @param options - environment, home and platform overrides.
 * @returns canonical, deduplicated paths; each denies the path and everything beneath it.
 */
export function secretReadDenyPaths(options: DenyPathOptions = {}): string[] {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  const abhHome = confinedAbhHome(options)
  const paths: string[] = [
    // The whole harness home, not only its secret files: bwrap can mask only a
    // path that exists at launch, so a credentials document the harness rewrites
    // (temp copy, then rename) during a run would surface again inside a
    // per-file mask. The file entries stay for a workspace inside the home,
    // where a profile cannot hide the directory. secretReadAllowPaths re-opens
    // the parts a confined command needs.
    abhHome,
    ...ABH_HOME_SECRETS.map(name => join(abhHome, name)),
    ...HOME_SECRETS.map(rel => join(home, rel)),
  ]
  if (platform === 'darwin') paths.push(...DARWIN_HOME_SECRETS.map(rel => join(home, rel)))
  if (platform === 'linux') paths.push(...LINUX_HOME_SECRETS.map(rel => join(home, rel)))
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA
    const appData = env.APPDATA
    if (localAppData !== undefined && localAppData.length > 0) {
      paths.push(win32.join(localAppData, 'Google', 'Chrome', 'User Data'))
      paths.push(win32.join(localAppData, 'Microsoft', 'Edge', 'User Data'))
    }
    if (appData !== undefined && appData.length > 0) {
      paths.push(win32.join(appData, 'Mozilla'))
      paths.push(win32.join(appData, 'GitHub CLI'))
    }
  }
  return [...new Set(paths.map(canonicalPathDeep))]
}

/**
 * Paths under a read-denied directory that a confined execution may still
 * READ (never write): the user skill directory in the harness home, whose
 * scripts a skill runs through the shell.
 * @param options - environment and home overrides.
 * @returns canonical paths; each re-opens the path and everything beneath it.
 */
export function secretReadAllowPaths(options: DenyPathOptions = {}): string[] {
  return [canonicalPathDeep(join(confinedAbhHome(options), 'skills'))]
}

/**
 * Name PREFIXES (an absolute path plus any suffix) a confined execution may
 * not read: every sibling whose name starts with `.credentials.yaml`. The
 * atomic writer (`@agentbrain-harness/atomic-write`) stages the full document
 * as `.credentials.yaml.<hex>.tmp` before the rename, and a crash leaves that
 * copy behind; the lock file and any editor backup share the prefix too.
 * @param options - environment and home overrides.
 * @returns canonical prefixes; a path is denied when it starts with one.
 */
export function secretReadDenyPrefixes(options: DenyPathOptions = {}): string[] {
  return [join(confinedAbhHome(options), '.credentials.yaml')]
}

/**
 * Directories whose unix sockets a confined command may not reach: local
 * daemons listen there and act OUTSIDE the sandbox (cmux's control socket,
 * ssh-agent, gpg-agent, Docker/colima, other agents' IPC sockets, and on
 * Linux the systemd user bus, which allows `systemd-run --user`). The
 * harness's own confined commands reach the host over TCP (`$ABH_WEB_URL`).
 * - darwin: the home, `/tmp`, `/var/tmp`, `/var/folders` and the user temp
 *   dir (system sockets under `/private/var/run` stay reachable, so DNS via
 *   `mDNSResponder` keeps working). Seatbelt denies connecting below them.
 * - linux: the per-user runtime dir (`$XDG_RUNTIME_DIR`, else
 *   `/run/user/<uid>`), which bwrap masks with an empty tmpfs. Abstract
 *   sockets and sockets elsewhere (the home, `/var/run/docker.sock`, and
 *   `/tmp` under read-only) stay reachable there; bwrap has no path filter
 *   for `connect(2)`, and `--unshare-net` would also cut ordinary network.
 * @param options - environment, home and platform overrides.
 * @returns canonical directories (existing or not).
 */
export function localDaemonSocketDirs(options: DenyPathOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    return [...new Set([options.home ?? homedir(), '/tmp', '/var/tmp', '/var/folders', tmpdir()].map(canonicalPathDeep))]
  }
  if (platform !== 'linux') return []
  const env = options.env ?? process.env
  const runtime = env.XDG_RUNTIME_DIR
  const uid = options.uid ?? process.getuid?.()
  return [...new Set([
    ...runtime !== undefined && isAbsolute(runtime) ? [runtime] : [],
    ...uid === undefined ? [] : [`/run/user/${uid}`],
  ].map(canonicalPathDeep))]
}

/**
 * A workspace repository's git metadata, resolved WITHOUT spawning git (the
 * confinement wrap is synchronous and runs per command). `dotGit` is the node
 * git discovers from the workspace — a directory, or in a linked worktree a
 * gitfile (`gitdir: …`); `gitDir` is `$GIT_DIR` (the per-worktree directory
 * under `<common>/worktrees/<name>` for a linked worktree) and `commonDir`
 * is `$GIT_COMMON_DIR` (from `<gitDir>/commondir`, else the git dir itself).
 * Both are absent when the gitfile cannot be read or parsed; the `.git` node
 * itself is still protected then.
 */
export interface WorkspaceGitLayout {
  /** The `.git` node (directory or gitfile) as spelled beside the repository root, its parent canonical. */
  dotGit: string
  /** Whether `dotGit` is a gitfile (linked worktree / submodule checkout) rather than a directory. */
  dotGitIsFile: boolean
  /** The canonical per-worktree git dir, when resolvable. */
  gitDir?: string
  /** The canonical common dir, when resolvable; equals `gitDir` for a main checkout. */
  commonDir?: string
}

/**
 * The entries directly inside a git dir (per-worktree or common) that
 * ordinary `git add/commit/checkout/branch/stash/merge/rebase/fetch/gc` write.
 * Everything else in a git dir is write-denied under a writable root: an
 * ALLOW-list rather than a deny list, because git keeps growing ways to turn
 * a metadata file into code execution on the owner's next unconfined `git`
 * (`config`, `config.worktree`, `hooks/`, `commondir`, a `core.hooksPath`
 * directory parked inside the git dir, `worktrees/<name>/commondir` of
 * another checkout) and a deny list silently misses the next one.
 * `info/` stays writable (`exclude`, `sparse-checkout`); `info/attributes`
 * can only select drivers the (denied) config already defines.
 */
export const GIT_WRITABLE_DIRS = [
  'objects', 'refs', 'logs', 'info', 'lfs', 'rr-cache', 'reftable',
  'rebase-merge', 'rebase-apply', 'sequencer', 'NOTES_MERGE_WORKTREE', 'fsmonitor--daemon',
  // Submodule repositories: writable for `git submodule update`, with their
  // own hooks and config re-denied by GIT_MODULES_GUARD.
  'modules',
] as const

/** Files directly inside a git dir that ordinary commands write; each also with its `.lock` sibling. */
export const GIT_WRITABLE_FILES = [
  'index', 'HEAD', 'ORIG_HEAD', 'FETCH_HEAD', 'MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'MERGE_RR',
  'MERGE_AUTOSTASH', 'AUTO_MERGE', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD',
  'BISECT_LOG', 'BISECT_START', 'BISECT_TERMS', 'BISECT_NAMES', 'BISECT_EXPECTED_REV',
  'BISECT_ANCESTORS_OK', 'BISECT_HEAD', 'BISECT_FIRST_PARENT', 'BISECT_RUN',
  'COMMIT_EDITMSG', 'TAG_EDITMSG', 'SQUASH_MSG', 'NOTES_MERGE_PARTIAL', 'NOTES_MERGE_REF',
  // `packed-refs.new` is the staging file `pack-refs`, `gc` and deleting a packed ref write before the rename.
  'packed-refs', 'packed-refs.new', 'shallow', 'gc.pid', 'gc.log',
] as const

/** Name prefixes of transient files git creates directly inside a git dir (temporary indexes). */
export const GIT_WRITABLE_PREFIXES = ['index.stash.', 'next-index-', 'sharedindex.'] as const

/**
 * The git-dir entries that redirect or configure the owner's next unconfined
 * `git`: denied explicitly AFTER the allow-list as a second guard (and the
 * only guard a mount-based dialect can place on an existing tree).
 */
export const GIT_HOST_CONFIG_NAMES = ['config', 'config.worktree', 'commondir', 'gitdir', 'hooks'] as const

/** The {@link GIT_HOST_CONFIG_NAMES} that are directories: denied with everything beneath them. */
export const GIT_HOST_CONFIG_DIRS = ['hooks'] as const

/**
 * Relative to any protected git dir: a submodule repository's hooks directory
 * (and anything beneath it), config, worktree config, commondir or gitdir
 * file, at any nesting depth under `modules/`. Submodules live under the
 * common dir in a main checkout and under `<common>/worktrees/<name>/modules`
 * for a linked worktree, so the guard applies to every protected git dir.
 */
export const GIT_MODULES_GUARD = new RegExp(`^modules/${gitModulesGuardSource()}`)

/**
 * The submodule guard as a POSIX ERE fragment, built from
 * {@link GIT_HOST_CONFIG_NAMES}: the part after `<git dir>/modules/`. Plain
 * groups only, so the same text serves JavaScript (the fs fence) and SBPL
 * regex filters (Seatbelt).
 * @returns the fragment, anchored at its end.
 */
export function gitModulesGuardSource(): string {
  const escape = (name: string) => name.replaceAll('.', String.raw`\.`)
  const alternatives = GIT_HOST_CONFIG_NAMES.map(name =>
    (GIT_HOST_CONFIG_DIRS as readonly string[]).includes(name) ? `${escape(name)}(/.*)?` : escape(name))
  return `(.+/)?(${alternatives.join('|')})$`
}

/** Stat without throwing; `undefined` when absent or unreachable. */
function lstatIfPresent(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path)
  } catch {
    // Absent or unreachable: no repository node here.
    return undefined
  }
}

/** Read a small git pointer file (`gitdir: …`, `commondir`), `undefined` when unreadable. */
function readPointer(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    // Absent or unreadable: the pointer does not apply.
    return undefined
  }
}

/**
 * Find the repository git would discover from `workspaceRoot` (the
 * workspace itself or its nearest ancestor holding a `.git` node) and
 * resolve its git dir and common dir by reading the gitfile and `commondir`
 * exactly as git does, without spawning git.
 * @param workspaceRoot - the policy's workspace root.
 * @returns the layout, or `undefined` when no ancestor holds a `.git` node.
 */
export function workspaceGitLayout(workspaceRoot: string): WorkspaceGitLayout | undefined {
  let dir = canonicalPathDeep(workspaceRoot)
  while (true) {
    const dotGit = join(dir, '.git')
    const info = lstatIfPresent(dotGit)
    if (info !== undefined) return layoutOf(dotGit)
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/** Resolve the git dir and common dir behind one existing `.git` node. */
function layoutOf(dotGit: string): WorkspaceGitLayout {
  let isDirectory = false
  try {
    isDirectory = statSync(dotGit).isDirectory()
  } catch {
    // A dangling symlink: treat as a gitfile-shaped node with no resolvable git dir.
  }
  let gitDir: string | undefined
  if (isDirectory) {
    gitDir = canonicalPathDeep(dotGit)
  } else {
    const match = /^gitdir:\s*(.+)$/.exec(readPointer(dotGit) ?? '')
    if (match !== null) gitDir = canonicalPathDeep(resolve(dirname(dotGit), (match[1] as string).trim()))
  }
  if (gitDir === undefined) return { dotGit, dotGitIsFile: !isDirectory }
  const common = readPointer(join(gitDir, 'commondir'))
  const commonDir = common === undefined || common.length === 0 ? gitDir : canonicalPathDeep(resolve(gitDir, common))
  return { dotGit, dotGitIsFile: !isDirectory, gitDir, commonDir }
}

/**
 * The git dirs a write ban applies to, common dir first (so a per-worktree
 * git dir nested under `<common>/worktrees/` is listed after its container).
 * @param layout - the resolved repository layout.
 * @returns the distinct canonical git dirs.
 */
export function protectedGitDirs(layout: WorkspaceGitLayout | undefined): string[] {
  if (layout === undefined) return []
  return [...new Set([layout.commonDir, layout.gitDir].filter((dir): dir is string => dir !== undefined))]
}

/**
 * The paths a confined execution may not WRITE even when they lie under one
 * of its writable roots: the harness home, and the configuration of the
 * repository the workspace belongs to — `config`, `config.worktree`,
 * `hooks`, `commondir` and `gitdir` of its git dir and its common dir (a
 * linked worktree's gitfile points at both). Without a repository the
 * workspace's would-be `.git/hooks` and `.git/config` are listed so the fs
 * fence still refuses them; a mount dialect only acts on existing paths.
 * The rest of the git dir is governed by the allow-list
 * ({@link isGitMetadataWriteDenied}); the `.git` node itself by
 * {@link WorkspaceGitLayout.dotGit}.
 * @param workspaceRoot - the policy's workspace root.
 * @param options - environment and home overrides.
 * @returns canonical, deduplicated paths; each denies the path and everything beneath it.
 */
export function hostConfigWriteDenyPaths(workspaceRoot: string, options: DenyPathOptions = {}): string[] {
  const root = canonicalPathDeep(workspaceRoot)
  const gitDirs = protectedGitDirs(workspaceGitLayout(root))
  const guarded = gitDirs.length === 0
    ? [join(root, '.git', 'hooks'), join(root, '.git', 'config')]
    : gitDirs.flatMap(dir => GIT_HOST_CONFIG_NAMES.map(name => join(dir, name)))
  return [...new Set([confinedAbhHome(options), ...guarded.map(canonicalPathDeep)])]
}

/**
 * Whether names compare case-insensitively on this platform's default filesystems.
 * @param platform - the Node platform to answer for.
 * @returns true on macOS and Windows, false elsewhere.
 */
export function foldsCase(platform: NodeJS.Platform): boolean {
  return platform === 'darwin' || platform === 'win32'
}

/**
 * Whether canonical `path` is `root` or lies beneath it, purely lexically.
 * @param path - the canonical path.
 * @param root - the canonical root.
 * @param fold - compare case-insensitively (see {@link foldsCase}).
 * @returns whether `path` is `root` or a descendant of it.
 */
export function lexicallyUnder(path: string, root: string, fold: boolean): boolean {
  const a = fold ? path.toLowerCase() : path
  const b = fold ? root.toLowerCase() : root
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep)
}

/**
 * Whether canonical `path` is a secret the confined side must not read: under
 * a {@link secretReadDenyPaths} root or named with a
 * {@link secretReadDenyPrefixes} prefix, folding case where the platform does.
 * Lexical only, so callers canonicalise (realpath) first.
 * @param path - the canonical path.
 * @param options - environment, home and platform overrides.
 * @returns whether reading `path` is denied.
 */
export function isSecretReadPath(path: string, options: DenyPathOptions = {}): boolean {
  const fold = foldsCase(options.platform ?? process.platform)
  const subject = fold ? path.toLowerCase() : path
  if (secretReadAllowPaths(options).some(root => lexicallyUnder(path, root, fold))) return false
  return secretReadDenyPaths(options).some(root => lexicallyUnder(path, root, fold))
    || secretReadDenyPrefixes(options).some(prefix => subject.startsWith(fold ? prefix.toLowerCase() : prefix))
}

/**
 * Whether a write to canonical `path` touches protected git metadata: the
 * `.git` node itself, anything in a protected git dir outside the
 * {@link GIT_WRITABLE_DIRS} / {@link GIT_WRITABLE_FILES} /
 * {@link GIT_WRITABLE_PREFIXES} allow-list (judged against the DEEPEST
 * containing git dir, so a linked worktree's own `HEAD` stays writable while
 * the rest of `<common>/worktrees/` is not), or a submodule's hooks/config
 * ({@link GIT_MODULES_GUARD}). Names are compared case-folded on darwin and
 * win32, whose default filesystems treat `CONFIG` as `config`.
 * @param path - the canonical write target.
 * @param layout - the workspace repository layout (`workspaceGitLayout`).
 * @param platform - the host platform (default `process.platform`).
 * @returns whether the write must be refused.
 */
export function isGitMetadataWriteDenied(
  path: string,
  layout: WorkspaceGitLayout | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (layout === undefined) return false
  const fold = foldsCase(platform)
  const same = (a: string, b: string) => (fold ? a.toLowerCase() === b.toLowerCase() : a === b)
  if (same(path, layout.dotGit)) return true
  const containing = protectedGitDirs(layout)
    .filter(dir => lexicallyUnder(path, dir, fold))
    .sort((a, b) => b.length - a.length)[0]
  if (containing === undefined) return false
  const rel = relative(fold ? containing.toLowerCase() : containing, fold ? path.toLowerCase() : path).split(sep).join('/')
  if (rel === '') return true
  if (GIT_MODULES_GUARD.test(rel)) return true
  const [head = '', ...rest] = rel.split('/')
  if (GIT_WRITABLE_DIRS.some(name => same(head, name))) return false
  if (rest.length > 0) return true
  const name = head.endsWith('.lock') ? head.slice(0, -'.lock'.length) : head
  if (GIT_WRITABLE_FILES.some(file => same(name, file))) return false
  return !GIT_WRITABLE_PREFIXES.some(prefix => (fold ? head.toLowerCase().startsWith(prefix.toLowerCase()) : head.startsWith(prefix)))
}
