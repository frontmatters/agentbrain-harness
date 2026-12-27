/**
 * Generate `CHANGELOG.md` and the CLI's update-notice table from the What's
 * new release list in `packages/client/ui-whats-new/src/releases/` and its
 * English dictionary, the same source the web dialog reads. `--check` fails
 * when a committed file differs from what the entries produce.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
// Source imports, not the package entry: the generator runs on a clean tree
// before any build, and these modules are dependency-free data and text.
import {
  CHANGELOG_PATH, renderChangelog, renderUpdateNotices, UPDATE_NOTICES_PATH,
} from '../packages/client/ui-whats-new/src/changelog.ts'
import { RELEASES } from '../packages/client/ui-whats-new/src/releases/index.ts'

const root = resolve(import.meta.dirname, '..')

/** One generated file: its repository-relative path and exact bytes. */
export interface GeneratedFile {
  readonly path: string
  readonly content: string
}

/**
 * Render every file the committed entries produce.
 * @returns the changelog and the CLI notice table.
 */
export function render(): readonly GeneratedFile[] {
  return [
    { path: CHANGELOG_PATH, content: renderChangelog(RELEASES) },
    { path: UPDATE_NOTICES_PATH, content: renderUpdateNotices(RELEASES) },
  ]
}

function readOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    // A missing file is drift like any other; the caller names the fix.
    return undefined
  }
}

/**
 * Compare or rewrite the generated files.
 * @param argv - command-line arguments; `--check` compares instead of writing.
 * @param base - directory the repository-relative paths resolve against.
 * @returns the process exit code: 1 when `--check` finds drift.
 */
export function main(argv: readonly string[], base = root): number {
  const files = render()
  if (!argv.includes('--check')) {
    for (const file of files) writeFileSync(resolve(base, file.path), file.content)
    return 0
  }
  const stale = files.filter(file => readOrUndefined(resolve(base, file.path)) !== file.content)
  for (const file of stale) console.error(`${file.path} is stale: run \`pnpm run gen-changelog\`.`)
  return stale.length === 0 ? 0 : 1
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2))
}
