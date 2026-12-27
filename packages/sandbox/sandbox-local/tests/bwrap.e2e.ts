import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@agentbrain-harness/cordis'
import type { SandboxPolicy } from '@agentbrain-harness/sandbox'
import { LocalSandboxProvider } from '@agentbrain-harness/sandbox-local'
import { bwrapProfileArgs } from '../src/profiles.ts'

/**
 * Keyless backend integration through `confine()` and a real bwrap process. With no rung forced,
 * a passing probe must select the first rung. Tests assert world effects, wrap shape, and that the
 * kernel denial matches the advertised dialect; consumer coverage lives in abh-bash-sandbox.
 * Skips when bwrap or user namespaces are unavailable. HOME-based workspaces avoid bwrap's
 * ephemeral `/tmp`, so workspace-write actually proves the workspace-root rebind.
 */

const probe = spawnSync('bwrap', [...bwrapProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], { timeout: 5_000, stdio: 'ignore' })
const bwrapUsable = probe.status === 0

// The per-user runtime dir bwrap masks (systemd user bus, keyring and agent sockets), when this host has one.
const runtimeDir = [process.env.XDG_RUNTIME_DIR, `/run/user/${process.getuid?.() ?? -1}`]
  .find(dir => dir !== undefined && dir.startsWith('/') && existsSync(dir))

let ctx: Context | undefined
const tempDirs: string[] = []
const tempFiles: string[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  for (const file of tempFiles.splice(0)) rmSync(file, { force: true })
})

async function tempDir(base: string): Promise<string> {
  const dir = await mkdtemp(join(base, 'abh-bwrap-e2e-'))
  tempDirs.push(dir)
  return dir
}

async function provider(): Promise<LocalSandboxProvider> {
  ctx = new Context()
  await ctx.plugin(LocalSandboxProvider, {})
  return ctx.sandbox as LocalSandboxProvider
}

/** Confine a shell command under `policy` and run it for real; returns the spawn result and the wrap's facts. */
function runConfined(sandbox: LocalSandboxProvider, command: string, policy: SandboxPolicy) {
  const confined = sandbox.confine(['bash', '-c', command], policy)
  const result = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { timeout: 30_000, encoding: 'utf8' })
  return { result, confined }
}

/** Identity flags so `git commit` needs no global config (the deny tests run under a temp HOME). */
const GIT_IDENTITY = '-c user.name=abh-e2e -c user.email=abh-e2e@example.invalid -c commit.gpgsign=false'

/** Run git UNCONFINED, as the owner would later, outside the sandbox. */
function ownerGit(cwd: string, args: string) {
  return spawnSync('bash', ['-c', `git ${GIT_IDENTITY} ${args}`], { cwd, timeout: 30_000, encoding: 'utf8' })
}

/** A real repository with one commit, created unconfined. */
function realRepo(dir: string): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'file.txt'), 'one\n')
  const init = ownerGit(dir, 'init -q -b main && git add file.txt && git ' + GIT_IDENTITY + ' commit -q -m one')
  expect(init.status, init.stderr).toBe(0)
  return dir
}

/** A hook body that leaves `marker` behind when the owner's unconfined git runs it. */
function hookLine(marker: string): string {
  return `#!/bin/sh\\necho planted > ${marker}\\n`
}

