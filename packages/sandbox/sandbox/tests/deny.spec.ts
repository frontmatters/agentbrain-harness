/**
 * The shared confinement deny lists: which secrets every confined mode may not
 * read, which host-config paths may not be written under a writable root, how
 * `$ABH_HOME` resolves (exactly like the harness), and that every path comes
 * back canonical even when its tail does not exist yet.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  GIT_MODULES_GUARD,
  canonicalPathDeep,
  confinedAbhHome,
  gitModulesGuardSource,
  localDaemonSocketDirs,
  hostConfigWriteDenyPaths,
  isGitMetadataWriteDenied,
  isSecretReadPath,
  lexicallyUnder,
  protectedGitDirs,
  secretReadAllowPaths,
  secretReadDenyPaths,
  secretReadDenyPrefixes,
  workspaceGitLayout,
} from '@agentbrain-harness/sandbox'

function tempHome(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'abh-deny-spec-')))
  created.push(dir)
  return dir
}

const created: string[] = []
afterAll(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('confinedAbhHome', () => {
  it('follows $ABH_HOME, else ~/.abh, and treats a blank $ABH_HOME as unset', () => {
    const home = tempHome()
    expect(confinedAbhHome({ home, env: { ABH_HOME: join(home, 'custom') } })).toBe(join(home, 'custom'))
    expect(confinedAbhHome({ home, env: {} })).toBe(join(home, '.abh'))
    expect(confinedAbhHome({ home, env: { ABH_HOME: '   ' } })).toBe(join(home, '.abh'))
  })
})

describe('secretReadDenyPaths', () => {
  it('lists the harness credentials and .env plus the common credential homes on every platform', () => {
    const home = tempHome()
    const paths = secretReadDenyPaths({ home, env: { ABH_HOME: join(home, 'h') }, platform: 'linux' })
    for (const expected of [
      join(home, 'h', '.credentials.yaml'), join(home, 'h', '.env'),
      join(home, '.ssh'), join(home, '.aws'), join(home, '.config', 'gh'), join(home, '.netrc'),
      join(home, '.docker', 'config.json'), join(home, '.npmrc'), join(home, '.pypirc'), join(home, '.git-credentials'),
      join(home, '.config', 'gcloud'), join(home, '.azure'), join(home, '.kube', 'config'),
      join(home, '.gnupg', 'private-keys-v1.d'), join(home, '.gnupg', 'secring.gpg'),
      join(home, '.wrangler', 'config', 'default.toml'), join(home, '.config', 'netlify', 'config.json'), join(home, '.huggingface', 'token'),
      join(home, '.codex', 'auth.json'), join(home, '.cache', 'huggingface', 'token'), join(home, '.config', 'anthropic'),
      join(home, '.config', 'hub'), join(home, '.cargo', 'credentials.toml'), join(home, '.vault-token'),
    ]) {
      expect(paths).toContain(expected)
    }
  })

  it('denies only the gpg private keys, not ~/.gnupg (gpg --verify keeps working)', () => {
    const home = tempHome()
    const paths = secretReadDenyPaths({ home, env: {}, platform: 'linux' })
    expect(paths).not.toContain(join(home, '.gnupg'))
    expect(paths).toContain(join(home, '.gnupg', 'private-keys-v1.d'))
  })

  it('adds the macOS netlify token only on darwin', () => {
    const home = tempHome()
    expect(secretReadDenyPaths({ home, env: {}, platform: 'darwin' })).toContain(join(home, 'Library', 'Preferences', 'netlify', 'config.json'))
  })

  it('adds the macOS keychains and browser profiles only on darwin', () => {
    const home = tempHome()
    const darwin = secretReadDenyPaths({ home, env: {}, platform: 'darwin' })
    for (const expected of [
      join(home, 'Library', 'Keychains'),
      join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
      join(home, 'Library', 'Application Support', 'Chromium'),
      join(home, 'Library', 'Application Support', 'BraveSoftware'),
      join(home, 'Library', 'Application Support', 'Microsoft Edge'),
      join(home, 'Library', 'Application Support', 'Arc'),
      join(home, 'Library', 'Application Support', 'Firefox'),
      join(home, 'Library', 'Safari'),
      join(home, 'Library', 'Cookies'),
    ]) {
      expect(darwin).toContain(expected)
    }
    expect(secretReadDenyPaths({ home, env: {}, platform: 'linux' })).not.toContain(join(home, 'Library', 'Keychains'))
  })

  it('adds the Linux browser profiles only on linux', () => {
    const home = tempHome()
    const linux = secretReadDenyPaths({ home, env: {}, platform: 'linux' })
    for (const app of ['google-chrome', 'chromium', 'BraveSoftware', 'microsoft-edge']) expect(linux).toContain(join(home, '.config', app))
    expect(linux).toContain(join(home, '.mozilla'))
    expect(secretReadDenyPaths({ home, env: {}, platform: 'darwin' })).not.toContain(join(home, '.mozilla'))
  })

  it('adds the Windows browser profiles from %LOCALAPPDATA% / %APPDATA%, and skips them when those are unset', () => {
    const home = tempHome()
    const windows = secretReadDenyPaths({ home, env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, platform: 'win32' })
    expect(windows).toContain(win32.join('C:\\Users\\u\\AppData\\Local', 'Google', 'Chrome', 'User Data'))
    expect(windows).toContain(win32.join('C:\\Users\\u\\AppData\\Roaming', 'Mozilla'))
    const bare = secretReadDenyPaths({ home, env: {}, platform: 'win32' })
    expect(bare.some(path => path.includes('User Data'))).toBe(false)
  })

  it('returns canonical spellings through a symlinked home, even for absent files', () => {
    const real = tempHome()
    const link = join(tempHome(), 'home-link')
    symlinkSync(real, link)
    const paths = secretReadDenyPaths({ home: link, env: {}, platform: 'linux' })
    expect(paths).toContain(join(real, '.ssh'))
    expect(paths).toContain(join(real, '.abh', '.credentials.yaml'))
    expect(paths.some(path => path.startsWith(link))).toBe(false)
  })
})

describe('isSecretReadPath', () => {
  const options = { env: { ABH_HOME: '/Users/a/.abh' }, home: '/Users/a' }

  it('denies the store, its temp copies and paths below a denied dir', () => {
    expect(isSecretReadPath('/Users/a/.abh/.credentials.yaml', { ...options, platform: 'linux' })).toBe(true)
    expect(isSecretReadPath('/Users/a/.abh/.credentials.yaml.1a2b.tmp', { ...options, platform: 'linux' })).toBe(true)
    expect(isSecretReadPath('/Users/a/.ssh/id_ed25519', { ...options, platform: 'linux' })).toBe(true)
    expect(isSecretReadPath('/Users/a/.sshkeys/note', { ...options, platform: 'linux' })).toBe(false)
  })

  it('denies everything in the harness home except its skill directory', () => {
    // A file the harness creates later in its home (a rewritten credentials
    // document) is covered by the directory, not by a per-name entry.
    expect(isSecretReadPath('/Users/a/.abh/sessions/x.jsonl', { ...options, platform: 'linux' })).toBe(true)
    expect(isSecretReadPath('/Users/a/.abh/skills/demo/SKILL.md', { ...options, platform: 'linux' })).toBe(false)
    expect(secretReadDenyPaths({ ...options, platform: 'linux' })).toContain('/Users/a/.abh')
    expect(secretReadAllowPaths(options)).toEqual(['/Users/a/.abh/skills'])
  })

  it('folds case only where the platform does', () => {
    expect(isSecretReadPath('/Users/a/.ABH/.CREDENTIALS.YAML', { ...options, platform: 'darwin' })).toBe(true)
    expect(isSecretReadPath('/Users/a/.SSH/id_ed25519', { ...options, platform: 'darwin' })).toBe(true)
    expect(isSecretReadPath('/Users/a/.SSH/id_ed25519', { ...options, platform: 'linux' })).toBe(false)
  })

  it('leaves ordinary files readable on a case-folding platform, after checking the folded name prefixes too', () => {
    expect(isSecretReadPath('/Users/a/Notes/todo.md', { ...options, platform: 'darwin' })).toBe(false)
    expect(isSecretReadPath('/Users/a/.Credentials.yaml', { ...options, platform: 'darwin' })).toBe(false)
  })

  it('judges by the host platform when none is given', () => {
    for (const path of ['/Users/a/.SSH/id_ed25519', '/Users/a/.ssh/id_ed25519', '/Users/a/Notes/todo.md']) {
      expect([path, isSecretReadPath(path, options)]).toEqual([path, isSecretReadPath(path, { ...options, platform: process.platform })])
    }
    expect(isSecretReadPath('/Users/a/.ssh/id_ed25519', options)).toBe(true)
  })
})

describe('hostConfigWriteDenyPaths', () => {
  it('denies the harness home and every configuration name of the workspace git dir, present or not', () => {
    const home = tempHome()
    const workspace = join(home, 'ws')
    mkdirSync(join(workspace, '.git', 'hooks'), { recursive: true })
    const git = join(workspace, '.git')
    expect(hostConfigWriteDenyPaths(workspace, { home, env: {} })).toEqual([
      join(home, '.abh'),
      ...['config', 'config.worktree', 'commondir', 'gitdir', 'hooks'].map(name => join(git, name)),
    ])
  })

  it('lists a missing hooks directory of an existing repository (W3: it must not be creatable)', () => {
    const home = tempHome()
    const workspace = join(home, 'ws')
    mkdirSync(join(workspace, '.git'), { recursive: true })
    expect(hostConfigWriteDenyPaths(workspace, { home, env: {} })).toContain(join(workspace, '.git', 'hooks'))
  })

  it('without a repository still lists the would-be .git/hooks and .git/config for the fs fence', () => {
    const home = tempHome()
    const workspace = join(home, 'ws')
    mkdirSync(workspace)
    expect(hostConfigWriteDenyPaths(workspace, { home, env: {} })).toEqual([
      join(home, '.abh'), join(workspace, '.git', 'hooks'), join(workspace, '.git', 'config'),
    ])
  })

  it('in a linked worktree denies the configuration of BOTH the per-worktree git dir and the common dir (W4)', () => {
    const { workspace, common, gitDir } = linkedWorktree()
    const paths = hostConfigWriteDenyPaths(workspace, { home: tempHome(), env: {} })
    for (const dir of [common, gitDir]) {
      for (const name of ['config', 'config.worktree', 'commondir', 'gitdir', 'hooks']) expect(paths).toContain(join(dir, name))
    }
    expect(paths.some(path => path.startsWith(join(workspace, '.git') + '/'))).toBe(false)
  })

  it('deduplicates when the workspace root IS the harness home parent (no duplicate entries)', () => {
    const home = tempHome()
    const paths = hostConfigWriteDenyPaths(home, { home, env: { ABH_HOME: join(home, '.abh') } })
    expect(new Set(paths).size).toBe(paths.length)
  })
})

describe('canonicalPathDeep', () => {
  it('resolves the deepest existing ancestor and re-appends the missing tail', () => {
    const real = tempHome()
    const link = join(tempHome(), 'link')
    symlinkSync(real, link)
    expect(canonicalPathDeep(join(link, 'missing', 'file'))).toBe(join(real, 'missing', 'file'))
    expect(canonicalPathDeep(link)).toBe(real)
  })

  it('returns a wholly missing path as spelled', () => {
    expect(canonicalPathDeep('/definitely-not-here-abh/x')).toBe('/definitely-not-here-abh/x')
  })
})

/** A main repository plus a linked worktree laid out exactly like `git worktree add` (relative commondir). */
function linkedWorktree() {
  const root = tempHome()
  const common = join(root, 'main', '.git')
  const gitDir = join(common, 'worktrees', 'feature')
  const workspace = join(root, 'feature')
  mkdirSync(join(common, 'hooks'), { recursive: true })
  mkdirSync(gitDir, { recursive: true })
  mkdirSync(workspace)
  writeFileSync(join(workspace, '.git'), `gitdir: ${gitDir}\n`)
  writeFileSync(join(gitDir, 'commondir'), '../..\n')
  writeFileSync(join(gitDir, 'gitdir'), `${join(workspace, '.git')}\n`)
  return { root, common, gitDir, workspace }
}

