/**
 * LocalSandboxProvider tests. No real runner is assumed to exist on the test
 * host: `runnerCommand` injects deterministic runner argvs, and `internals`
 * injects probe verdicts plus fake Landlock launcher / `sandbox-exec`
 * scripts, so profile dialects, ladder selection, verdict caching,
 * probe-report parsing, per-rung denial signatures, and fail-closed behavior
 * are all exercised through the real `confine()` path.
 */

import { mkdirSync, mkdtempSync, rmSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@agentbrain-harness/cordis'
import { LAUNCHER_FAILURE_EXIT } from '@agentbrain-harness/node-addon-landlock-run'
import { SANDBOX_UNAVAILABLE, SandboxUnavailableError, localDaemonSocketDirs, secretReadAllowPaths, secretReadDenyPaths, secretReadDenyPrefixes } from '@agentbrain-harness/sandbox'
import type { DenyPathOptions, SandboxPolicy } from '@agentbrain-harness/sandbox'
import {
  LocalSandboxProvider,
} from '@agentbrain-harness/sandbox-local'
import type { Config } from '@agentbrain-harness/sandbox-local'
import { bwrapProfileArgs, landlockProfileArgs, seatbeltProfileArgs } from '../src/profiles.ts'

const RO: SandboxPolicy = { mode: 'read-only', workspaceRoot: '/ws' }
const WW: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: '/ws' }

/**
 * Deny-list inputs pinned to an EMPTY temp home with a missing harness home:
 * every secret path is absent, so the base dialects are asserted exactly
 * without depending on what the test host keeps in its real home.
 */
const EMPTY_HOME = realpathSync(mkdtempSync(join(tmpdir(), 'abh-empty-home-')))
// A uid without a /run/user dir, so the exact-argv bwrap specs hold on Linux hosts too.
const NO_SECRETS = { home: EMPTY_HOME, env: { ABH_HOME: join(EMPTY_HOME, '.abh') }, platform: 'linux' as const, uid: 2_147_483_000 }

async function setup(config: Config = {}, internals: LocalSandboxProvider['internals'] = {}) {
  const ctx = new Context()
  await ctx.plugin(LocalSandboxProvider, config)
  const sandbox = ctx.sandbox as LocalSandboxProvider
  sandbox.internals = internals
  return { ctx, sandbox }
}

/**
 * A path inside a fresh temp dir where no file is written, pinning the
 * built-entry `existsSync` check to false. Without it the resolution depends on
 * whether the checkout has run `build:lib:host`, which emits
 * `sandbox-windows-acl/lib/runner.js`.
 */
function absentRunnerEntry(): string {
  return join(mkdtempSync(join(tmpdir(), 'abh-absent-acl-entry-')), 'runner.js')
}

/** Write an executable fake `landlock-run` that answers `--probe` with `report`. */
function fakeLauncher(report = 'landlock: fully enforced'): string {
  const dir = mkdtempSync(join(tmpdir(), 'abh-fake-landlock-'))
  const launcher = join(dir, 'landlock-run')
  writeFileSync(launcher, `#!/bin/sh\nif [ "$1" = "--probe" ]; then echo "${report}"; exit 0; fi\nexit ${LAUNCHER_FAILURE_EXIT}\n`, { mode: 0o755 })
  return launcher
}

/** Write an executable fake `sandbox-exec` that exits `status` for any invocation. */
function fakeSeatbeltExec(status: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'abh-fake-seatbelt-'))
  const exec = join(dir, 'sandbox-exec')
  writeFileSync(exec, `#!/bin/sh\nexit ${status}\n`, { mode: 0o755 })
  return exec
}

/** The seatbelt read-only profile — every seatbelt profile starts with these forms. */
/** The Seatbelt forms every confined profile starts with, for one deny-list home. */
function seatbeltBase(home: string): string {
  const sockets = localDaemonSocketDirs({ home, platform: 'darwin' })
  return '(version 1) (allow default) (deny lsopen) (deny appleevent-send) '
    + '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc")) '
    + `(deny network-outbound ${sockets.map(dir => `(remote unix-socket (subpath "${dir}"))`).join(' ')}) `
    + '(deny file-write*) (allow file-write* (literal "/dev/null"))'
}

/**
 * The trailing Seatbelt read forms for one deny-list input: the deny (every
 * candidate path, present or not, plus the name prefixes), then the allow that
 * re-opens the skill directory inside the denied harness home.
 */
function readDenyForm(options: DenyPathOptions): string {
  const subpaths = secretReadDenyPaths(options).map(path => `(subpath "${path}")`)
  const prefixes = secretReadDenyPrefixes(options).map(prefix => `(prefix "${prefix}")`)
  const allows = secretReadAllowPaths(options).map(path => `(subpath "${path}")`)
  return `(deny file-read* ${[...subpaths, ...prefixes].join(' ')}) (allow file-read* ${allows.join(' ')})`
}

