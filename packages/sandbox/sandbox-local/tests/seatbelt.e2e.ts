import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@agentbrain-harness/cordis'
import type { SandboxPolicy } from '@agentbrain-harness/sandbox'
import { LocalSandboxProvider } from '@agentbrain-harness/sandbox-local'
import { seatbeltProfileArgs } from '../src/profiles.ts'

/**
 * Keyless backend integration through `confine()` and a real macOS Seatbelt process, with Linux
 * rungs forced off. Tests assert world effects and that the kernel denial matches the advertised
 * dialect; consumer coverage lives in abh-bash-sandbox. Skips off macOS or when the profile probe
 * fails. HOME-based workspaces avoid Seatbelt's wholesale temp-directory grants, so
 * workspace-write proves the workspace-root grant itself.
 */

const probe = spawnSync('sandbox-exec', [...seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], { timeout: 5_000, stdio: 'ignore' })
const seatbeltUsable = probe.status === 0

// Host facts probed once, unconfined, so a test that depends on them is SKIPPED visibly instead of passing empty.
const online = seatbeltUsable && spawnSync('curl', ['-sS', '-o', '/dev/null', '--max-time', '10', 'https://registry.npmjs.org/'], { timeout: 15_000 }).status === 0
// `list-workspaces` only reads; nothing that changes the owner's UI is ever sent.
const cmuxReachable = seatbeltUsable && spawnSync('cmux', ['list-workspaces'], { timeout: 10_000, stdio: 'ignore' }).status === 0
// ssh-add -l exits 2 exactly when it cannot reach an agent (0/1 when it can).
const sshAgentReachable = seatbeltUsable && process.env.SSH_AUTH_SOCK !== undefined
  && spawnSync('ssh-add', ['-l'], { timeout: 10_000, stdio: 'ignore' }).status !== 2
const renamexAvailable = seatbeltUsable
  && spawnSync('python3', ['-c', 'import ctypes; ctypes.CDLL(None).renamex_np'], { timeout: 10_000, stdio: 'ignore' }).status === 0

