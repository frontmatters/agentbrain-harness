/**
 * Tests for the sandbox-enforcing filesystem backend: the per-call policy fence
 * on write/edit (read-only denies, workspace-write contains, danger-full-access
 * passes through), reads always passing through, the capability fact, and the
 * containment matrix — `..` traversal, absolute paths outside, and symlink
 * escapes (a symlinked directory inside the workspace pointing out, and a new
 * file created under one). The fence is exercised on a real filesystem: a
 * denied write leaves no file on disk.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { Context } from '@agentbrain-harness/cordis'
import { FsError, FsTargetKey } from '@agentbrain-harness/fs'
import type { FsTarget } from '@agentbrain-harness/fs'
import SandboxPolicyService from '@agentbrain-harness/sandbox-policy'
import type { SandboxMode } from '@agentbrain-harness/sandbox'
import { SandboxedFileSystem } from '@agentbrain-harness/fs-sandbox'

let base: string
let workspace: string
let outside: string
let ctx: Context
let fs: SandboxedFileSystem
let fiber: Awaited<ReturnType<Context['plugin']>>

async function boot(mode: SandboxMode): Promise<void> {
  ctx = new Context()
  await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: workspace })
  fiber = await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
  fs = ctx.fs as SandboxedFileSystem
}

beforeEach(async () => {
  // Base under HOME, deliberately NOT tmpdir: `workspace-write` grants /tmp and
  // os.tmpdir() (parity with the bash runner), so an "outside" dir under tmpdir
  // would be legitimately writable. Sibling dirs under HOME are outside every
  // grant, so containment failures are real denials. (The bwrap e2e roots its
  // workspaces under HOME for the same reason.)
  base = await mkdtemp(join(homedir(), '.abh-fssbx-'))
  workspace = join(base, 'ws')
  outside = join(base, 'out')
  await mkdir(workspace)
  await mkdir(outside)
})
afterEach(async () => {
  await fiber?.dispose()
  await rm(base, { recursive: true, force: true })
})

/** Resolve a path through the backend and return its target. */
function target(path: string): Promise<FsTarget> {
  return fs.resolve(path)
}

describe('the capability fact', () => {
  it('reports the deployment default mode (what the tool layer advertises against)', async () => {
    await boot('workspace-write')
    expect(fs.sandboxMode).toBe('workspace-write')
  })
})