describe('profile dialects', () => {
  it('bwrap read-only: whole tree read-only with fresh /dev and private PID-scoped /proc, no writable mounts', () => {
    expect(bwrapProfileArgs(RO, NO_SECRETS)).toEqual(['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--unshare-user-try', '--proc', '/proc', '--die-with-parent'])
  })

  it('bwrap workspace-write: adds an ephemeral /tmp and rebinds the workspace root', () => {
    expect(bwrapProfileArgs(WW, NO_SECRETS)).toEqual([
      '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--unshare-user-try', '--proc', '/proc', '--die-with-parent',
      '--tmpfs', '/tmp', '--bind', '/ws', '/ws',
    ])
  })

  it('landlock read-only: readable tree plus a writable /dev/null, nothing else', () => {
    // /dev/null specifically, NOT /dev: a whole-/dev grant would let confined
    // commands write real host paths beneath it (/dev/shm) under read-only.
    expect(landlockProfileArgs(RO)).toEqual(['--ro', '/', '--rw', '/dev/null'])
  })

  it('landlock workspace-write: adds the host /tmp and the workspace root', () => {
    expect(landlockProfileArgs(WW)).toEqual(['--ro', '/', '--rw', '/dev/null', '--rw', '/tmp', '--rw', '/ws'])
  })

  it('seatbelt read-only: allow-default with every file write denied except the /dev/null literal', () => {
    expect(seatbeltProfileArgs(RO, NO_SECRETS)).toEqual(['-p', `${seatbeltBase(NO_SECRETS.home)} ${readDenyForm(NO_SECRETS)}`])
  })

  it('seatbelt workspace-write: one more allow for the canonicalized workspace root, /tmp, and the user temp dir', () => {
    // `/ws` does not exist, so it is granted as spelled (the canonicalization
    // fallback); `/tmp` and `os.tmpdir()` exist everywhere and are granted
    // CANONICALIZED — Seatbelt matches resolved paths (`/tmp` IS
    // `/private/tmp` on macOS), and both collapse to one grant on hosts
    // where they resolve to the same directory.
    const roots = [...new Set(['/ws', realpathSync('/tmp'), realpathSync(tmpdir())])]
    const allow = `(allow file-write* ${roots.map(root => `(subpath "${root}")`).join(' ')})`
    // Absent write-denied paths emit no write deny (bwrap and `git init` parity); read denies stay.
    // The test home lives under the writable temp dir, so its secret paths
    // also get rename guards: literals for each secret and its ancestors.
    const profile = seatbeltProfileArgs(WW, NO_SECRETS)[1] as string
    const guard = / \(deny file-write\* ((?:\(literal "[^"]*"\) ?)+)\)/.exec(profile)
    const guarded = [...(guard?.[1] ?? '').matchAll(/"([^"]*)"/g)].map(match => match[1] as string)
    expect(guarded.length).toBeGreaterThan(0)
    for (const path of guarded) expect(NO_SECRETS.home.startsWith(path) || path.startsWith(`${NO_SECRETS.home}/`)).toBe(true)
    expect(profile.replace(guard?.[0] ?? '', '')).toBe(`${seatbeltBase(NO_SECRETS.home)} ${allow} ${readDenyForm(NO_SECRETS)}`)
  })

  it('seatbelt workspace-write dedups a workspace root that already IS the temp dir', () => {
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: tmpdir() })[1] as string
    const grant = `(subpath "${realpathSync(tmpdir())}")`
    const allowForm = profile.slice(profile.indexOf('(allow file-write* (subpath'))
    expect(allowForm.slice(0, allowForm.indexOf(')) ') + 2).split(grant)).toHaveLength(2)
  })
})

describe('deny lists in the profile dialects', () => {
  const created: string[] = []
  afterAll(() => {
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /**
   * A populated home that is ALSO the workspace (the riskiest layout: every
   * secret lies under the writable root): `.ssh` (directory), `.netrc`
   * (file), the harness home with its credentials and `.env`, and a git
   * repository with hooks and config. `.aws` stays absent.
   */
  function populatedHome() {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'abh-deny-home-')))
    created.push(home)
    const abh = join(home, '.abh')
    mkdirSync(join(home, '.ssh'))
    writeFileSync(join(home, '.ssh', 'id_x'), 'key')
    writeFileSync(join(home, '.netrc'), 'machine x')
    mkdirSync(abh)
    writeFileSync(join(abh, '.credentials.yaml'), 'grant')
    writeFileSync(join(abh, '.env'), 'X=1')
    mkdirSync(join(home, '.git', 'hooks'), { recursive: true })
    writeFileSync(join(home, '.git', 'config'), '[core]')
    const options = { home, env: { ABH_HOME: abh }, platform: 'linux' as const }
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: home }
    return { home, abh, options, policy }
  }

  /** Index of the first `[flag, ...rest]` run inside `args`, or -1. */
  function indexOfRun(args: readonly string[], run: readonly string[]): number {
    return args.findIndex((_, start) => run.every((part, offset) => args[start + offset] === part))
  }

  it('bwrap workspace-write: pins .git, re-binds hooks/config/harness home read-only and masks secrets, all AFTER the workspace bind', () => {
    const { home, abh, options, policy } = populatedHome()
    const args = bwrapProfileArgs(policy, options)
    const workspaceBind = indexOfRun(args, ['--bind', home, home])
    expect(workspaceBind).toBeGreaterThan(-1)
    const later = [
      ['--bind', join(home, '.git'), join(home, '.git')],
      ['--ro-bind', join(home, '.git', 'hooks'), join(home, '.git', 'hooks')],
      ['--ro-bind', join(home, '.git', 'config'), join(home, '.git', 'config')],
      ['--ro-bind', abh, abh],
      ['--tmpfs', join(home, '.ssh')],
      ['--ro-bind', '/dev/null', join(home, '.netrc')],
      ['--tmpfs', abh],
    ]
    for (const run of later) expect([run, indexOfRun(args, run) > workspaceBind]).toEqual([run, true])
    // The harness home is re-bound read-only BEFORE the empty tmpfs hides all of it;
    // its secret files need no masks of their own inside it.
    expect(indexOfRun(args, ['--ro-bind', abh, abh])).toBeLessThan(indexOfRun(args, ['--tmpfs', abh]))
    expect(args).not.toContain(join(abh, '.credentials.yaml'))
    expect(args).not.toContain(join(abh, '.env'))
    // Absent paths produce no mount (bwrap cannot mount over a missing target).
    expect(args).not.toContain(join(home, '.aws'))
    // The PID namespace stays (commit 323b7ea59b).
    expect(args).toContain('--unshare-pid')
    // A user namespace where the host allows one, so root without CAP_SYS_ADMIN (a container) can confine too.
    expect(args).toContain('--unshare-user-try')
  })

  it('bwrap workspace-write: masks a missing hooks dir with a read-only tmpfs, re-binds parked hooks, submodule config and every staged credentials copy (W3, W5, R12)', () => {
    const { home, abh, options, policy } = populatedHome()
    const git = join(home, '.git')
    rmSync(join(git, 'hooks'), { recursive: true })
    mkdirSync(join(git, 'abh-hooks'))
    mkdirSync(join(git, 'objects'))
    writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main')
    mkdirSync(join(git, 'modules', 'a', 'b', 'hooks'), { recursive: true })
    writeFileSync(join(git, 'modules', 'a', 'b', 'config'), '[core]')
    writeFileSync(join(abh, '.credentials.yaml.0a1b2c.tmp'), 'grant')
    const args = bwrapProfileArgs(policy, options)
    const gitBind = indexOfRun(args, ['--bind', git, git])
    expect(gitBind).toBeGreaterThan(indexOfRun(args, ['--bind', home, home]))
    for (const run of [
      ['--tmpfs', join(git, 'hooks'), '--remount-ro', join(git, 'hooks')],
      ['--ro-bind', join(git, 'abh-hooks'), join(git, 'abh-hooks')],
      ['--ro-bind', join(git, 'config'), join(git, 'config')],
      ['--ro-bind', join(git, 'modules', 'a', 'b', 'hooks'), join(git, 'modules', 'a', 'b', 'hooks')],
      ['--ro-bind', join(git, 'modules', 'a', 'b', 'config'), join(git, 'modules', 'a', 'b', 'config')],
      ['--tmpfs', abh],
    ]) {
      expect([run, indexOfRun(args, run) > gitBind]).toEqual([run, true])
    }
    // A staged credentials copy is hidden with the whole harness home, not mounted over.
    expect(args).not.toContain(join(abh, '.credentials.yaml.0a1b2c.tmp'))
    // The allow-list stays writable: no read-only bind over objects or HEAD, and no duplicate config bind.
    expect(args).not.toContain(join(git, 'objects'))
    expect(args).not.toContain(join(git, 'HEAD'))
    expect(args.filter(arg => arg === join(git, 'config'))).toHaveLength(2)
  })

  it('bwrap workspace-write in a linked worktree: the gitfile is read-only; a workspace holding the main repository gets worktrees/ read-only (W4)', () => {
    const { home, options } = populatedHome()
    const common = join(home, '.git')
    const gitDir = join(common, 'worktrees', 'feature')
    const worktree = join(home, 'feature')
    mkdirSync(gitDir, { recursive: true })
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`)
    writeFileSync(join(gitDir, 'commondir'), '../..\n')
    writeFileSync(join(gitDir, 'gitdir'), `${join(worktree, '.git')}\n`)
    // Workspace = the worktree: only the gitfile lies under the bind, and it is re-bound read-only.
    const alone = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: worktree }, options)
    expect(indexOfRun(alone, ['--ro-bind', join(worktree, '.git'), join(worktree, '.git')])).toBeGreaterThan(indexOfRun(alone, ['--bind', worktree, worktree]))
    expect(alone).not.toContain(gitDir)
    // Workspace = the home holding the main repository: every per-worktree git dir (commondir, gitdir) is read-only.
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: home }, options)
    expect(indexOfRun(args, ['--ro-bind', join(common, 'worktrees'), join(common, 'worktrees')])).toBeGreaterThan(indexOfRun(args, ['--bind', common, common]))
  })

  it('bwrap workspace-write: re-binds per-worktree submodule guards (W7) and fails closed past the walk depth', () => {
    const { home, options, policy } = populatedHome()
    const git = join(home, '.git')
    const deep = join(git, 'modules', ...Array.from({ length: 10 }, (_, i) => `n${i}`))
    mkdirSync(deep, { recursive: true })
    const wtModules = join(git, 'worktrees', 'w', 'modules', 'lib')
    mkdirSync(join(wtModules, 'hooks'), { recursive: true })
    writeFileSync(join(wtModules, 'config'), '[core]')
    const worktree = join(home, 'w')
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(git, 'worktrees', 'w')}\n`)
    writeFileSync(join(git, 'worktrees', 'w', 'commondir'), '../..\n')
    const main = bwrapProfileArgs(policy, options)
    // Past the depth bound the remaining subtree is bound read-only whole.
    expect(main.some((arg, i) => arg === '--ro-bind' && deep.startsWith(main[i + 1] ?? '\0') && (main[i + 1] ?? '').startsWith(join(git, 'modules')))).toBe(true)
    // A workspace holding both: the per-worktree git dir is under worktrees/ (read-only); the worktree alone: its gitfile only.
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: home }, options)
    expect(indexOfRun(args, ['--ro-bind', join(git, 'worktrees'), join(git, 'worktrees')])).toBeGreaterThan(-1)
  })

  it('seatbelt workspace-write: the workspace and every git-dir ancestor under a writable root are rename-guarded literals (W6)', () => {
    const { home, options } = populatedHome()
    const repo = join(home, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    const workspace = join(repo, 'pkg')
    mkdirSync(workspace)
    // populatedHome lives under the temp dir, a writable root: every ancestor up to it is guarded.
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: workspace }, options)[1] as string
    for (const path of [workspace, repo, join(repo, '.git'), home]) expect(profile).toContain(`(literal "${path}")`)
    expect(profile).toContain(`(literal "${realpathSync(tmpdir())}")`)
    expect(profile).toContain(`(regex #"^${join(repo, '.git', 'modules').replaceAll('.', String.raw`\.`)}/`)
  })

  it('bwrap masks the per-user runtime dir ($XDG_RUNTIME_DIR) with an empty tmpfs in every mode (I1)', () => {
    const { home, options, policy } = populatedHome()
    const runtime = realpathSync(mkdtempSync(join(tmpdir(), 'abh-deny-runtime-')))
    created.push(runtime)
    const withRuntime = { ...options, env: { ...options.env, XDG_RUNTIME_DIR: runtime }, uid: 2_147_483_000 }
    for (const mode of ['read-only', 'workspace-write'] as const) {
      const args = bwrapProfileArgs({ ...policy, mode }, withRuntime)
      expect([mode, indexOfRun(args, ['--tmpfs', runtime]) > -1]).toEqual([mode, true])
    }
    // An absent runtime dir is not mounted (bwrap cannot create it under root-owned /run/user).
    expect(bwrapProfileArgs(policy, { ...options, env: { ...options.env, XDG_RUNTIME_DIR: join(runtime, 'absent') }, uid: 2_147_483_000 })).not.toContain(join(runtime, 'absent'))
    expect(home).not.toBe(runtime)
  })

  it('bwrap finds the hooks and config of submodules NAMED info and refs (I2)', () => {
    const { home, options, policy } = populatedHome()
    const modules = join(home, '.git', 'modules')
    for (const name of ['info', 'refs', 'outer/refs']) {
      const repo = join(modules, name)
      mkdirSync(join(repo, 'hooks'), { recursive: true })
      mkdirSync(join(repo, 'refs'), { recursive: true })
      writeFileSync(join(repo, 'HEAD'), 'ref: refs/heads/main')
      writeFileSync(join(repo, 'config'), '[core]')
    }
    // A repository's own refs/ data dir is still skipped: no guard inside it.
    mkdirSync(join(modules, 'info', 'refs', 'hooks'), { recursive: true })
    const args = bwrapProfileArgs(policy, options)
    for (const name of ['info', 'refs', 'outer/refs']) {
      for (const guard of ['hooks', 'config']) {
        const path = join(modules, name, guard)
        expect([path, indexOfRun(args, ['--ro-bind', path, path]) > -1]).toEqual([path, true])
      }
    }
    expect(args).not.toContain(join(modules, 'info', 'refs', 'hooks'))
  })

  it('bwrap read-only: masks the secrets, adds no writable bind', () => {
    const { home, abh, options } = populatedHome()
    const args = bwrapProfileArgs({ mode: 'read-only', workspaceRoot: home }, options)
    expect(indexOfRun(args, ['--tmpfs', join(home, '.ssh')])).toBeGreaterThan(-1)
    expect(indexOfRun(args, ['--tmpfs', abh])).toBeGreaterThan(-1)
    expect(args).not.toContain('--bind')
  })

  it('bwrap hides the whole harness home and re-binds only its skill directory read-only', () => {
    // A per-file mask covers only names present at launch: a credentials
    // document the harness rewrites (temp copy, then rename) during the run
    // surfaced again. The empty tmpfs hides the directory and anything new in it.
    const { home, abh, options } = populatedHome()
    mkdirSync(join(abh, 'skills', 'demo'), { recursive: true })
    const args = bwrapProfileArgs({ mode: 'read-only', workspaceRoot: home }, options)
    const mask = indexOfRun(args, ['--tmpfs', abh])
    expect(mask).toBeGreaterThan(-1)
    const skills = indexOfRun(args, ['--ro-bind', join(abh, 'skills'), join(abh, 'skills')])
    expect(skills).toBeGreaterThan(mask)
    // The mask is an empty tmpfs: remounted read-only AFTER the skill bind, so a
    // write into the hidden home fails instead of landing in the throwaway tmpfs.
    expect(indexOfRun(args, ['--remount-ro', abh])).toBeGreaterThan(skills)
  })

  it('bwrap leaves a harness home that holds the workspace unmasked and masks its secret files instead', () => {
    const { abh, options } = populatedHome()
    const workspace = join(abh, 'work')
    mkdirSync(workspace)
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: workspace }, options)
    expect(indexOfRun(args, ['--tmpfs', abh])).toBe(-1)
    expect(indexOfRun(args, ['--ro-bind', '/dev/null', join(abh, '.credentials.yaml')])).toBeGreaterThan(-1)
  })

  it('seatbelt workspace-write: write and read denies FOLLOW the allows (the last matching rule wins)', () => {
    const { home, abh, options, policy } = populatedHome()
    const profile = seatbeltProfileArgs(policy, options)[1] as string
    const gitDir = join(home, '.git')
    const readDeny = readDenyForm(options)
    for (const secret of [join(abh, '.credentials.yaml'), join(abh, '.env'), join(home, '.ssh'), join(home, '.netrc'), join(home, '.aws')]) {
      expect(readDeny).toContain(`(subpath "${secret}")`)
    }
    expect(readDeny).toContain(`(prefix "${join(abh, '.credentials.yaml')}")`)
    const allow = profile.indexOf('(allow file-write* (subpath')
    expect(allow).toBeGreaterThan(-1)
    // The git dir is denied wholesale, then its allow-list re-granted, then the guards close it.
    const gitDeny = profile.indexOf(`(deny file-write* (subpath "${gitDir}"))`)
    const gitAllow = profile.indexOf(`(allow file-write* (subpath "${join(gitDir, 'objects')}")`)
    const guards = profile.indexOf(`(deny file-write* (literal "${gitDir}")`)
    expect(gitDeny).toBeGreaterThan(allow)
    expect(gitAllow).toBeGreaterThan(gitDeny)
    expect(guards).toBeGreaterThan(gitAllow)
    for (const name of ['config', 'config.worktree', 'commondir', 'gitdir', 'hooks']) {
      expect(profile.slice(guards)).toContain(`(subpath "${join(gitDir, name)}")`)
    }
    expect(profile.slice(guards)).toContain(`(regex #"^${join(gitDir, 'modules').replaceAll('.', String.raw`\.`)}/`)
    expect(profile.slice(gitAllow, guards)).toContain(`(literal "${join(gitDir, 'index.lock')}")`)
    expect(profile.slice(gitAllow, guards)).not.toContain(`"${join(gitDir, 'config')}"`)
    const homeDeny = profile.indexOf(`(deny file-write* (subpath "${abh}")`)
    expect(homeDeny).toBeGreaterThan(guards)
    expect(profile.indexOf(readDeny)).toBeGreaterThan(homeDeny)
    expect(profile.endsWith(readDeny)).toBe(true)
  })

  it('seatbelt workspace-write: a read-denied secret under a writable root cannot be renamed away', () => {
    // Read denies match paths, and a rename is a write: with the workspace at
    // the home, `mv ~/.ssh ~/s; cat ~/s/id_x` got past the read deny.
    const { home, options, policy } = populatedHome()
    const profile = seatbeltProfileArgs(policy, options)[1] as string
    const guard = /\(deny file-write\* ((?:\(literal "[^"]*"\) ?)+)\)/g
    const literals = [...profile.matchAll(guard)].flatMap(match => [...(match[1] ?? '').matchAll(/"([^"]*)"/g)].map(m => m[1]))
    expect(literals).toEqual(expect.arrayContaining([join(home, '.ssh'), join(home, '.netrc'), home]))
  })

  it('seatbelt read-only: read denies only (every write is already denied)', () => {
    const { home, options } = populatedHome()
    const profile = seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: home }, options)[1] as string
    expect(profile).toBe(`${seatbeltBase(options.home)} ${readDenyForm(options)}`)
  })

  it('seatbelt canonicalizes a symlinked home before emitting deny rules', () => {
    const { home, options } = populatedHome()
    const linkParent = realpathSync(mkdtempSync(join(tmpdir(), 'abh-deny-link-')))
    created.push(linkParent)
    const link = join(linkParent, 'home')
    symlinkSync(home, link)
    const profile = seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: link }, { ...options, home: link, env: { ABH_HOME: join(link, '.abh') } })[1] as string
    expect(profile).toContain(`(subpath "${join(home, '.ssh')}")`)
    expect(profile).toContain(`(subpath "${join(home, '.abh', '.credentials.yaml')}")`)
    expect(profile).not.toContain(`(subpath "${join(link, '.ssh')}")`)
  })

  it('bwrap workspace-write: a lock file shares the verdict of the file it locks (index.lock writable, config.lock read-only)', () => {
    const { home, options, policy } = populatedHome()
    const git = join(home, '.git')
    writeFileSync(join(git, 'index.lock'), '')
    writeFileSync(join(git, 'config.lock'), '')
    const args = bwrapProfileArgs(policy, options)
    expect(indexOfRun(args, ['--ro-bind', join(git, 'config.lock'), join(git, 'config.lock')])).toBeGreaterThan(indexOfRun(args, ['--bind', git, git]))
    expect(args).not.toContain(join(git, 'index.lock'))
  })

  it('bwrap workspace-write: a separate git dir inside the workspace is pinned with its own bind, behind a read-only gitfile', () => {
    const { home, options } = populatedHome()
    const workspace = join(home, 'separate')
    const repo = join(workspace, '.repo')
    mkdirSync(join(repo, 'hooks'), { recursive: true })
    writeFileSync(join(repo, 'config'), '[core]')
    writeFileSync(join(repo, 'HEAD'), 'ref: refs/heads/main')
    writeFileSync(join(workspace, '.git'), 'gitdir: ./.repo\n')
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: workspace }, options)
    const workspaceBind = indexOfRun(args, ['--bind', workspace, workspace])
    expect(indexOfRun(args, ['--ro-bind', join(workspace, '.git'), join(workspace, '.git')])).toBeGreaterThan(workspaceBind)
    const repoBind = indexOfRun(args, ['--bind', repo, repo])
    expect(repoBind).toBeGreaterThan(workspaceBind)
    expect(indexOfRun(args, ['--ro-bind', join(repo, 'config'), join(repo, 'config')])).toBeGreaterThan(repoBind)
    expect(indexOfRun(args, ['--ro-bind', join(repo, 'hooks'), join(repo, 'hooks')])).toBeGreaterThan(repoBind)
    expect(args).not.toContain(join(repo, 'HEAD'))
  })

  it('bwrap workspace-write: secrets under the host /tmp are not masked (hidden behind the fresh tmpfs) unless the workspace bind re-exposes them', () => {
    const home = realpathSync(mkdtempSync('/tmp/abh-deny-tmp-home-'))
    created.push(home)
    writeFileSync(join(home, '.netrc'), 'machine x')
    mkdirSync(join(home, '.ssh'))
    const options = { home, env: { ABH_HOME: join(home, '.abh') }, platform: 'linux' as const, uid: 2_147_483_000 }
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'abh-deny-tmp-ws-')))
    created.push(elsewhere)
    const hiddenArgs = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: elsewhere }, options)
    expect(indexOfRun(hiddenArgs, ['--tmpfs', '/tmp'])).toBeGreaterThan(-1)
    expect(hiddenArgs).not.toContain(join(home, '.netrc'))
    expect(hiddenArgs).not.toContain(join(home, '.ssh'))
    // Read-only keeps the host /tmp visible, so the same secrets are masked there.
    const readOnly = bwrapProfileArgs({ mode: 'read-only', workspaceRoot: elsewhere }, options)
    expect(indexOfRun(readOnly, ['--ro-bind', '/dev/null', join(home, '.netrc')])).toBeGreaterThan(-1)
    expect(indexOfRun(readOnly, ['--tmpfs', join(home, '.ssh')])).toBeGreaterThan(-1)
    // The workspace bind re-exposes the /tmp home, so its secrets are masked again.
    const exposed = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: home }, options)
    expect(indexOfRun(exposed, ['--ro-bind', '/dev/null', join(home, '.netrc')])).toBeGreaterThan(indexOfRun(exposed, ['--bind', home, home]))
    expect(indexOfRun(exposed, ['--tmpfs', join(home, '.ssh')])).toBeGreaterThan(-1)
  })

  it('seatbelt workspace-write: an unresolvable .git node (dangling symlink) is still guarded, with no git-dir deny or allow-list', () => {
    const { home, options } = populatedHome()
    const workspace = join(home, 'dangling')
    mkdirSync(workspace)
    symlinkSync(join(home, 'nowhere'), join(workspace, '.git'))
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: workspace }, options)[1] as string
    expect(profile).toContain(`(deny file-write* (literal "${join(workspace, '.git')}")`)
    // No git dir: the would-be hooks and config are write-denied, nothing is re-granted.
    expect(profile).toContain(`(subpath "${join(workspace, '.git', 'hooks')}")`)
    expect(profile).toContain(`(subpath "${join(workspace, '.git', 'config')}")`)
    expect(profile).not.toContain(`(deny file-write* (subpath "${join(home, 'nowhere')}")`)
    expect(profile).not.toContain(join(workspace, '.git', 'objects'))
    expect(profile).not.toContain(join(workspace, '.git', 'modules'))
  })

  it('seatbelt workspace-write: a git dir whose path holds a quote guards its modules/ as a whole subtree instead of a regex', () => {
    const { home, options } = populatedHome()
    const workspace = join(home, 'say"cheese')
    mkdirSync(join(workspace, '.git'), { recursive: true })
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: workspace }, options)[1] as string
    const modules = join(workspace, '.git', 'modules').replaceAll('"', String.raw`\"`)
    expect(profile).toContain(`(subpath "${modules}")`)
    expect(profile).not.toContain('say"cheese')
    expect(profile).not.toMatch(/\(regex #"\^[^"]*say/)
  })

  it('seatbelt workspace-write at / rename-guards every secret ancestor up to and including / itself, then stops', () => {
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: '/' }, NO_SECRETS)[1] as string
    const guards = [...profile.matchAll(/\(deny file-write\* ((?:\(literal "[^"]*"\) ?)+)\)/g)]
      .flatMap(match => [...(match[1] ?? '').matchAll(/"([^"]*)"/g)].map(m => m[1]))
    expect(guards).toEqual(expect.arrayContaining(['/', EMPTY_HOME, join(EMPTY_HOME, '.ssh')]))
    expect(guards.filter(path => path === '/')).toHaveLength(1)
  })

  it('landlock expresses NO deny (allow-list only) — the provider reports it partial instead', () => {
    const { home, policy } = populatedHome()
    expect(landlockProfileArgs(policy)).toEqual(['--ro', '/', '--rw', '/dev/null', '--rw', '/tmp', '--rw', home])
  })
})

describe('runnerCommand config', () => {
  it('a non-empty runnerCommand skips the chain: runner argv + bwrap-shaped profile + -- + caller argv, asserted full', async () => {
    const probeBwrap = vi.fn(() => false)
    const probeLandlock = vi.fn(() => 'unusable' as const)
    const probeSeatbelt = vi.fn(() => false)
    const { sandbox } = await setup({
      runnerCommand: ['fake-runner', '--flag'],
      runnerFailureSignatures: ['fake-runner: profile rejected'],
    }, { probeBwrap, probeLandlock, probeSeatbelt })
    const confined = sandbox.confine(['bash', '-c', 'echo hi'], WW)
    expect(confined).toEqual({
      argv: ['fake-runner', '--flag', ...bwrapProfileArgs(WW), '--', 'bash', '-c', 'echo hi'],
      enforcement: 'full',
      // An operator runner's kernel mechanism is unknown: both Linux
      // file-denial dialects, never bare EPERM.
      denialSignatures: ['read-only file system', 'permission denied'],
      runnerFailureRules: [{ fatalSignatures: ['fake-runner: profile rejected'] }],
    })
    expect(probeBwrap).not.toHaveBeenCalled()
    expect(probeLandlock).not.toHaveBeenCalled()
    expect(probeSeatbelt).not.toHaveBeenCalled()
  })

  it('an EMPTY runnerCommand means unconfigured: the platform chain still gates the wrap', async () => {
    const probeBwrap = vi.fn(() => false)
    const { sandbox } = await setup({ runnerCommand: [] }, { platform: 'linux', probeBwrap, probeLandlock: () => 'unusable' })
    expect(() => sandbox.confine(['true'], RO)).toThrow(SandboxUnavailableError)
    expect(probeBwrap).toHaveBeenCalledTimes(1)
  })

  it('requires an operator-owned failure dialect for every configured runner', async () => {
    await expect(setup({ runnerCommand: ['fake-runner'] })).rejects.toThrow(
      'runnerCommand requires at least one runnerFailureSignatures entry',
    )
  })

  it('rejects runner failure signatures when no custom runner consumes them', async () => {
    await expect(setup({ runnerFailureSignatures: ['profile rejected'] })).rejects.toThrow(
      'runnerFailureSignatures requires runnerCommand',
    )
  })

  it.each(['  ', 'fatal\ncontinued', 'fatal\rcontinued'])(
    'rejects an unusable configured-runner failure signature %j',
    async (signature) => {
      await expect(setup({ runnerCommand: ['fake-runner'], runnerFailureSignatures: [signature] })).rejects.toThrow(
        'runnerFailureSignatures entries must be non-empty single-line strings',
      )
    },
  )
})

describe('the platform chains', () => {
  it('linux probes bwrap first: a passing probe wraps with the bwrap dialect at full enforcement', async () => {
    const probeBwrap = vi.fn(() => true)
    const probeLandlock = vi.fn(() => 'full' as const)
    const { sandbox } = await setup({}, { platform: 'linux', probeBwrap, probeLandlock })
    const confined = sandbox.confine(['true'], RO)
    expect(confined).toEqual({
      argv: ['bwrap', ...bwrapProfileArgs(RO), '--', 'true'],
      enforcement: 'full',
      denialSignatures: ['read-only file system'],
      runnerFailureRules: [{ fatalSignatures: ['bwrap: '] }],
    })
    expect(probeLandlock).not.toHaveBeenCalled()
  })

  it('linux falls back to the launcher when the bwrap probe fails, speaking the landlock dialect', async () => {
    const probeBwrap = vi.fn(() => false)
    const probeLandlock = vi.fn(() => 'full' as const)
    const launcher = fakeLauncher()
    const { sandbox } = await setup({ allowLandlockWorkspaceWrite: true }, { platform: 'linux', probeBwrap, probeLandlock, landlockLauncher: launcher })
    const confined = sandbox.confine(['bash', '-c', 'echo hi'], WW)
    expect(confined).toEqual({
      argv: [launcher, ...landlockProfileArgs(WW), '--', 'bash', '-c', 'echo hi'],
      // Landlock cannot express the secret-read / host-config-write deny lists.
      enforcement: 'partial',
      denialSignatures: ['permission denied'],
      runnerFailureRules: [{
        allowedExitCodes: [LAUNCHER_FAILURE_EXIT],
        fatalSignatures: ['landlock-run: '],
        informationalLines: ['landlock-run: partial enforcement (older Landlock ABI)'],
      }],
    })
    expect(probeLandlock).toHaveBeenCalledWith(launcher)
  })

  it('refuses workspace-write under Landlock without the opt-in, naming bubblewrap', async () => {
    // Landlock cannot keep the harness credentials or the workspace's git hooks
    // out of a writable workspace, so it does not get workspace-write by default.
    const probeBwrap = vi.fn(() => false)
    const probeLandlock = vi.fn(() => 'full' as const)
    const { sandbox } = await setup({}, { platform: 'linux', probeBwrap, probeLandlock, landlockLauncher: fakeLauncher() })
    expect(() => sandbox.confine(['true'], WW)).toThrow(expect.objectContaining({ name: 'SandboxUnavailableError', code: SANDBOX_UNAVAILABLE }))
    expect(() => sandbox.confine(['true'], WW)).toThrow(/apt install bubblewrap.*allowLandlockWorkspaceWrite/s)
    // read-only stays available: Landlock's allow-list still denies every write there.
    expect(sandbox.confine(['true'], RO).enforcement).toBe('partial')
  })

  it('darwin selects its sole candidate WITHOUT probing: nothing to arbitrate', async () => {
    // The safety property moves to execution time: an unusable sandbox-exec
    // refuses to run the command, and the wrap's runnerFailureRules let
    // the consumer classify that as a sandbox failure, not a task failure.
    const probeSeatbelt = vi.fn(() => true)
    const { sandbox } = await setup({}, { platform: 'darwin', probeSeatbelt })
    const confined = sandbox.confine(['bash', '-c', 'echo hi'], RO)
    expect(confined).toEqual({
      argv: ['sandbox-exec', ...seatbeltProfileArgs(RO), '--', 'bash', '-c', 'echo hi'],
      enforcement: 'full',
      denialSignatures: ['operation not permitted'],
      runnerFailureRules: [{ fatalSignatures: ['sandbox-exec: '] }],
    })
    expect(probeSeatbelt).not.toHaveBeenCalled()
  })

  it('a platform with no chain fails closed without a single probe: the command never runs', async () => {
    const probeBwrap = vi.fn(() => true)
    const probeLandlock = vi.fn(() => 'full' as const)
    const probeSeatbelt = vi.fn(() => true)
    const { sandbox } = await setup({}, { platform: 'freebsd', probeBwrap, probeLandlock, probeSeatbelt })
    expect(() => sandbox.confine(['true'], RO)).toThrow(expect.objectContaining({ name: 'SandboxUnavailableError', code: SANDBOX_UNAVAILABLE }))
    expect(probeBwrap).not.toHaveBeenCalled()
    expect(probeLandlock).not.toHaveBeenCalled()
    expect(probeSeatbelt).not.toHaveBeenCalled()
  })

  // The win32 chain's argv contract, denial dialect, and runner-failure rules
  // live in @agentbrain-harness/sandbox-windows-acl/tests/provider-chain.spec.ts
  // (platform-independent assertions that run in every CI lane, including
  // Windows where this package's POSIX-only suites are excluded).

  it('caches the verdict for the provider lifetime: one chain walk across wraps', async () => {
    const probeBwrap = vi.fn(() => true)
    const { sandbox } = await setup({}, { platform: 'linux', probeBwrap })
    sandbox.confine(['true'], RO)
    sandbox.confine(['true'], WW)
    expect(probeBwrap).toHaveBeenCalledTimes(1)
  })

  it('the unavailable verdict is cached too, and the error is structured', async () => {
    const probeBwrap = vi.fn(() => false)
    const probeLandlock = vi.fn(() => 'unusable' as const)
    const { sandbox } = await setup({}, { platform: 'linux', probeBwrap, probeLandlock })
    expect(() => sandbox.confine(['true'], RO)).toThrow(expect.objectContaining({ name: 'SandboxUnavailableError', code: SANDBOX_UNAVAILABLE }))
    expect(() => sandbox.confine(['true'], RO)).toThrow(SandboxUnavailableError)
    expect(probeBwrap).toHaveBeenCalledTimes(1)
    expect(probeLandlock).toHaveBeenCalledTimes(1)
  })

  it('a multi-rung chain probes a seatbelt rung like any other (the walk, not the platform table, decides)', async () => {
    // The product chains reach seatbelt only as darwin's sole (unprobed)
    // candidate; the probe chain exercises the path it would take in
    // a grown chain, keeping the default seatbelt probe honest.
    const exec = fakeSeatbeltExec(0)
    const probeBwrap = vi.fn(() => false)
    const { sandbox } = await setup({}, { chain: ['bwrap', 'seatbelt'], probeBwrap, seatbeltExec: exec })
    const confined = sandbox.confine(['true'], RO)
    expect(confined.argv[0]).toBe(exec)
    expect(confined.enforcement).toBe('full')
    expect(probeBwrap).toHaveBeenCalledTimes(1)
  })

  it('a rogue chain entry throws via the probe walk\'s exhaustiveness guard (closed union)', async () => {
    // Same convention as the wrap switch below: the union is closed, so a runner added later
    // fails to compile at the probe switch instead of silently selecting without a probe.
    const { sandbox } = await setup({}, { chain: ['chroot', 'bwrap'] as unknown as readonly ['bwrap'] })
    expect(() => sandbox.confine(['true'], RO)).toThrow('unreachable variant')
  })

  it('a rogue cached runner tag throws via the exhaustiveness guard (closed union)', async () => {
    // Only a cast can create this rogue closed-union tag. It must hit `assertNever`, ensuring a new
    // runner cannot silently use another runner's wrap or denial dialect.
    const { sandbox } = await setup()
    ;(sandbox as unknown as { selectedRunner: unknown }).selectedRunner = { runner: 'chroot', enforcement: 'full' }
    expect(() => sandbox.confine(['true'], RO)).toThrow('unreachable variant')
  })

  it('runs the real default probes on the linux chain when none are injected (usable here or fail closed there)', async () => {
    // Pinning the platform (not the probes) makes the REAL defaultProbeBwrap
    // spawn run on every host: bwrap answers on a Linux box, ENOENT reads as
    // an unusable rung anywhere else — either way the walk is genuine.
    const { sandbox } = await setup({}, { platform: 'linux' })
    const verdict = (() => {
      try {
        sandbox.confine(['true'], RO)
        return 'usable'
      } catch (error: unknown) {
        if (error instanceof SandboxUnavailableError) return 'unavailable'
        throw error
      }
    })()
    expect(['usable', 'unavailable']).toContain(verdict)
  })

  it('walks the real platform chain when nothing is injected (usable here or fail closed there)', async () => {
    const { sandbox } = await setup({}, {})
    const verdict = (() => {
      try {
        sandbox.confine(['true'], RO)
        return 'usable'
      } catch (error: unknown) {
        if (error instanceof SandboxUnavailableError) return 'unavailable'
        throw error
      }
    })()
    expect(['usable', 'unavailable']).toContain(verdict)
  })
})

describe('the default landlock probe (launcher CLI contract)', () => {
  it('reports a fully-enforced probe as PARTIAL: the allow-list cannot express the deny lists', async () => {
    const { sandbox } = await setup({}, { platform: 'linux', probeBwrap: () => false, landlockLauncher: fakeLauncher() })
    expect(sandbox.confine(['true'], RO).enforcement).toBe('partial')
  })

  it('parses a partially-enforced (older-ABI) probe report as partial enforcement', async () => {
    const launcher = fakeLauncher('landlock: partially enforced (older ABI)')
    const { sandbox } = await setup({}, { platform: 'linux', probeBwrap: () => false, landlockLauncher: launcher })
    expect(sandbox.confine(['true'], RO).enforcement).toBe('partial')
  })

  it('reads a failing launcher as unusable: the chain ends and fails closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'abh-fake-landlock-'))
    const launcher = join(dir, 'landlock-run')
    writeFileSync(launcher, `#!/bin/sh\nexit ${LAUNCHER_FAILURE_EXIT}\n`, { mode: 0o755 })
    const { sandbox } = await setup({}, { platform: 'linux', probeBwrap: () => false, landlockLauncher: launcher })
    expect(() => sandbox.confine(['true'], RO)).toThrow(expect.objectContaining({ code: SANDBOX_UNAVAILABLE }))
  })
})

describe('probeTimeoutMs config', () => {
  it('rejects 0 at construction: Node treats a 0 spawnSync timeout as UNBOUNDED, the opposite of the field', async () => {
    const ctx = new Context()
    await expect(ctx.plugin(LocalSandboxProvider, { probeTimeoutMs: 0 }))
      .rejects.toThrow(/probeTimeoutMs must be a positive finite number/)
  })

  it('bounds the default probes: a launcher slower than the configured timeout reads as unusable', async () => {
    // The same 1s launcher reads usable under a generous budget and unusable
    // under a 250ms one — the config demonstrably reaches spawnSync. Both bounds
    // keep a wide margin from the launcher's 1s runtime so a loaded host (where
    // spawnSync blocks the worker and fork/exec latency inflates wall-clock)
    // cannot flip either verdict; the vitest timeout clears the patient budget.
    const dir = mkdtempSync(join(tmpdir(), 'abh-slow-landlock-'))
    const launcher = join(dir, 'landlock-run')
    writeFileSync(launcher, '#!/bin/sh\nsleep 1\necho "landlock: fully enforced"\nexit 0\n', { mode: 0o755 })

    const patient = await setup(
      { probeTimeoutMs: 15_000 },
      { platform: 'linux', probeBwrap: () => false, landlockLauncher: launcher },
    )
    expect(patient.sandbox.confine(['true'], RO).enforcement).toBe('partial')

    const impatient = await setup(
      { probeTimeoutMs: 250 },
      { platform: 'linux', probeBwrap: () => false, landlockLauncher: launcher },
    )
    expect(() => impatient.sandbox.confine(['true'], RO)).toThrow(expect.objectContaining({ code: SANDBOX_UNAVAILABLE }))
  }, 30_000)
})

describe('the default seatbelt probe (sandbox-exec contract)', () => {
  // The product chains reach seatbelt only unprobed (darwin's sole
  // candidate), so the default probe's contract is pinned through the provider
  // chain: a grown chain must probe it like any other rung.
  it('selects the rung when the executable applies the read-only profile and exits 0', async () => {
    const exec = fakeSeatbeltExec(0)
    const { sandbox } = await setup({}, { chain: ['bwrap', 'seatbelt'], probeBwrap: () => false, seatbeltExec: exec })
    const confined = sandbox.confine(['true'], RO)
    expect(confined).toEqual({
      argv: [exec, ...seatbeltProfileArgs(RO), '--', 'true'],
      enforcement: 'full',
      denialSignatures: ['operation not permitted'],
      runnerFailureRules: [{ fatalSignatures: ['sandbox-exec: '] }],
    })
  })

  it('reads a failing executable as unusable: the chain ends and fails closed', async () => {
    const { sandbox } = await setup({}, { chain: ['bwrap', 'seatbelt'], probeBwrap: () => false, seatbeltExec: fakeSeatbeltExec(1) })
    expect(() => sandbox.confine(['true'], RO)).toThrow(expect.objectContaining({ code: SANDBOX_UNAVAILABLE }))
  })
})

describe('the windows-acl probe (runner invocation contract)', () => {
  // The product chain reaches windows-acl only unprobed (win32's sole
  // candidate), so the probe case and the runner-entry resolution are pinned
  // through the chain seam, mirroring the seatbelt default-probe contract.
  it('selects the rung when the injected probe passes, speaking the ACL dialect', async () => {
    const probeWindowsAcl = vi.fn(() => true)
    const { sandbox } = await setup({}, {
      chain: ['windows-acl', 'bwrap'],
      probeWindowsAcl,
      probeBwrap: () => false,
      windowsAclRunnerArgs: ['node', 'windows-acl-runner.js'],
    })
    const confined = sandbox.confine(['true'], RO)
    expect(probeWindowsAcl).toHaveBeenCalledTimes(1)
    expect(confined.argv.slice(-4)).toEqual(['--mode', 'read-only', '--', 'true'])
    expect(confined.enforcement).toBe('partial')
    expect(confined.denialSignatures).toEqual(['access is denied', 'access to the path', 'permission denied'])
    expect(confined.runnerFailureRules).toEqual([{ allowedExitCodes: [127], fatalSignatures: ['windows-acl-run: '] }])
  })

  it('reads a failing probe as unusable and walks to the next rung', async () => {
    const probeWindowsAcl = vi.fn(() => false)
    const { sandbox } = await setup({}, { chain: ['windows-acl', 'bwrap'], probeWindowsAcl, probeBwrap: () => true })
    const confined = sandbox.confine(['true'], RO)
    expect(confined.argv[0]).toBe('bwrap')
    expect(probeWindowsAcl).toHaveBeenCalledTimes(1)
  })

  it('runs the REAL default probe against the resolved runner invocation when none is injected', async () => {
    // No entry injected: this covers the production resolution through
    // import.meta.resolve. Which arm of the existsSync check it takes depends
    // on whether the checkout has run build:lib:host (which emits
    // sandbox-windows-acl/lib/runner.js), so this asserts only what holds
    // either way — the runner cannot init off win32, so the probe reads
    // unusable and the walk falls through to the injected bwrap verdict.
    const { sandbox } = await setup({}, { chain: ['windows-acl', 'bwrap'], probeBwrap: () => true })
    const confined = sandbox.confine(['true'], RO)
    expect(confined.argv[0]).toBe('bwrap')
  }, 30_000)

  it('falls back to the runner source through tsx when the built entry is absent', async () => {
    // The absent entry pins the source-through-tsx arm regardless of build
    // state: on a checkout where build:lib:host has run, the real resolution
    // above takes the built-entry arm instead and would leave this uncovered.
    const { sandbox } = await setup({}, {
      chain: ['windows-acl', 'bwrap'],
      probeWindowsAcl: () => true,
      windowsAclRunnerEntry: absentRunnerEntry(),
    })
    const confined = sandbox.confine(['true'], RO)
    expect(confined.argv.slice(0, 3)).toEqual([process.execPath, '--import', 'tsx/esm'])
    expect(confined.argv[3]).toMatch(/runner\.ts$/)
  })

  it('reads an empty runner invocation as unusable (the probe\'s empty-argv guard)', async () => {
    // windowsAclRunnerInvocation always yields [node, ...] in product; an
    // override returning [] exercises the default probe's empty-argv guard.
    const { sandbox } = await setup({}, { chain: ['windows-acl', 'bwrap'], probeBwrap: () => true, windowsAclRunnerArgs: [] })
    const confined = sandbox.confine(['true'], RO)
    expect(confined.argv[0]).toBe('bwrap')
  })

  it('prefers the built lib/runner.js entry when the resolved file exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'abh-fake-acl-entry-'))
    const builtEntry = join(dir, 'runner.js')
    writeFileSync(builtEntry, '')
    const { sandbox } = await setup({}, {
      chain: ['windows-acl', 'bwrap'],
      probeWindowsAcl: () => true,
      windowsAclRunnerEntry: builtEntry,
    })
    const confined = sandbox.confine(['true'], RO)
    expect(confined.argv.slice(0, 2)).toEqual([process.execPath, builtEntry])
  })
})