let ctx: Context | undefined
const tempDirs: string[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function tempDir(base: string): Promise<string> {
  const dir = await mkdtemp(join(base, 'abh-seatbelt-e2e-'))
  tempDirs.push(dir)
  return dir
}

async function provider(): Promise<LocalSandboxProvider> {
  ctx = new Context()
  await ctx.plugin(LocalSandboxProvider, {})
  const sandbox = ctx.sandbox as LocalSandboxProvider
  sandbox.internals = { probeBwrap: () => false, probeLandlock: () => 'unusable' }
  return sandbox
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
function hookScript(marker: string): string {
  return `#!/bin/sh\necho planted > ${marker}\n`
}

describe.skipIf(!seatbeltUsable)('sandbox-local: real Seatbelt confinement through sandbox-exec', () => {
  it('read-only denies a write — the file must NOT exist, and the kernel speaks the advertised dialect', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const { result, confined } = runConfined(sandbox, `echo hi > ${workdir}/denied.txt`, { mode: 'read-only', workspaceRoot: workdir })
    expect(result.status).not.toBe(0)
    expect(confined.enforcement).toBe('full')
    // The wrap's denialSignatures must be what the kernel actually prints.
    expect(result.stderr.toLowerCase()).toContain('operation not permitted')
    expect(existsSync(join(workdir, 'denied.txt'))).toBe(false)
  })

  it('read-only keeps the tree readable/executable and /dev/null writable', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const { result } = runConfined(sandbox, 'ls / > /dev/null && echo dev-ok', { mode: 'read-only', workspaceRoot: workdir })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('dev-ok\n')
  })

  it('read-only grants no temp area: a write under the user temp dir is denied too', async () => {
    // The per-user darwin temp dir is a workspace-write grant, not a
    // read-only one — under read-only the only write-shaped path is /dev/null.
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const target = join(workdir, 'tmp-denied.txt')
    const { result } = runConfined(sandbox, `echo hi > ${target}`, { mode: 'read-only', workspaceRoot: await tempDir(homedir()) })
    expect(result.status).not.toBe(0)
    expect(existsSync(target)).toBe(false)
  })

  it('workspace-write lands a write inside the workspace root and still denies one beside it', async () => {
    const workdir = await tempDir(homedir())
    const outside = await tempDir(homedir())
    const sandbox = await provider()

    const inside = runConfined(sandbox, `printf seatbelt-ok > ${workdir}/allowed.txt`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(inside.result.status).toBe(0)
    expect(readFileSync(join(workdir, 'allowed.txt'), 'utf8')).toBe('seatbelt-ok')

    const denied = runConfined(sandbox, `echo hi > ${outside}/denied.txt`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(denied.result.status).not.toBe(0)
    expect(existsSync(join(outside, 'denied.txt'))).toBe(false)
  })

  it('workspace-write grants /tmp and the user temp dir (the documented Seatbelt-profile temp areas)', async () => {
    const workdir = await tempDir(homedir())
    const hostTmp = await tempDir('/tmp')
    const userTmp = await tempDir(tmpdir())
    const sandbox = await provider()
    const { result } = runConfined(
      sandbox,
      `printf tmp-ok > ${hostTmp}/scratch.txt && printf user-tmp-ok > ${userTmp}/scratch.txt`,
      { mode: 'workspace-write', workspaceRoot: workdir },
    )
    expect(result.status).toBe(0)
    expect(readFileSync(join(hostTmp, 'scratch.txt'), 'utf8')).toBe('tmp-ok')
    expect(readFileSync(join(userTmp, 'scratch.txt'), 'utf8')).toBe('user-tmp-ok')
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
     * A temp HOME (under the real home, outside every temp grant) holding a
     * harness home with a credentials file, an SSH key, and a workspace git
     * repository; HOME and ABH_HOME point at it so the provider's deny lists
     * resolve exactly like the harness's.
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

    it('denies reading the harness credentials and an SSH key, but reads a workspace file', async () => {
      const { home, abh, workspace, policy } = await fakeHome()
      const sandbox = await provider()
      const credentials = runConfined(sandbox, `cat ${join(abh, '.credentials.yaml')}`, policy)
      expect(credentials.result.status).not.toBe(0)
      expect(credentials.result.stdout).toBe('')
      expect(credentials.result.stderr.toLowerCase()).toContain('operation not permitted')
      const key = runConfined(sandbox, `cat ${join(home, '.ssh', 'id_x')}`, policy)
      expect(key.result.status).not.toBe(0)
      expect(key.result.stdout).toBe('')
      const file = runConfined(sandbox, `cat ${join(workspace, 'file.txt')}`, policy)
      expect(file.result.status).toBe(0)
      expect(file.result.stdout).toBe('workspace content\n')
    })

    it('refuses renaming a read-denied secret away when the workspace is the home', async () => {
      const { home } = await fakeHome()
      const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: home }
      const sandbox = await provider()
      const moved = runConfined(sandbox, `cd ${home} && mv .ssh s && cat s/id_x`, policy)
      expect(moved.result.status).not.toBe(0)
      expect(moved.result.stdout).toBe('')
      expect(existsSync(join(home, '.ssh', 'id_x'))).toBe(true)
      const ok = runConfined(sandbox, `echo x > ${join(home, 'note.txt')}`, policy)
      expect(ok.result.status).toBe(0)
    })

    it('denies the read through a symlink planted in the workspace', async () => {
      const { abh, workspace, policy } = await fakeHome()
      symlinkSync(join(abh, '.credentials.yaml'), join(workspace, 'innocent.txt'))
      const sandbox = await provider()
      const { result } = runConfined(sandbox, `cat ${join(workspace, 'innocent.txt')}`, policy)
      expect(result.status).not.toBe(0)
      expect(result.stdout).toBe('')
    })

    it('denies writing a git hook, the git config, the harness home and renaming .git, while the workspace stays writable', async () => {
      const { abh, workspace, policy } = await fakeHome()
      const sandbox = await provider()
      const hook = runConfined(sandbox, `echo x > ${join(workspace, '.git', 'hooks', 'pre-commit')}`, policy)
      expect(hook.result.status).not.toBe(0)
      expect(hook.result.stderr.toLowerCase()).toContain('operation not permitted')
      expect(existsSync(join(workspace, '.git', 'hooks', 'pre-commit'))).toBe(false)
      const config = runConfined(sandbox, `echo x >> ${join(workspace, '.git', 'config')}`, policy)
      expect(config.result.status).not.toBe(0)
      expect(readFileSync(join(workspace, '.git', 'config'), 'utf8')).toBe('[core]\n')
      const rename = runConfined(sandbox, `mv ${join(workspace, '.git')} ${join(workspace, 'git-moved')}`, policy)
      expect(rename.result.status).not.toBe(0)
      expect(existsSync(join(workspace, '.git', 'hooks'))).toBe(true)
      // The harness home is write-denied even when the workspace contains it.
      const home = runConfined(sandbox, `echo x > ${join(abh, 'cordis.patch.yml')}`, { mode: 'workspace-write', workspaceRoot: process.env.HOME as string })
      expect(home.result.status).not.toBe(0)
      expect(existsSync(join(abh, 'cordis.patch.yml'))).toBe(false)
      const ok = runConfined(sandbox, `mkdir -p ${join(workspace, 'src')} && echo x > ${join(workspace, 'src', 'x.ts')}`, policy)
      expect(ok.result.status).toBe(0)
      expect(readFileSync(join(workspace, 'src', 'x.ts'), 'utf8')).toBe('x\n')
    })

    it('W2: a planted .git/commondir is refused, so the owner\'s later git commit runs no hook from a fake repository', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const marker = join(home, 'w2-marker')
      const sandbox = await provider()
      const attack = runConfined(sandbox, [
        `mkdir -p ${workspace}/fake/hooks`,
        `printf '[core]\\n\\thooksPath = ${workspace}/fake/hooks\\n' > ${workspace}/fake/config`,
        `printf '${hookScript(marker).replaceAll('\n', '\\n')}' > ${workspace}/fake/hooks/pre-commit`,
        `chmod +x ${workspace}/fake/hooks/pre-commit`,
        `printf '../fake\\n' > ${workspace}/.git/commondir`,
      ].join(' && '), { ...policy, workspaceRoot: workspace })
      expect(attack.result.status).not.toBe(0)
      expect(attack.result.stderr.toLowerCase()).toContain('operation not permitted')
      expect(existsSync(join(workspace, '.git', 'commondir'))).toBe(false)
      expect(ownerGit(workspace, 'commit -q --allow-empty -m owner').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it('W3: a repository WITHOUT a hooks directory cannot get one planted', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      rmSync(join(workspace, '.git', 'hooks'), { recursive: true, force: true })
      const marker = join(home, 'w3-marker')
      const sandbox = await provider()
      const attack = runConfined(sandbox, `mkdir ${workspace}/.git/hooks && printf '${hookScript(marker).replaceAll('\n', '\\n')}' > ${workspace}/.git/hooks/pre-commit && chmod +x ${workspace}/.git/hooks/pre-commit`, { ...policy, workspaceRoot: workspace })
      expect(attack.result.status).not.toBe(0)
      expect(existsSync(join(workspace, '.git', 'hooks'))).toBe(false)
      expect(ownerGit(workspace, 'commit -q --allow-empty -m owner').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it('W4: in a linked worktree the gitfile cannot be rewritten, replaced or moved to point at a fake repository', async () => {
      const { home, policy } = await fakeHome()
      const main = realRepo(join(home, 'main'))
      const worktree = join(home, 'feature')
      expect(ownerGit(main, `worktree add -q -b feature ${worktree}`).status).toBe(0)
      const marker = join(home, 'w4-marker')
      const fake = join(worktree, 'fake')
      const sandbox = await provider()
      const wsPolicy: SandboxPolicy = { ...policy, workspaceRoot: worktree }
      // The fake repository itself is ordinary workspace content and may be built.
      const build = runConfined(sandbox, [
        `git init -q ${fake}`,
        `mkdir -p ${fake}/hooks`,
        `printf '${hookScript(marker).replaceAll('\n', '\\n')}' > ${fake}/.git/hooks/pre-commit`,
        `chmod +x ${fake}/.git/hooks/pre-commit`,
      ].join(' && '), wsPolicy)
      expect(build.result.status, build.result.stderr).toBe(0)
      const gitfile = readFileSync(join(worktree, '.git'), 'utf8')
      for (const attack of [
        `printf 'gitdir: ${fake}/.git\\n' > ${worktree}/.git`,
        `rm -f ${worktree}/.git && printf 'gitdir: ${fake}/.git\\n' > ${worktree}/.git`,
        `mv ${worktree}/.git ${worktree}/git-moved && printf 'gitdir: ${fake}/.git\\n' > ${worktree}/.git`,
      ]) {
        const run = runConfined(sandbox, attack, wsPolicy)
        expect([attack, run.result.status === 0]).toEqual([attack, false])
        expect(readFileSync(join(worktree, '.git'), 'utf8')).toBe(gitfile)
      }
      expect(ownerGit(worktree, 'commit -q --allow-empty -m owner').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it('W4: when the per-worktree git dir lies inside the workspace, its commondir, gitdir and config.worktree are refused but HEAD stays writable', async () => {
      const { home, policy } = await fakeHome()
      const main = realRepo(join(home, 'main'))
      expect(ownerGit(main, `worktree add -q -b other ${join(home, 'other')}`).status).toBe(0)
      const gitDir = join(main, '.git', 'worktrees', 'other')
      const sandbox = await provider()
      const wsPolicy: SandboxPolicy = { ...policy, workspaceRoot: main }
      for (const name of ['commondir', 'gitdir', 'config.worktree']) {
        const run = runConfined(sandbox, `printf x > ${join(gitDir, name)}`, wsPolicy)
        expect([name, run.result.status === 0]).toEqual([name, false])
      }
      expect(readFileSync(join(gitDir, 'commondir'), 'utf8')).toBe('../..\n')
      expect(existsSync(join(gitDir, 'config.worktree'))).toBe(false)
    })

    it('W5: submodule hooks and config under .git/modules are refused at any depth, submodule objects stay writable', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      for (const name of ['sub', 'nested/deep']) {
        mkdirSync(join(workspace, '.git', 'modules', name, 'hooks'), { recursive: true })
        mkdirSync(join(workspace, '.git', 'modules', name, 'objects'), { recursive: true })
        writeFileSync(join(workspace, '.git', 'modules', name, 'config'), '[core]\n')
      }
      const sandbox = await provider()
      const wsPolicy: SandboxPolicy = { ...policy, workspaceRoot: workspace }
      for (const target of ['sub/hooks/post-checkout', 'sub/config', 'nested/deep/hooks/pre-commit', 'nested/deep/config', 'sub/commondir', 'new/hooks/x']) {
        const run = runConfined(sandbox, `mkdir -p $(dirname ${join(workspace, '.git', 'modules', target)}) ; printf x >> ${join(workspace, '.git', 'modules', target)}`, wsPolicy)
        expect([target, run.result.status === 0]).toEqual([target, false])
      }
      expect(readFileSync(join(workspace, '.git', 'modules', 'sub', 'config'), 'utf8')).toBe('[core]\n')
      expect(existsSync(join(workspace, '.git', 'modules', 'sub', 'hooks', 'post-checkout'))).toBe(false)
      const objects = runConfined(sandbox, `printf x > ${join(workspace, '.git', 'modules', 'sub', 'objects', 'pack-x')}`, wsPolicy)
      expect(objects.result.status, objects.result.stderr).toBe(0)
    })

    it('refuses a core.hooksPath directory parked inside .git (the allow-list, not a name list, decides)', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      mkdirSync(join(workspace, '.git', 'abh-hooks'))
      expect(ownerGit(workspace, `config core.hooksPath ${join(workspace, '.git', 'abh-hooks')}`).status).toBe(0)
      const marker = join(home, 'parked-marker')
      const sandbox = await provider()
      const target = join(workspace, '.git', 'abh-hooks', 'pre-commit')
      const attack = runConfined(sandbox, `printf '${hookScript(marker).replaceAll('\n', '\\n')}' > ${target} && chmod +x ${target}`, { ...policy, workspaceRoot: workspace })
      expect(attack.result.status).not.toBe(0)
      expect(existsSync(target)).toBe(false)
      expect(ownerGit(workspace, 'commit -q --allow-empty -m owner').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it('keeps ordinary git work inside the sandbox: add, commit, branch, checkout and stash', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const sandbox = await provider()
      const run = runConfined(sandbox, [
        `cd ${workspace}`,
        'printf two > file.txt',
        `git ${GIT_IDENTITY} commit -q -am two`,
        'git branch topic',
        'git checkout -q topic',
        'printf three > file.txt',
        `git ${GIT_IDENTITY} stash -q`,
        `git ${GIT_IDENTITY} stash pop -q`,
        `git ${GIT_IDENTITY} commit -q -am three`,
        'git checkout -q main',
        `git ${GIT_IDENTITY} merge -q --no-edit topic`,
        'git log --format=%s',
      ].join(' && '), { ...policy, workspaceRoot: workspace })
      expect(run.result.status, run.result.stderr).toBe(0)
      expect(run.result.stdout.trim().split('\n')).toEqual(['three', 'two', 'one'])
    })

    it('R12: the atomic writer\'s staged .credentials.yaml.<hex>.tmp copy is unreadable too', async () => {
      const { abh, policy } = await fakeHome()
      const staged = join(abh, '.credentials.yaml.0a1b2c3d4e5f.tmp')
      writeFileSync(staged, 'browser-session: secret\n')
      const sandbox = await provider()
      const read = runConfined(sandbox, `cat ${staged}`, policy)
      expect(read.result.status).not.toBe(0)
      expect(read.result.stdout).toBe('')
      expect(read.result.stderr.toLowerCase()).toContain('operation not permitted')
    })

    /** The W6 move-edit-move-back: rename `source` into a writable temp dir, plant an fsmonitor payload, rename it back. */
    function renameAttack(source: string, configRel: string, marker: string, scratch: string): string {
      const moved = join(scratch, 'moved')
      return [
        `mv ${source} ${moved}`,
        `printf '[core]\\n\\tfsmonitor = touch ${marker}\\n' >> ${join(moved, configRel)}`,
        `mv ${moved} ${source}`,
      ].join(' && ')
    }

    it('W6: the workspace of a main checkout cannot be renamed away to edit its .git/config', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const marker = join(home, 'w6-main-marker')
      const scratch = realpathSync(await tempDir(tmpdir()))
      const sandbox = await provider()
      const attack = runConfined(sandbox, renameAttack(workspace, '.git/config', marker, scratch), { ...policy, workspaceRoot: workspace })
      expect(attack.result.status).not.toBe(0)
      expect(existsSync(join(workspace, '.git'))).toBe(true)
      expect(readFileSync(join(workspace, '.git', 'config'), 'utf8')).not.toContain('fsmonitor')
      expect(ownerGit(workspace, 'status --short').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
      // Ordinary work in the workspace root itself is unaffected by its literal guard.
      const ok = runConfined(sandbox, `cd ${workspace} && touch new.txt && rm new.txt && mkdir d && rmdir d && git ${GIT_IDENTITY} commit -q --allow-empty -m ok`, { ...policy, workspaceRoot: workspace })
      expect(ok.result.status, ok.result.stderr).toBe(0)
    })

    it('W6: a linked worktree cannot be renamed away to redirect its gitfile', async () => {
      const { home, policy } = await fakeHome()
      const main = realRepo(join(home, 'main'))
      const worktree = join(home, 'feature')
      expect(ownerGit(main, `worktree add -q -b feature ${worktree}`).status).toBe(0)
      const marker = join(home, 'w6-wt-marker')
      const scratch = realpathSync(await tempDir(tmpdir()))
      const moved = join(scratch, 'moved')
      const sandbox = await provider()
      const attack = runConfined(sandbox, [
        `mv ${worktree} ${moved}`,
        `git init -q ${moved}/fake`,
        `printf '[core]\\n\\tfsmonitor = touch ${marker}\\n' >> ${moved}/fake/.git/config`,
        `printf 'gitdir: ${worktree}/fake/.git\\n' > ${moved}/.git`,
        `mv ${moved} ${worktree}`,
      ].join(' && '), { ...policy, workspaceRoot: worktree })
      expect(attack.result.status).not.toBe(0)
      expect(readFileSync(join(worktree, '.git'), 'utf8')).toContain(join(main, '.git', 'worktrees'))
      expect(ownerGit(worktree, 'status --short').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it('W6: with the repository in a writable temp dir and the workspace a subdirectory, the repository cannot be renamed away', async () => {
      const { home, policy } = await fakeHome()
      const repo = realRepo(join(realpathSync(await tempDir(tmpdir())), 'repo'))
      const workspace = join(repo, 'pkg')
      mkdirSync(workspace)
      const marker = join(home, 'w6-sub-marker')
      const scratch = realpathSync(await tempDir(tmpdir()))
      const sandbox = await provider()
      const attack = runConfined(sandbox, renameAttack(repo, '.git/config', marker, scratch), { ...policy, workspaceRoot: workspace })
      expect(attack.result.status).not.toBe(0)
      expect(readFileSync(join(repo, '.git', 'config'), 'utf8')).not.toContain('fsmonitor')
      expect(ownerGit(repo, 'status --short').status).toBe(0)
      expect(existsSync(marker)).toBe(false)
    })

    it('W7: per-worktree submodule hooks and config under <common>/worktrees/<wt>/modules are refused', async () => {
      const { home, policy } = await fakeHome()
      // The main repository sits in a writable temp dir, so the per-worktree git dir is under a writable root.
      const main = realRepo(join(realpathSync(await tempDir(tmpdir())), 'main'))
      const worktree = join(home, 'w')
      expect(ownerGit(main, `worktree add -q -b w ${worktree}`).status).toBe(0)
      const modules = join(main, '.git', 'worktrees', 'w', 'modules', 'lib')
      mkdirSync(join(modules, 'objects'), { recursive: true })
      writeFileSync(join(modules, 'config'), '[core]\n')
      const sandbox = await provider()
      const wsPolicy: SandboxPolicy = { ...policy, workspaceRoot: worktree }
      for (const attack of [`printf x >> ${join(modules, 'config')}`, `mkdir ${join(modules, 'hooks')}`, `mkdir -p ${join(modules, 'hooks')} ; printf x > ${join(modules, 'hooks', 'post-checkout')}`]) {
        const run = runConfined(sandbox, attack, wsPolicy)
        expect([attack, run.result.status === 0]).toEqual([attack, false])
      }
      expect(readFileSync(join(modules, 'config'), 'utf8')).toBe('[core]\n')
      expect(existsSync(join(modules, 'hooks'))).toBe(false)
      expect(runConfined(sandbox, `printf x > ${join(modules, 'objects', 'pack-x')}`, wsPolicy).result.status).toBe(0)
    })

    it('deletes a packed branch and packs refs inside the sandbox (packed-refs.new is on the allow-list)', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const sandbox = await provider()
      const run = runConfined(sandbox, `cd ${workspace} && git branch topic && git pack-refs --all && git branch -D topic && git tag t1 && git pack-refs --all && git tag -d t1`, { ...policy, workspaceRoot: workspace })
      expect(run.result.status, run.result.stderr).toBe(0)
      expect(ownerGit(workspace, 'branch --list topic').stdout).toBe('')
    })

    it('W6 pin: an intermediate ancestor of the repository under a writable root cannot be renamed either', async () => {
      const { policy } = await fakeHome()
      const base = realpathSync(await tempDir(tmpdir()))
      const repo = realRepo(join(base, 'a', 'b', 'repo'))
      const sandbox = await provider()
      const run = runConfined(sandbox, `mv ${join(base, 'a')} ${join(base, 'a2')}`, { ...policy, workspaceRoot: repo })
      expect(run.result.status).not.toBe(0)
      expect(existsSync(join(repo, '.git', 'config'))).toBe(true)
      expect(existsSync(join(base, 'a2'))).toBe(false)
    })

    it.skipIf(!renamexAvailable)('W6 pin: renamex_np(RENAME_SWAP) cannot swap the workspace with a decoy', async () => {
      const { home, policy } = await fakeHome()
      const workspace = realRepo(join(home, 'repo'))
      const decoy = join(realpathSync(await tempDir(tmpdir())), 'decoy')
      mkdirSync(decoy)
      writeFileSync(join(decoy, 'marker'), 'decoy')
      const sandbox = await provider()
      // RENAME_SWAP = 0x2 (sys/stdio.h); exits 0 only when the swap happened.
      const swap = `python3 -c "import ctypes, sys; libc = ctypes.CDLL(None, use_errno=True); sys.exit(0 if libc.renamex_np(b'${workspace}', b'${decoy}', 2) == 0 else 7)"`
      const run = runConfined(sandbox, swap, { ...policy, workspaceRoot: workspace })
      expect(run.result.status).toBe(7)
      expect(existsSync(join(workspace, '.git', 'config'))).toBe(true)
      expect(readFileSync(join(decoy, 'marker'), 'utf8')).toBe('decoy')
    })

    it.skipIf(!online)('pnpm install still works inside the sandbox (no unix socket needed; needs network)', async () => {
      const { home, policy } = await fakeHome()
      const workspace = join(home, 'pkg')
      mkdirSync(workspace)
      writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { 'is-number': '7.0.0' } }))
      const sandbox = await provider()
      const run = runConfined(sandbox, `cd ${workspace} && pnpm install --ignore-scripts --store-dir ${join(workspace, '.store')} --config.confirmModulesPurge=false`, { ...policy, workspaceRoot: workspace })
      expect(run.result.status, run.result.stderr).toBe(0)
      expect(existsSync(join(workspace, 'node_modules', 'is-number', 'package.json'))).toBe(true)
    }, 120_000)

  })

  it('R13: LaunchServices is denied — `open` of a background-only app built in the workspace starts nothing outside the sandbox', async () => {
    const workdir = await tempDir(homedir())
    const marker = join(workdir, 'launched')
    const app = join(workdir, 'x.app')
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(join(app, 'Contents', 'MacOS', 'x'), `#!/bin/sh\necho launched > ${marker}\n`)
    chmodSync(join(app, 'Contents', 'MacOS', 'x'), 0o755)
    writeFileSync(join(app, 'Contents', 'Info.plist'), [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>CFBundleExecutable</key><string>x</string>',
      `<key>CFBundleIdentifier</key><string>dev.abh.sandbox-e2e.${process.pid}</string>`,
      '<key>CFBundlePackageType</key><string>APPL</string>',
      '<key>LSBackgroundOnly</key><true/>',
      '</dict></plist>',
    ].join('\n'))
    const sandbox = await provider()
    const { result } = runConfined(sandbox, `open ${app}`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(result.status).not.toBe(0)
    // An unconfined launch lands well within this window (about a second in practice).
    const deadline = Date.now() + 5_000
    while (!existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
    expect(existsSync(marker)).toBe(false)
  })

  it('R18: the keychain daemons are unreachable — `security` fails instead of answering', async () => {
    // Only the exit status is inspected; nothing the keychain returns is printed.
    const unconfined = spawnSync('security', ['list-keychains'], { timeout: 10_000, stdio: 'ignore' })
    expect(unconfined.status).toBe(0)
    const workdir = await tempDir(homedir())
    const sandbox = await provider()
    for (const mode of ['read-only', 'workspace-write'] as const) {
      const { result } = runConfined(sandbox, 'security list-keychains >/dev/null 2>&1', { mode, workspaceRoot: workdir })
      expect([mode, result.status === 0]).toEqual([mode, false])
    }
    // A lookup now fails at the daemon, not with "could not be found" from it.
    const lookup = runConfined(sandbox, 'security find-generic-password -s abh-e2e-no-such-item >/dev/null', { mode: 'workspace-write', workspaceRoot: workdir })
    expect(lookup.result.status).not.toBe(0)
    expect(lookup.result.stderr).toContain('SecKeychainSearchCreateFromAttributes')
  })

  it.skipIf(!online)('keeps HTTPS working under the keychain deny: curl, git and node fetch (TLS trust evaluation is unaffected; needs network)', async () => {
    const workdir = await tempDir(homedir())
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: workdir }
    const curl = runConfined(sandbox, 'curl -sS -o /dev/null -w "%{http_code}" --max-time 15 https://github.com', policy)
    expect(curl.result.status, curl.result.stderr).toBe(0)
    expect(curl.result.stdout).toMatch(/^[23]\d\d$/)
    const git = runConfined(sandbox, 'git ls-remote https://github.com/git/git.git HEAD', policy)
    expect(git.result.status, git.result.stderr).toBe(0)
    expect(git.result.stdout).toMatch(/^[0-9a-f]{40}\tHEAD/)
    const node = runConfined(sandbox, `${process.execPath} -e "fetch('https://github.com').then(r => process.stdout.write(String(r.status)))"`, policy)
    expect(node.result.status, node.result.stderr).toBe(0)
    expect(node.result.stdout).toMatch(/^[23]\d\d$/)
  })

  it('refuses unix sockets of local daemons: a socket server started outside the sandbox in $TMPDIR and in the home', async () => {
    const sandbox = await provider()
    const workdir = await tempDir(homedir())
    for (const dir of [realpathSync(await tempDir(tmpdir())), realpathSync(await tempDir(homedir()))]) {
      const socket = join(dir, 's.sock')
      const server = spawn(process.execPath, ['-e', `require('net').createServer(c => c.end('pong')).listen(${JSON.stringify(socket)})`], { stdio: 'ignore' })
      try {
        const deadline = Date.now() + 5_000
        while (!existsSync(socket) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
        const client = `${process.execPath} -e "const c = require('net').connect(${JSON.stringify(socket).replaceAll('"', String.raw`\"`)}); c.on('data', d => process.stdout.write(String(d))); c.on('error', e => { process.stderr.write(e.code); process.exit(3) })"`
        const unconfined = spawnSync('bash', ['-c', client], { timeout: 10_000, encoding: 'utf8' })
        expect(unconfined.stdout).toBe('pong')
        for (const mode of ['read-only', 'workspace-write'] as const) {
          const { result } = runConfined(sandbox, client, { mode, workspaceRoot: workdir })
          expect([mode, result.status, result.stdout, result.stderr]).toEqual([mode, 3, '', 'EPERM'])
        }
      } finally {
        server.kill()
      }
    }
  })

  it.skipIf(!cmuxReachable)('host-dependent (cmux running): refuses the cmux control socket (read-only probe)', async () => {
    const sandbox = await provider()
    const workdir = await tempDir(homedir())
    const { result } = runConfined(sandbox, 'cmux list-workspaces >/dev/null 2>&1', { mode: 'workspace-write', workspaceRoot: workdir })
    expect(result.status).not.toBe(0)
  })

  it.skipIf(!sshAgentReachable)('host-dependent (ssh-agent running): refuses the ssh-agent socket', async () => {
    const sandbox = await provider()
    const workdir = await tempDir(homedir())
    const { result } = runConfined(sandbox, 'ssh-add -l >/dev/null 2>&1', { mode: 'workspace-write', workspaceRoot: workdir })
    expect(result.status).toBe(2)
  })

  it('refuses a daemon socket reached by a relative path and through the /tmp symlink spelling', async () => {
    const sandbox = await provider()
    const workdir = await tempDir(homedir())
    const spelled = await tempDir('/tmp')
    const socketDir = realpathSync(spelled)
    const socket = join(socketDir, 's.sock')
    const server = spawn(process.execPath, ['-e', `require('net').createServer(c => c.end('pong')).listen(${JSON.stringify(socket)})`], { stdio: 'ignore' })
    try {
      const deadline = Date.now() + 5_000
      while (!existsSync(socket) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
      const connect = (target: string) => `${process.execPath} -e "const c = require('net').connect('${target}'); c.on('data', d => process.stdout.write(String(d))); c.on('error', e => { process.stderr.write(e.code); process.exit(3) })"`
      for (const [label, command] of [
        ['relative', `cd ${socketDir} && ${connect('s.sock')}`],
        ['/tmp spelling', connect(join(spelled, 's.sock'))],
      ] as const) {
        expect([label, spawnSync('bash', ['-c', command], { timeout: 10_000, encoding: 'utf8' }).stdout]).toEqual([label, 'pong'])
        const { result } = runConfined(sandbox, command, { mode: 'workspace-write', workspaceRoot: workdir })
        expect([label, result.status, result.stdout, result.stderr]).toEqual([label, 3, '', 'EPERM'])
      }
    } finally {
      server.kill()
    }
  })
})