describe('workspaceGitLayout', () => {
  it('resolves a main checkout: the .git directory is both git dir and common dir', () => {
    const root = tempHome()
    mkdirSync(join(root, '.git'))
    expect(workspaceGitLayout(root)).toEqual({ dotGit: join(root, '.git'), dotGitIsFile: false, gitDir: join(root, '.git'), commonDir: join(root, '.git') })
  })

  it('resolves a linked worktree through its gitfile and the relative commondir, without spawning git', () => {
    const { common, gitDir, workspace } = linkedWorktree()
    expect(workspaceGitLayout(workspace)).toEqual({ dotGit: join(workspace, '.git'), dotGitIsFile: true, gitDir, commonDir: common })
    expect(protectedGitDirs(workspaceGitLayout(workspace))).toEqual([common, gitDir])
  })

  it('resolves a relative gitdir: line against the gitfile directory', () => {
    const { root, gitDir } = linkedWorktree()
    const workspace = join(root, 'relative')
    mkdirSync(workspace)
    writeFileSync(join(workspace, '.git'), 'gitdir: ../main/.git/worktrees/feature\n')
    expect(workspaceGitLayout(workspace)?.gitDir).toBe(gitDir)
  })

  it('follows a planted commondir in a main checkout (W2) so its target is protected too', () => {
    const root = tempHome()
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'fake'))
    writeFileSync(join(root, '.git', 'commondir'), '../fake\n')
    expect(workspaceGitLayout(root)?.commonDir).toBe(join(root, 'fake'))
  })

  it('finds the repository from a workspace that is a subdirectory of it', () => {
    const root = tempHome()
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'pkg', 'sub'), { recursive: true })
    expect(workspaceGitLayout(join(root, 'pkg', 'sub'))?.gitDir).toBe(join(root, '.git'))
  })

  it('keeps the .git node but no git dir for a malformed gitfile, and is undefined without a repository', () => {
    const root = tempHome()
    writeFileSync(join(root, '.git'), 'not a pointer\n')
    expect(workspaceGitLayout(root)).toEqual({ dotGit: join(root, '.git'), dotGitIsFile: true })
    expect(protectedGitDirs(workspaceGitLayout(root))).toEqual([])
    const bare = tempHome()
    expect(workspaceGitLayout(bare)).toBeUndefined()
    expect(protectedGitDirs(undefined)).toEqual([])
  })

  it('keeps a dangling .git symlink as a gitfile-shaped node with no git dir (nothing to read, nothing resolved)', () => {
    const root = tempHome()
    symlinkSync(join(root, 'gone'), join(root, '.git'))
    expect(workspaceGitLayout(root)).toEqual({ dotGit: join(root, '.git'), dotGitIsFile: true })
  })
})

