/**
 * The one line `abh` prints after an update, such as
 * `abh 0.1.1: 13 security fixes, 3 changes, 6 bug fixes, see What's new in abh web`. The lines
 * come from `config/update-notices.json`, which `scripts/gen-changelog.ts`
 * renders from the same What's new entries as the web dialog and
 * `CHANGELOG.md`. The last version that ran is a one-line file under the
 * Harness home. Like the web lock, this runs before the profile boots and
 * loads nothing beyond `home-paths`.
 *
 * Only an interactive launch prints and records: both stdout and stderr must
 * be terminals, the profile must not be `headless` or `acp` (their output is
 * a protocol or a result someone parses), and `-h`/`--help` stays clean. A
 * skipped run neither shows the line nor consumes it, so the operator still
 * sees it on the next terminal launch. Only an upgrade prints: a first run,
 * an unparsable record and a downgrade record the running version silently.
 * @module @agentbrain-harness/abh/update-notice
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveAbhHome } from '@agentbrain-harness/home-paths'

/** The record of the last version that ran, under the Harness home. */
export const LAST_RUN_VERSION_FILENAME = 'last-run-version'

/** Profiles whose terminal output is machine-read; they never print or record. */
const QUIET_PROFILES: ReadonlySet<string> = new Set(['headless', 'acp'])

/** Arguments that ask the booted app for its help text. */
const HELP_ARGS: ReadonlySet<string> = new Set(['-h', '--help'])

/** Dotted numeric version with an optional dot-separated prerelease. */
const VERSION_PATTERN = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/

/**
 * Compare two dotted numeric versions, semver style: missing core parts
 * count as 0, a prerelease sorts below its release, and prerelease
 * identifiers compare numerically when both are numbers, otherwise as text.
 * @param a - left version.
 * @param b - right version.
 * @returns -1, 0 or 1; undefined when either side is not such a version.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | undefined {
  const left = VERSION_PATTERN.exec(a)
  const right = VERSION_PATTERN.exec(b)
  if (left === null || right === null) return undefined
  const sign = (n: number): -1 | 0 | 1 => (n < 0 ? -1 : n > 0 ? 1 : 0)
  const [, leftCoreText = '', leftPre] = left
  const [, rightCoreText = '', rightPre] = right
  const leftCore = leftCoreText.split('.').map(Number)
  const rightCore = rightCoreText.split('.').map(Number)
  for (let i = 0; i < Math.max(leftCore.length, rightCore.length); i++) {
    const diff = (leftCore[i] ?? 0) - (rightCore[i] ?? 0)
    if (diff !== 0) return sign(diff)
  }
  if (leftPre === undefined || rightPre === undefined) {
    return leftPre === rightPre ? 0 : leftPre === undefined ? 1 : -1
  }
  const leftIds = leftPre.split('.')
  const rightIds = rightPre.split('.')
  for (let i = 0; i < Math.max(leftIds.length, rightIds.length); i++) {
    const l = leftIds[i]
    const r = rightIds[i]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    const numeric = /^\d+$/.test(l) && /^\d+$/.test(r)
    return numeric ? sign(Number(l) - Number(r)) : (l < r ? -1 : 1)
  }
  return 0
}

/** Injected side effects, so every branch is testable without a real home or terminal. */
export interface UpdateNoticeDeps {
  /** Resolved Harness home. */
  home: string
  /** Version now running. */
  version: string
  /** Profile being booted. */
  profile: string
  /** Arguments handed to the profile's app. */
  args: readonly string[]
  /** Text of the shipped notice table, or undefined when it is missing. */
  notices: () => string | undefined
  /** Read a file, or undefined when it does not exist. */
  readFile: (path: string) => string | undefined
  /** Write a file, creating its directory. */
  writeFile: (path: string, content: string) => void
  /** Whether an operator is watching the terminal: stdout and stderr are both TTYs. */
  isTTY: boolean
  /** Emit the notice line. */
  log: (line: string) => void
}

/**
 * Parse the notice table, treating anything but a string-to-string object as empty.
 * @param text - raw table text.
 * @returns version to line.
 */
function parseNotices(text: string | undefined): Readonly<Record<string, string>> {
  if (text === undefined) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // A corrupt table must not block the launch; it only loses the notice.
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  const notices: Record<string, string> = {}
  for (const [version, line] of Object.entries(parsed)) {
    if (typeof line === 'string') notices[version] = line
  }
  return notices
}

/**
 * Print the update line when the running version is newer than the recorded
 * one, then record the running version. Never throws: a notice is not worth
 * failing a launch over.
 * @param deps - side effects.
 */
export function printUpdateNotice(deps: UpdateNoticeDeps): void {
  if (!deps.isTTY || QUIET_PROFILES.has(deps.profile) || deps.args.some(arg => HELP_ARGS.has(arg))) return
  const record = join(deps.home, LAST_RUN_VERSION_FILENAME)
  const previous = deps.readFile(record)?.trim()
  if (previous === deps.version) return
  if (previous !== undefined && compareVersions(deps.version, previous) === 1) {
    const line = parseNotices(deps.notices())[deps.version]
    if (line !== undefined) deps.log(line)
  }
  try {
    deps.writeFile(record, `${deps.version}\n`)
  } catch {
    // An unwritable home only means the line shows again next launch.
  }
}

/**
 * Real side effects over the filesystem and the process's stdio.
 * @param launch - the running version and the invocation being booted.
 * @param env - environment the Harness home resolves from.
 * @returns production dependencies.
 */
export function realUpdateNoticeDeps(
  launch: Pick<UpdateNoticeDeps, 'version' | 'profile' | 'args'>,
  env: Record<string, string | undefined> = process.env,
): UpdateNoticeDeps {
  const readFile = (path: string): string | undefined => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      // Absent is the normal first-run state; any other read failure reads the same.
      return undefined
    }
  }
  // Source (apps/cli/src) and the bundled bin (apps/cli/lib) both sit one
  // directory under apps/cli, as for the version read in bin.ts.
  const table = fileURLToPath(new URL('../config/update-notices.json', import.meta.url))
  return {
    home: resolveAbhHome(undefined, env),
    ...launch,
    notices: () => readFile(table),
    readFile,
    writeFile: (path, content) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    },
    isTTY: process.stdout.isTTY && process.stderr.isTTY,
    log: (line) => { process.stderr.write(`${line}\n`) },
  }
}