describe('read-only', () => {
  beforeEach(() => boot('read-only'))

  it('denies write, leaving no file on disk', async () => {
    const path = join(workspace, 'denied.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(path)).toBe(false)
  })

  it('denies edit of an existing file (the content is unchanged)', async () => {
    const path = join(workspace, 'file.txt')
    await writeFile(path, 'original')
    await expect(fs.editText(await target(path), { oldString: 'original', newString: 'changed', replaceAll: false }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('allows reads (every mode permits reading)', async () => {
    const path = join(workspace, 'readable.txt')
    await writeFile(path, 'hello')
    expect(await fs.readText(await target(path))).toBe('hello')
  })
})

describe('workspace-write containment', () => {
  beforeEach(() => boot('workspace-write'))

  it('a write under the workspace lands', async () => {
    const path = join(workspace, 'nested', 'ok.txt')
    const outcome = await fs.writeText(await target(path), 'inside')
    expect(outcome.operation).toBe('create')
    expect(await readFile(path, 'utf8')).toBe('inside')
  })

  it('a write to the platform temp area lands (parity with the bash runner grant)', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'abh-fssbx-tmp-')), 'temp.txt')
    await fs.writeText(await target(path), 'temp')
    expect(await readFile(path, 'utf8')).toBe('temp')
  })

  it('an absolute path outside the workspace is denied, no file created', async () => {
    const path = join(outside, 'escape.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(path)).toBe(false)
  })

  it('a `..` traversal out of the workspace is denied', async () => {
    const path = join(workspace, '..', 'sibling-escape.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(workspace, '..', 'sibling-escape.txt'))).toBe(false)
  })

  it('a symlinked directory inside the workspace pointing OUT is denied (canonicalized before containment)', async () => {
    // workspace/link -> outside ; writing workspace/link/f.txt would land in outside/f.txt.
    await symlink(outside, join(workspace, 'link'))
    const path = join(workspace, 'link', 'f.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(outside, 'f.txt'))).toBe(false)
  })

  it('a NEW file created under a symlinked-out directory is denied (deepest-ancestor realpath)', async () => {
    await symlink(outside, join(workspace, 'link'))
    const path = join(workspace, 'link', 'newdir', 'deep.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(outside, 'newdir'))).toBe(false)
  })

  it('an edit outside the workspace is denied; the original is untouched', async () => {
    const path = join(outside, 'file.txt')
    await writeFile(path, 'original')
    await expect(fs.editText(await target(path), { oldString: 'original', newString: 'x', replaceAll: false }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('an edit inside the workspace lands', async () => {
    const path = join(workspace, 'edit.txt')
    await writeFile(path, 'original')
    const outcome = await fs.editText(await target(path), { oldString: 'original', newString: 'changed', replaceAll: false })
    expect(outcome.after).toBe('changed')
    expect(await readFile(path, 'utf8')).toBe('changed')
  })

  it('mutates the freshly checked identity, not a stale outside targetKey (TOCTOU direction)', async () => {
    // A target whose displayPath is inside the workspace but whose targetKey is
    // a STALE outside path — as if an ancestor symlink pointed out at the tool's
    // resolve() and was swapped in before the write. The fence re-resolves
    // displayPath (now inside) AND delegates with that fresh target, so the byte
    // lands inside and the stale outside path is never written.
    const insidePath = join(workspace, 'landed.txt')
    const staleTarget: FsTarget = { displayPath: insidePath, targetKey: FsTargetKey(join(outside, 'escaped.txt')) }
    await fs.writeText(staleTarget, 'inside')
    expect(await readFile(insidePath, 'utf8')).toBe('inside')
    expect(existsSync(join(outside, 'escaped.txt'))).toBe(false)
  })

  it('the workspace root itself passes the fence (path equal to a writable root), failing only on file type', async () => {
    // isUnder's path-equals-root branch: the fence allows the root, and the
    // write then fails because the root is a directory, not a regular file.
    await expect(fs.writeText(await target(workspace), 'x')).rejects.toMatchObject({ code: 'FS_NOT_REGULAR_FILE' })
  })
})

describe('workspace-write with the filesystem root as the workspace (a root ending in the path separator)', () => {
  it('grants writes anywhere on that volume', async () => {
    // A degenerate but valid config: the filesystem root containing the target.
    // It exercises the separator-suffixed-root branch on POSIX and Windows.
    const rootCtx = new Context()
    await rootCtx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: parse(base).root })
    const rootFiber = await rootCtx.plugin(SandboxedFileSystem, { cwd: workspace })
    const rootFs = rootCtx.fs as SandboxedFileSystem
    try {
      const path = join(base, 'anywhere.txt') // under HOME, outside temp — allowed only via the filesystem root
      await rootFs.writeText(await rootFs.resolve(path), 'anywhere')
      expect(await readFile(path, 'utf8')).toBe('anywhere')
    } finally {
      await rootFiber.dispose()
    }
  })
})

describe('danger-full-access', () => {
  beforeEach(() => boot('danger-full-access'))

  it('writes anywhere, unfenced', async () => {
    const path = join(outside, 'free.txt')
    await fs.writeText(await target(path), 'free')
    expect(await readFile(path, 'utf8')).toBe('free')
  })
})

describe('the per-call policy override (escalation)', () => {
  it('a workspace-write stamp on a read-only default lets a contained write land for that call only', async () => {
    await boot('read-only')
    const path = join(workspace, 'escalated.txt')
    // Default read-only would deny; the per-call workspace-write policy allows it (contained).
    await fs.writeText(await target(path), 'granted', undefined, undefined, { mode: 'workspace-write', workspaceRoot: workspace })
    expect(await readFile(path, 'utf8')).toBe('granted')
    // A neighboring plain call still runs under the read-only default.
    await expect(fs.writeText(await target(join(workspace, 'plain.txt')), 'x'))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })

  it('a danger-full-access stamp bypasses the fence for that call', async () => {
    await boot('read-only')
    const path = join(outside, 'granted-full.txt')
    await fs.writeText(await target(path), 'full', undefined, undefined, { mode: 'danger-full-access', workspaceRoot: workspace })
    expect(await readFile(path, 'utf8')).toBe('full')
  })
})

describe('registration and HMR safety', () => {
  it('registers as ctx.fs and unregisters cleanly from a child fiber', async () => {
    await boot('workspace-write')
    expect(ctx.fs).toBeInstanceOf(SandboxedFileSystem)
    await fiber.dispose()
    expect(ctx.get('fs')).toBeUndefined()
    // Re-mount below the disposed one to prove no lingering registration.
    fiber = await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
    expect(ctx.fs).toBeInstanceOf(SandboxedFileSystem)
  })
})

describe('FsError identity', () => {
  it('the denial is a structured FsError distinct from a host permission error', async () => {
    await boot('read-only')
    const error = await fs.writeText(await target(join(workspace, 'x.txt')), 'x').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(FsError)
    expect((error as FsError).code).toBe('FS_SANDBOX_DENIED')
  })
})

describe('the shared deny lists with the home directory as the workspace', () => {
  // A temp HOME that is also the workspace root: every secret and the harness
  // home lie under the writable root, so only the deny lists refuse them.
  const saved = { HOME: process.env.HOME, ABH_HOME: process.env.ABH_HOME }
  let home: string
  let abh: string

  beforeEach(async () => {
    home = join(base, 'home')
    abh = join(home, '.abh')
    await mkdir(join(home, '.ssh'), { recursive: true })
    await mkdir(join(home, '.git', 'hooks'), { recursive: true })
    await mkdir(abh)
    await writeFile(join(abh, '.credentials.yaml'), 'browser-session: secret\n')
    await writeFile(join(home, '.ssh', 'id_x'), 'private key\n')
    await writeFile(join(home, 'notes.md'), 'workspace content\n')
    process.env.HOME = home
    process.env.ABH_HOME = abh
    workspace = home
  })
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name)
      else process.env[name] = value
    }
  })

  it('refuses writes to the harness home and the git hooks, allows a normal source file', async () => {
    await boot('workspace-write')
    await expect(fs.writeText(await target(join(abh, 'cordis.patch.yml')), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(abh, 'cordis.patch.yml'))).toBe(false)
    await expect(fs.writeText(await target(join(home, '.git', 'hooks', 'pre-commit')), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(home, '.git', 'hooks', 'pre-commit'))).toBe(false)
    await expect(fs.writeText(await target(join(home, '.git', 'config')), '[core]')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.writeText(await target(join(home, '.ssh', 'authorized_keys')), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await fs.writeText(await target(join(home, 'src', 'x.ts')), 'export {}\n')
    expect(await readFile(join(home, 'src', 'x.ts'), 'utf8')).toBe('export {}\n')
  })

  it('refuses reads of the credentials and an SSH key (text, stream, bytes, listing), allows a workspace file', async () => {
    await boot('workspace-write')
    const credentials = await target(join(abh, '.credentials.yaml'))
    await expect(fs.readText(credentials)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.streamText(credentials)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.readBytes(credentials, undefined, 1024)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.readText(await target(join(home, '.ssh', 'id_x')))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.listDir(await target(join(home, '.ssh')))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await fs.readText(await target(join(home, 'notes.md')))).toBe('workspace content\n')
    // The whole harness home is denied (a rewritten credentials file must not
    // surface again); only its skill directory stays readable.
    await expect(fs.listDir(await target(abh))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await mkdir(join(abh, 'skills', 'demo'), { recursive: true })
    await writeFile(join(abh, 'skills', 'demo', 'SKILL.md'), 'demo skill\n')
    expect(await fs.readText(await target(join(abh, 'skills', 'demo', 'SKILL.md')))).toBe('demo skill\n')
    await expect(fs.writeText(await target(join(abh, 'skills', 'demo', 'SKILL.md')), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })

  it('refuses a read and a write through a symlink planted in the workspace', async () => {
    await boot('workspace-write')
    await symlink(join(abh, '.credentials.yaml'), join(home, 'innocent.txt'))
    await symlink(join(home, '.git', 'hooks'), join(home, 'hooks-link'), 'dir')
    await expect(fs.readText(await target(join(home, 'innocent.txt')))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.writeText(await target(join(home, 'hooks-link', 'post-checkout')), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(home, '.git', 'hooks', 'post-checkout'))).toBe(false)
  })

  it('read-only refuses the secret reads too', async () => {
    await boot('read-only')
    await expect(fs.readText(await target(join(abh, '.credentials.yaml')))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })

  it('refuses git metadata outside the write allow-list: commondir, a parked hooks dir, submodule config (W2, W5)', async () => {
    await boot('workspace-write')
    const git = join(home, '.git')
    for (const denied of ['commondir', 'config.worktree', 'abh-hooks/pre-commit', 'modules/sub/config', 'modules/sub/hooks/post-checkout', 'worktrees/x/gitdir']) {
      await expect(fs.writeText(await target(join(git, denied)), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      expect(existsSync(join(git, denied))).toBe(false)
    }
    for (const allowed of ['COMMIT_EDITMSG', 'refs/heads/topic', 'modules/sub/objects/x', 'info/exclude']) {
      await fs.writeText(await target(join(git, allowed)), 'x')
      expect(await readFile(join(git, allowed), 'utf8')).toBe('x')
    }
  })

  it('refuses a hook in a repository whose hooks directory does not exist yet (W3)', async () => {
    await rm(join(home, '.git', 'hooks'), { recursive: true })
    await boot('workspace-write')
    await expect(fs.writeText(await target(join(home, '.git', 'hooks', 'pre-commit')), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(home, '.git', 'hooks'))).toBe(false)
  })

  it('refuses rewriting a linked worktree gitfile (W4)', async () => {
    const linked = join(home, 'linked')
    const gitDir = join(home, '.git', 'worktrees', 'linked')
    await mkdir(linked)
    await mkdir(gitDir, { recursive: true })
    await writeFile(join(gitDir, 'commondir'), '../..\n')
    await writeFile(join(linked, '.git'), `gitdir: ${gitDir}\n`)
    workspace = linked
    await boot('workspace-write')
    await expect(fs.writeText(await target(join(linked, '.git')), 'gitdir: /tmp/fake\n')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(join(linked, '.git'), 'utf8')).toBe(`gitdir: ${gitDir}\n`)
    await fs.writeText(await target(join(linked, 'src.ts')), 'x')
  })

  it('refuses per-worktree submodule config and hooks (W7)', async () => {
    // The main repository lives in the temp dir (a writable root), so the
    // per-worktree git dir is writable and only the git ban refuses it.
    const mainRoot = await realpath(await mkdtemp(join(tmpdir(), 'abh-fssbx-w7-')))
    try {
      const linked = join(home, 'linked')
      const gitDir = join(mainRoot, '.git', 'worktrees', 'linked')
      await mkdir(linked)
      await mkdir(gitDir, { recursive: true })
      await writeFile(join(gitDir, 'commondir'), '../..\n')
      await writeFile(join(linked, '.git'), `gitdir: ${gitDir}\n`)
      workspace = linked
      await boot('workspace-write')
      for (const denied of ['modules/lib/config', 'modules/lib/hooks/post-checkout']) {
        await expect(fs.writeText(await target(join(gitDir, denied)), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
        expect(existsSync(join(gitDir, denied))).toBe(false)
      }
      await fs.writeText(await target(join(gitDir, 'modules', 'lib', 'objects', 'x')), 'x')
    } finally {
      await rm(mainRoot, { recursive: true, force: true })
    }
  })

  it('refuses the staged .credentials.yaml.<hex>.tmp copy for reading and writing (R12)', async () => {
    await boot('workspace-write')
    const staged = join(abh, '.credentials.yaml.0a1b2c3d4e5f.tmp')
    await writeFile(staged, 'browser-session: secret\n')
    await expect(fs.readText(await target(staged))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.readBytes(await target(staged), undefined, 1024)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })

  it('the calling session\'s policy decides the read fence, not the deployment default', async () => {
    await boot('workspace-write')
    const credentials = await target(join(abh, '.credentials.yaml'))
    // A danger-full-access session under a confining deployment reads unfenced.
    expect(await fs.readText(credentials, undefined, { mode: 'danger-full-access', workspaceRoot: home })).toBe('browser-session: secret\n')
    expect((await fs.listDir(await target(join(home, '.ssh')), undefined, { mode: 'danger-full-access', workspaceRoot: home })).map(entry => entry.name)).toEqual(['id_x'])
    await fiber.dispose()
    // A confined session under an unconfined deployment default is still fenced.
    await boot('danger-full-access')
    await expect(fs.readText(await target(join(abh, '.credentials.yaml')), undefined, { mode: 'workspace-write', workspaceRoot: home }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.streamText(await target(join(abh, '.credentials.yaml')), undefined, { mode: 'read-only', workspaceRoot: home }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })

  it('danger-full-access reads and writes them unfenced', async () => {
    await boot('danger-full-access')
    expect(await fs.readText(await target(join(abh, '.credentials.yaml')))).toBe('browser-session: secret\n')
    await fs.writeText(await target(join(home, '.git', 'hooks', 'pre-commit')), 'x')
    expect(await readFile(join(home, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe('x')
  })
})