describe('isGitMetadataWriteDenied', () => {
  it('lets ordinary git writes through and refuses configuration in a main checkout', () => {
    const root = tempHome()
    mkdirSync(join(root, '.git'))
    const layout = workspaceGitLayout(root)
    const git = join(root, '.git')
    for (const allowed of [
      'index', 'index.lock', 'HEAD', 'HEAD.lock', 'ORIG_HEAD', 'COMMIT_EDITMSG', 'packed-refs.lock',
      'objects/ab/cdef', 'refs/heads/main', 'logs/HEAD', 'info/exclude', 'index.stash.123', 'next-index-9.lock',
      'modules/sub/objects/x', 'modules/sub/HEAD',
    ]) {
      expect([allowed, isGitMetadataWriteDenied(join(git, allowed), layout, 'linux')]).toEqual([allowed, false])
    }
    for (const denied of [
      '', 'config', 'config.lock', 'config.worktree', 'commondir', 'gitdir', 'hooks', 'hooks/pre-commit',
      'abh-hooks/pre-commit', 'description', 'worktrees/other/commondir', 'objects-not-really',
      'modules/sub/config', 'modules/sub/hooks/post-checkout', 'modules/a/b/commondir', 'modules/sub/worktrees/x/gitdir',
    ]) {
      expect([denied, isGitMetadataWriteDenied(denied === '' ? git : join(git, denied), layout, 'linux')]).toEqual([denied, true])
    }
    expect(isGitMetadataWriteDenied(join(root, 'src', 'x.ts'), layout, 'linux')).toBe(false)
    expect(isGitMetadataWriteDenied(join(root, 'src', 'x.ts'), undefined, 'linux')).toBe(false)
  })

  it('lets git stage packed-refs.new (pack-refs, gc, deleting a packed ref)', () => {
    const root = tempHome()
    mkdirSync(join(root, '.git'))
    const layout = workspaceGitLayout(root)
    expect(isGitMetadataWriteDenied(join(root, '.git', 'packed-refs.new'), layout, 'linux')).toBe(false)
    expect(isGitMetadataWriteDenied(join(root, '.git', 'packed-refs.new.lock'), layout, 'linux')).toBe(false)
  })

  it('folds case on darwin and win32, where CONFIG is config', () => {
    const root = tempHome()
    mkdirSync(join(root, '.git'))
    const layout = workspaceGitLayout(root)
    expect(isGitMetadataWriteDenied(join(root, '.git', 'CONFIG'), layout, 'darwin')).toBe(true)
    expect(isGitMetadataWriteDenied(join(root, '.GIT', 'Hooks', 'pre-commit'), layout, 'darwin')).toBe(true)
    expect(isGitMetadataWriteDenied(join(root, '.git', 'Objects', 'x'), layout, 'darwin')).toBe(false)
  })

  it('in a linked worktree refuses the gitfile and other checkouts, and allows the own worktree state (W4)', () => {
    const { common, gitDir, workspace } = linkedWorktree()
    const layout = workspaceGitLayout(workspace)
    expect(isGitMetadataWriteDenied(join(workspace, '.git'), layout, 'linux')).toBe(true)
    expect(isGitMetadataWriteDenied(join(gitDir, 'HEAD'), layout, 'linux')).toBe(false)
    expect(isGitMetadataWriteDenied(join(gitDir, 'index.lock'), layout, 'linux')).toBe(false)
    expect(isGitMetadataWriteDenied(join(gitDir, 'commondir'), layout, 'linux')).toBe(true)
    expect(isGitMetadataWriteDenied(join(gitDir, 'gitdir'), layout, 'linux')).toBe(true)
    expect(isGitMetadataWriteDenied(join(gitDir, 'config.worktree'), layout, 'linux')).toBe(true)
    expect(isGitMetadataWriteDenied(join(common, 'worktrees', 'other', 'HEAD'), layout, 'linux')).toBe(true)
    expect(isGitMetadataWriteDenied(join(common, 'objects', 'ab'), layout, 'linux')).toBe(false)
    expect(isGitMetadataWriteDenied(join(common, 'hooks'), layout, 'linux')).toBe(true)
  })

  it('guards per-worktree submodules under <common>/worktrees/<wt>/modules too (W7)', () => {
    const { gitDir, workspace } = linkedWorktree()
    const layout = workspaceGitLayout(workspace)
    for (const denied of ['modules/lib/config', 'modules/lib/hooks', 'modules/lib/hooks/post-checkout', 'modules/a/b/commondir']) {
      expect([denied, isGitMetadataWriteDenied(join(gitDir, denied), layout, 'linux')]).toEqual([denied, true])
    }
    expect(isGitMetadataWriteDenied(join(gitDir, 'modules', 'lib', 'objects', 'x'), layout, 'linux')).toBe(false)
  })

  it('refuses a write to a protected git dir itself (replacing or removing it), not only to its entries', () => {
    const { common, gitDir, workspace } = linkedWorktree()
    const layout = workspaceGitLayout(workspace)
    expect(isGitMetadataWriteDenied(gitDir, layout, 'linux')).toBe(true)
    expect(isGitMetadataWriteDenied(common, layout, 'linux')).toBe(true)
    // A separate git dir named by a gitfile in a main checkout: the dir itself is refused too.
    const root = tempHome()
    mkdirSync(join(root, '.repo'))
    writeFileSync(join(root, '.git'), 'gitdir: ./.repo\n')
    const separate = workspaceGitLayout(root)
    expect(isGitMetadataWriteDenied(join(root, '.repo'), separate, 'linux')).toBe(true)
    expect(isGitMetadataWriteDenied(join(root, '.repo', 'HEAD'), separate, 'linux')).toBe(false)
  })

  it('ignores a second line after the gitdir: pointer only when it is the pointer itself', () => {
    const root = tempHome()
    writeFileSync(join(root, '.git'), 'junk\ngitdir: /elsewhere\n')
    // Git reads the first line only; a pointer on a later line is not a pointer.
    expect(workspaceGitLayout(root)?.gitDir).toBeUndefined()
  })
})