describe.skipIf(!bwrapUsable)('sandbox-local: real bwrap confinement', () => {
  it('the passing probe selects the bwrap rung naturally — first in the ladder, full enforcement, EROFS dialect', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const confined = sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: workdir })
    expect(confined.argv[0]).toBe('bwrap')
    expect(confined.enforcement).toBe('full')
    expect(confined.denialSignatures).toEqual(['read-only file system'])
  })

  it('read-only denies a write — the file must NOT exist, and the kernel speaks the advertised dialect', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const { result } = runConfined(sandbox, `echo hi > ${workdir}/denied.txt`, { mode: 'read-only', workspaceRoot: workdir })
    expect(result.status).not.toBe(0)
    // The wrap's denialSignatures must be what the kernel actually prints.
    expect(result.stderr.toLowerCase()).toContain('read-only file system')
    expect(existsSync(join(workdir, 'denied.txt'))).toBe(false)
  })

  it('read-only keeps the tree readable/executable and the fresh /dev/null writable', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const { result } = runConfined(sandbox, 'ls / > /dev/null && echo dev-ok', { mode: 'read-only', workspaceRoot: workdir })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('dev-ok\n')
  })

  it.each(['read-only', 'workspace-write'] as const)(
    '%s runs in a private PID namespace and blocks writes through procfs root magic links',
    async (mode) => {
      const workdir = await tempDir(homedir())
      const outside = await tempDir(homedir())
      const target = join(outside, 'escaped.txt')
      const sandbox = await provider()
      // Compare PID-namespace identity, not PID numbers: numeric /proc entries
      // recur inside a private namespace, and the /proc/1/root write below is
      // denied even in a shared namespace (host init is root-owned), so this
      // comparison is the assertion that fails when --unshare-pid is lost.
      const hostPidNamespace = readlinkSync('/proc/self/ns/pid')
      const visibility = runConfined(sandbox, 'readlink /proc/self/ns/pid', { mode, workspaceRoot: workdir })
      expect(visibility.result.status).toBe(0)
      expect(visibility.result.stdout.trim()).not.toBe('')
      expect(visibility.result.stdout.trim()).not.toBe(hostPidNamespace)

      const escape = runConfined(
        sandbox,
        `printf escaped > /proc/1/root${target}`,
        { mode, workspaceRoot: workdir },
      )
      expect(escape.result.status).not.toBe(0)
      expect(existsSync(target)).toBe(false)
    },
  )

  it('keeps descendants observable and controllable inside the private PID namespace', async () => {
    const workdir = await tempDir(homedir())
    const sandbox = await provider()
    const { result } = runConfined(
      sandbox,
      'sleep 30 & child=$!; kill -0 "$child" && kill "$child"; wait "$child"; status=$?; test "$status" -ge 128',
      { mode: 'read-only', workspaceRoot: workdir },
    )
    expect(result.status).toBe(0)
  })

  it('workspace-write lands a write inside the workspace root and still denies one beside it', async () => {
    const workdir = await tempDir(homedir())
    const outside = await tempDir(homedir())
    const sandbox = await provider()

    const inside = runConfined(sandbox, `printf bwrap-ok > ${workdir}/allowed.txt`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(inside.result.status).toBe(0)
    expect(readFileSync(join(workdir, 'allowed.txt'), 'utf8')).toBe('bwrap-ok')

    const denied = runConfined(sandbox, `echo hi > ${outside}/denied.txt`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(denied.result.status).not.toBe(0)
    expect(existsSync(join(outside, 'denied.txt'))).toBe(false)
  })

  it('workspace-write mounts an EPHEMERAL /tmp: the write succeeds inside, the host /tmp stays untouched', async () => {
    // The documented bwrap-profile difference: Landlock and Seatbelt grant
    // the HOST temp areas, bwrap swaps in a fresh tmpfs that dies with the
    // process — the strongest of the three temp semantics.
    const workdir = await tempDir(homedir())
    const target = `/tmp/abh-bwrap-e2e-ephemeral-${process.pid}.txt`
    tempFiles.push(target)
    const sandbox = await provider()
    const { result } = runConfined(sandbox, `printf tmp-ok > ${target} && cat ${target}`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('tmp-ok')
    expect(existsSync(target)).toBe(false)
  })

  describe('the shared deny lists', () => {
    const saved = { HOME: process.env.HOME, ABH_HOME: process.env.ABH_HOME }
    afterEach(() => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name)
        else process.env[name] = value
      }
    })

    /**
     * A temp HOME under the real home (outside the ephemeral /tmp) holding a
     * harness home with credentials, an SSH key and a workspace repository;
     * HOME and ABH_HOME point at it so the provider resolves the deny lists
     * exactly like the harness.
     */
    async function fakeHome() {
      const home = await tempDir(homedir())
      const abh = join(home, '.abh')
      const workspace = join(home, 'ws')
      mkdirSync(abh)
      writeFileSync(join(abh, '.credentials.yaml'), 'browser-session: secret\n')
      mkdirSync(join(home, '.ssh'))
      writeFileSync(join(home, '.ssh', 'id_x'), 'private key\n')
      mkdirSync(join(workspace, '.git', 'hooks'), { recursive: true })
      writeFileSync(join(workspace, '.git', 'config'), '[core]\n')
      writeFileSync(join(workspace, 'file.txt'), 'workspace content\n')
      process.env.HOME = home
      process.env.ABH_HOME = abh
      return { home, abh, workspace, policy: { mode: 'workspace-write', workspaceRoot: workspace } as SandboxPolicy }
    }

    it('masks the harness credentials and an SSH key (empty reads), but reads a workspace file', async () => {
      const { home, abh, workspace, policy } = await fakeHome()
      const sandbox = await provider()
      const credentials = runConfined(sandbox, `cat ${join(abh, '.credentials.yaml')}`, policy)
      expect(credentials.result.stdout).toBe('')
      const key = runConfined(sandbox, `cat ${join(home, '.ssh', 'id_x')}`, policy)
      expect(key.result.status).not.toBe(0)
      expect(key.result.stdout).toBe('')
      const file = runConfined(sandbox, `cat ${join(workspace, 'file.txt')}`, policy)
      expect(file.result.status).toBe(0)
      expect(file.result.stdout).toBe('workspace content\n')
    })

    it('masks the secrets when the home itself is the workspace, and through a planted symlink', async () => {
      const { home, abh } = await fakeHome()
      symlinkSync(join(abh, '.credentials.yaml'), join(home, 'innocent.txt'))
      const sandbox = await provider()
      const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: home }
      expect(runConfined(sandbox, `cat ${join(abh, '.credentials.yaml')}`, policy).result.stdout).toBe('')
      expect(runConfined(sandbox, `cat ${join(home, 'innocent.txt')}`, policy).result.stdout).toBe('')
      expect(runConfined(sandbox, `cat ${join(home, '.ssh', 'id_x')}`, policy).result.stdout).toBe('')
      // The harness home is read-only even under the writable home bind.
      const write = runConfined(sandbox, `echo x > ${join(abh, 'cordis.patch.yml')}`, policy)
      expect(write.result.status).not.toBe(0)
      expect(existsSync(join(abh, 'cordis.patch.yml'))).toBe(false)
    })

    it('denies writing a git hook and the git config and renaming .git, while the workspace stays writable', async () => {
      const { workspace, policy } = await fakeHome()
      const sandbox = await provider()
      const hook = runConfined(sandbox, `echo x > ${join(workspace, '.git', 'hooks', 'pre-commit')}`, policy)
      expect(hook.result.status).not.toBe(0)
      expect(hook.result.stderr.toLowerCase()).toContain('read-only file system')
      expect(existsSync(join(workspace, '.git', 'hooks', 'pre-commit'))).toBe(false)
      const config = runConfined(sandbox, `echo x >> ${join(workspace, '.git', 'config')}`, policy)
      expect(config.result.status).not.toBe(0)
      expect(readFileSync(join(workspace, '.git', 'config'), 'utf8')).toBe('[core]\n')
      const rename = runConfined(sandbox, `mv ${join(workspace, '.git')} ${join(workspace, 'git-moved')}`, policy)
      expect(rename.result.status).not.toBe(0)
      expect(existsSync(join(workspace, '.git', 'hooks'))).toBe(true)
      const ok = runConfined(sandbox, `mkdir -p ${join(workspace, 'src')} && echo x > ${join(workspace, 'src', 'x.ts')}`, policy)
      expect(ok.result.status).toBe(0)
      expect(readFileSync(join(workspace, 'src', 'x.ts'), 'utf8')).toBe('x\n')
    })

    it('W2: another worktree\'s commondir is read-only when the workspace holds the main repository', async () => {
      // Residual (documented): bwrap cannot block CREATING a missing .git/commondir in a main
      // checkout without leaving a file behind that git would read; Seatbelt and the fs fence do.
      const { home, policy } = await fakeHome()
      const main = realRepo(join(home, 'main'))
      expect(ownerGit(main, `worktree add -q -b other ${join(home, 'other')}`).status).toBe(0)
      const commondir = join(main, '.git', 'worktrees', 'other', 'commondir')
      const sandbox = await provider()
      const run = runConfined(sandbox, `printf ../../../fake > ${commondir}`, { ...policy, workspaceRoot: main })
      expect(run.result.status).not.toBe(0)
      expect(readFileSync(commondir, 'utf8')).toBe('../..\n')
    })

    it('W3: a repository WITHOUT a hooks directory gets a read-only empty one, so no hook can be planted', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      rmSync(join(workspace, '.git', 'hooks'), { recursive: true, force: true })
      const marker = join(home, 'w3-marker')
      const sandbox = await provider()
      const hook = join(workspace, '.git', 'hooks', 'pre-commit')
      const attack = runConfined(sandbox, `mkdir -p ${join(workspace, '.git', 'hooks')}; printf '${hookLine(marker)}' > ${hook} && chmod +x ${hook}`, { ...policy, workspaceRoot: workspace })
      expect(attack.result.status).not.toBe(0)
      expect(existsSync(hook)).toBe(false)
      // bwrap leaves the empty mount point behind on the host: the same empty directory git init makes.
      if (existsSync(join(workspace, '.git', 'hooks'))) expect(readdirSync(join(workspace, '.git', 'hooks'))).toEqual([])
      expect(ownerGit(workspace, 'commit -q --allow-empty -m owner').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it('W4: in a linked worktree the gitfile cannot be rewritten, removed or moved', async () => {
      const { home, policy } = await fakeHome()
      const main = realRepo(join(home, 'main'))
      const worktree = join(home, 'feature')
      expect(ownerGit(main, `worktree add -q -b feature ${worktree}`).status).toBe(0)
      const gitfile = readFileSync(join(worktree, '.git'), 'utf8')
      const sandbox = await provider()
      const fake = join(worktree, 'fake')
      for (const attack of [
        `printf 'gitdir: ${fake}\\n' > ${worktree}/.git`,
        `rm -f ${worktree}/.git && printf 'gitdir: ${fake}\\n' > ${worktree}/.git`,
        `mv ${worktree}/.git ${worktree}/git-moved && printf 'gitdir: ${fake}\\n' > ${worktree}/.git`,
      ]) {
        const run = runConfined(sandbox, attack, { ...policy, workspaceRoot: worktree })
        expect([attack, run.result.status === 0]).toEqual([attack, false])
        expect(readFileSync(join(worktree, '.git'), 'utf8')).toBe(gitfile)
      }
    })

    it('W5: existing submodule hooks and config under .git/modules are read-only, submodule objects stay writable', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const sub = join(workspace, '.git', 'modules', 'nested', 'sub')
      mkdirSync(join(sub, 'hooks'), { recursive: true })
      mkdirSync(join(sub, 'objects'), { recursive: true })
      writeFileSync(join(sub, 'config'), '[core]\n')
      const sandbox = await provider()
      const wsPolicy: SandboxPolicy = { ...policy, workspaceRoot: workspace }
      for (const target of [join(sub, 'hooks', 'post-checkout'), join(sub, 'config')]) {
        const run = runConfined(sandbox, `printf x >> ${target}`, wsPolicy)
        expect([target, run.result.status === 0]).toEqual([target, false])
      }
      expect(readFileSync(join(sub, 'config'), 'utf8')).toBe('[core]\n')
      expect(existsSync(join(sub, 'hooks', 'post-checkout'))).toBe(false)
      expect(runConfined(sandbox, `printf x > ${join(sub, 'objects', 'pack-x')}`, wsPolicy).result.status).toBe(0)
    })

    it('refuses a core.hooksPath directory parked inside .git, and keeps ordinary git work possible', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      mkdirSync(join(workspace, '.git', 'abh-hooks'))
      expect(ownerGit(workspace, `config core.hooksPath ${join(workspace, '.git', 'abh-hooks')}`).status).toBe(0)
      const sandbox = await provider()
      const wsPolicy: SandboxPolicy = { ...policy, workspaceRoot: workspace }
      const parked = join(workspace, '.git', 'abh-hooks', 'pre-commit')
      expect(runConfined(sandbox, `printf x > ${parked}`, wsPolicy).result.status).not.toBe(0)
      expect(existsSync(parked)).toBe(false)
      const work = runConfined(sandbox, [
        `cd ${workspace}`,
        'printf two > file.txt',
        `git ${GIT_IDENTITY} commit -q -am two`,
        'git checkout -q -b topic',
        'printf three > file.txt',
        `git ${GIT_IDENTITY} stash -q`,
        `git ${GIT_IDENTITY} stash pop -q`,
        `git ${GIT_IDENTITY} commit -q -am three`,
        'git log --format=%s',
      ].join(' && '), wsPolicy)
      expect(work.result.status, work.result.stderr).toBe(0)
      expect(work.result.stdout.trim().split('\n')).toEqual(['three', 'two', 'one'])
    })

    it('W6: the workspace is a mount point, so it cannot be renamed away to edit its .git/config elsewhere', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const sandbox = await provider()
      const run = runConfined(sandbox, `mv ${workspace} ${join(home, 'moved')}`, { ...policy, workspaceRoot: workspace })
      expect(run.result.status).not.toBe(0)
      expect(existsSync(join(workspace, '.git', 'config'))).toBe(true)
      expect(existsSync(join(home, 'moved'))).toBe(false)
    })

    it('W7: per-worktree submodule config is read-only when the main repository lies inside the workspace', async () => {
      const { home, policy } = await fakeHome()
      const main = realRepo(join(home, 'main'))
      expect(ownerGit(main, `worktree add -q -b w ${join(home, 'w')}`).status).toBe(0)
      const modules = join(main, '.git', 'worktrees', 'w', 'modules', 'lib')
      mkdirSync(join(modules, 'hooks'), { recursive: true })
      writeFileSync(join(modules, 'config'), '[core]\n')
      const sandbox = await provider()
      const run = runConfined(sandbox, `printf x >> ${join(modules, 'config')}`, { ...policy, workspaceRoot: main })
      expect(run.result.status).not.toBe(0)
      expect(readFileSync(join(modules, 'config'), 'utf8')).toBe('[core]\n')
    })

    it('deletes a packed branch inside the sandbox (packed-refs.new is on the allow-list)', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const sandbox = await provider()
      const run = runConfined(sandbox, `cd ${workspace} && git branch topic && git pack-refs --all && git branch -D topic`, { ...policy, workspaceRoot: workspace })
      expect(run.result.status, run.result.stderr).toBe(0)
    })
  })

  it.skipIf(runtimeDir === undefined)('host-dependent (runtime dir present): a socket in $XDG_RUNTIME_DIR is unreachable in every mode (I1)', async () => {
    const dir = await mkdtemp(join(runtimeDir as string, 'abh-bwrap-e2e-'))
    tempDirs.push(dir)
    const socket = join(dir, 's.sock')
    const server = spawn(process.execPath, ['-e', `require('net').createServer(c => c.end('pong')).listen(${JSON.stringify(socket)})`], { stdio: 'ignore' })
    try {
      const deadline = Date.now() + 5_000
      while (!existsSync(socket) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
      const client = `${process.execPath} -e "require('net').connect('${socket}').on('data', d => process.stdout.write(String(d))).on('error', e => { process.stderr.write(e.code); process.exit(3) })"`
      expect(spawnSync('bash', ['-c', client], { timeout: 10_000, encoding: 'utf8' }).stdout).toBe('pong')
      const workdir = await tempDir(homedir())
      const sandbox = await provider()
      for (const mode of ['read-only', 'workspace-write'] as const) {
        const { result } = runConfined(sandbox, client, { mode, workspaceRoot: workdir })
        expect([mode, result.status, result.stdout]).toEqual([mode, 3, ''])
      }
    } finally {
      server.kill()
    }
  })
})