describe('secretReadDenyPrefixes', () => {
  it('covers every .credentials.yaml sibling (the atomic writer temp copy, R12)', () => {
    const home = tempHome()
    const [prefix] = secretReadDenyPrefixes({ home, env: { ABH_HOME: join(home, 'h') } })
    expect(prefix).toBe(join(home, 'h', '.credentials.yaml'))
    expect(join(home, 'h', '.credentials.yaml.0a1b2c.tmp').startsWith(prefix as string)).toBe(true)
  })
})

describe('localDaemonSocketDirs', () => {
  it('on darwin: the home and every temp area, canonical', () => {
    const home = tempHome()
    const dirs = localDaemonSocketDirs({ home, env: {}, platform: 'darwin' })
    expect(dirs).toContain(home)
    expect(dirs).toContain(realpathSync('/tmp'))
    expect(dirs).toContain(realpathSync(tmpdir()))
  })

  it('on linux: $XDG_RUNTIME_DIR and /run/user/<uid>; nothing elsewhere', () => {
    const runtime = tempHome()
    expect(localDaemonSocketDirs({ env: { XDG_RUNTIME_DIR: runtime }, platform: 'linux', uid: 4242 })).toEqual([runtime, '/run/user/4242'])
    expect(localDaemonSocketDirs({ env: { XDG_RUNTIME_DIR: 'relative' }, platform: 'linux', uid: 4242 })).toEqual(['/run/user/4242'])
    expect(localDaemonSocketDirs({ env: {}, platform: 'win32' })).toEqual([])
  })

  it('defaults to the host platform when none is given', () => {
    const home = tempHome()
    const options = { home, env: {}, uid: 4242 }
    expect(localDaemonSocketDirs(options)).toEqual(localDaemonSocketDirs({ ...options, platform: process.platform }))
    expect(localDaemonSocketDirs(options).length).toBeGreaterThan(0)
  })

  it('on linux without a uid (no process.getuid) lists only $XDG_RUNTIME_DIR, never a guessed /run/user dir', () => {
    const runtime = tempHome()
    const original = process.getuid
    try {
      Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true })
      expect(localDaemonSocketDirs({ env: { XDG_RUNTIME_DIR: runtime }, platform: 'linux' })).toEqual([runtime])
      expect(localDaemonSocketDirs({ env: {}, platform: 'linux' })).toEqual([])
    } finally {
      Object.defineProperty(process, 'getuid', { value: original, configurable: true, writable: true })
    }
  })
})

describe('lexicallyUnder', () => {
  it('treats every absolute path as under the filesystem root, whose spelling already ends in a separator', () => {
    expect(lexicallyUnder('/', '/', false)).toBe(true)
    expect(lexicallyUnder('/etc/passwd', '/', false)).toBe(true)
    expect(lexicallyUnder('/ws-other', '/ws', false)).toBe(false)
    expect(lexicallyUnder('/WS/a', '/ws', true)).toBe(true)
  })
})

describe('GIT_MODULES_GUARD', () => {
  it('is built from the configuration names: dirs with their subtree, files exactly', () => {
    expect(gitModulesGuardSource()).toBe(String.raw`(.+/)?(config|config\.worktree|commondir|gitdir|hooks(/.*)?)$`)
    for (const hit of ['modules/a/config', 'modules/a/b/hooks/x', 'modules/info/config', 'modules/refs/hooks']) expect([hit, GIT_MODULES_GUARD.test(hit)]).toEqual([hit, true])
    for (const miss of ['modules/a/objects/x', 'modules/a/configx', 'modules/a/HEAD']) expect([miss, GIT_MODULES_GUARD.test(miss)]).toEqual([miss, false])
  })
})
