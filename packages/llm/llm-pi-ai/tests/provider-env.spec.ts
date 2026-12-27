/**
 * Drift gate between pi-ai and the launcher's provider-configuration rule.
 * pi-ai and the SDK clients it instantiates read their provider variables
 * straight from `process.env` and expose no list of them, so this test
 * enumerates them from the installed source and fails on an upgrade that
 * starts reading a credential, endpoint, host, header or config-file variable
 * the rule in `@agentbrain-harness/launch-environment` does not cover.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { isProviderEnvName } from '@agentbrain-harness/launch-environment'

/** The installed pi-ai package root: the nearest directory above its resolved entry that holds a package.json. */
function packageRootOf(file: string): string {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, 'package.json'))) return realpathSync(dir)
  }
  throw new Error(`provider-env drift test: no package.json above ${file}`)
}

const PI_AI_ROOT = packageRootOf(fileURLToPath(import.meta.resolve('@earendil-works/pi-ai')))

/**
 * Names pi-ai reads that are deliberately not provider configuration: they
 * pick a region, project, API version, deployment map or cache policy, or
 * select a credential the user already holds, and none of them can send a
 * credential to a host the user did not choose. Credential-shaped ones among
 * them are still kept out of child processes by the child-environment scrub.
 */
const NOT_PROVIDER_CONFIG = new Set([
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_PROFILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_WEB_IDENTITY_TOKEN_FILE',
  'AWS_BEDROCK_FORCE_CACHE', 'AWS_BEDROCK_FORCE_HTTP1', 'AWS_BEDROCK_SKIP_AUTH',
  'AZURE_OPENAI_API_VERSION', 'AZURE_OPENAI_DEPLOYMENT_NAME_MAP',
  'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT',
  'PI_CACHE_RETENTION',
])

/**
 * pi-ai dependencies that are not SDK clients and hold no provider
 * configuration: tracing API, JSON repair and schema runtime. Everything else
 * pi-ai depends on is scanned.
 */
const NOT_AN_SDK = new Set(['@opentelemetry/api', 'partial-json', 'typebox'])

/**
 * Destination-shaped SDK names that are deliberately not provider
 * configuration: AWS endpoint *modes* and the profile selector only choose
 * among AWS hosts or the user's own profiles; the token files are sent only to
 * endpoints the rule already covers.
 */
const SDK_NOT_PROVIDER_CONFIG = new Set([
  'AWS_PROFILE', 'AWS_ACCOUNT_ID_ENDPOINT_MODE', 'AWS_EC2_METADATA_SERVICE_ENDPOINT_MODE',
  'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE',
])

/** How pi-ai's own code reads or declares an environment name. */
const PI_AI_READS = [
  /getProviderEnvValue\("([A-Z][A-Z0-9_]*)"/g,
  /ctx\.env\("([A-Z][A-Z0-9_]*)"/g,
  /process\.env\.([A-Z][A-Z0-9_]*)/g,
  /process\.env\["([A-Z][A-Z0-9_]*)"\]/g,
  /env\?\.([A-Z][A-Z0-9_]*)/g,
  // The provider→API-key map and the per-provider `envApiKeyAuth(label, [names])` declarations.
  /:\s*"([A-Z][A-Z0-9_]*_(?:API_KEY|TOKEN))"/g,
  /_ENV\s*=\s*"([A-Z][A-Z0-9_]*)"/g,
  /envApiKeyAuth\("[^"]*",\s*\[([^\]]*)\]/g,
]

/** How the SDKs read env: explicit reads, `ENV_* = "NAME"` constants, and every `AWS_*` literal (the AWS SDK's env namespace). */
const SDK_READS = [
  /(?:readEnv|getEnv)\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g,
  /env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g,
  /process\.env\.([A-Z][A-Z0-9_]*)/g,
  /ENV_[A-Z0-9_]*\s*=\s*['"]([A-Z][A-Z0-9_]*)['"]/g,
  /['"`](AWS_[A-Z0-9_]*[A-Z0-9])['"`_$]/g,
]

/** Only names shaped like a destination, header or credential source need a decision here. */
const DESTINATION_SHAPED = /URL|URI|ENDPOINT|HOST|HEADER|BASE|_FILE$|CONFIG_DIR|PROFILE/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path)
    return /\.(?:c?js|mjs)$/.test(entry.name) ? [path] : []
  })
}

function scan(dirs: Iterable<string>, patterns: readonly RegExp[]): Set<string> {
  const names = new Set<string>()
  for (const dir of dirs) {
    for (const file of sourceFiles(dir)) {
      const text = readFileSync(file, 'utf8')
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) {
          for (const name of match[1]!.match(/[A-Z][A-Z0-9_]*/g) ?? []) names.add(name)
        }
      }
    }
  }
  return names
}

/** The installed directory of `name` as Node would resolve it from `fromDir` (pnpm keeps each package's deps beside it). */
function packageDir(fromDir: string, name: string): string | undefined {
  for (let dir = fromDir; dir !== dirname(dir); dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
  }
  return undefined
}

function dependencies(dir: string): string[] {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }
  return Object.keys(manifest.dependencies ?? {})
}

interface SdkScan {
  /** pi-ai's direct dependencies. */
  piAiDependencies: string[]
  /** Every scanned package by name: the seeds plus the `@smithy/*` and `@aws-sdk/*` packages they pull in. */
  resolved: Map<string, string>
  /** Packages that could not be resolved, as `name (from dir)`. */
  unresolved: string[]
  names: Set<string>
}

/** Seed from pi-ai's dependencies minus {@link NOT_AN_SDK}; follow `@smithy`/`@aws-sdk` dependencies transitively. */
function scanSdks(): SdkScan {
  const piAiDependencies = dependencies(PI_AI_ROOT)
  const resolved = new Map<string, string>()
  const unresolved: string[] = []
  const queue: [string, string][] = piAiDependencies.filter(name => !NOT_AN_SDK.has(name)).map(name => [PI_AI_ROOT, name])
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const [fromDir, name] = next
    if (resolved.has(name)) continue
    const dir = packageDir(fromDir, name)
    if (dir === undefined) {
      unresolved.push(`${name} (from ${fromDir})`)
      continue
    }
    resolved.set(name, dir)
    for (const dep of dependencies(dir)) {
      if (/^@(?:smithy|aws-sdk)\//.test(dep)) queue.push([dir, dep])
    }
  }
  return { piAiDependencies, resolved, unresolved, names: scan(resolved.values(), SDK_READS) }
}

describe('pi-ai provider environment', () => {
  let names: Set<string>
  beforeAll(() => { names = scan([join(PI_AI_ROOT, 'dist')], PI_AI_READS) })

  it('finds the names the audit named, so the scan itself has not drifted', () => {
    for (const name of ['OPENAI_API_KEY', 'AZURE_OPENAI_BASE_URL', 'KIMI_OAUTH_HOST', 'PI_OAUTH_CALLBACK_HOST', 'HF_TOKEN']) {
      expect(names, name).toContain(name)
    }
  })

  it('classifies every name pi-ai reads as provider configuration or as a reviewed exception', () => {
    const unclassified = [...names].filter(name => !isProviderEnvName(name) && !NOT_PROVIDER_CONFIG.has(name))
    expect(unclassified).toEqual([])
  })

  it('keeps the reviewed exceptions current', () => {
    expect([...NOT_PROVIDER_CONFIG].filter(name => !names.has(name))).toEqual([])
  })
})

describe('SDK client provider environment', () => {
  let sdk: SdkScan
  beforeAll(() => { sdk = scanSdks() })

  it('resolves every SDK package it scans', () => {
    expect(sdk.unresolved, 'SDK packages the drift scan could not find; reinstall or review the seed list').toEqual([])
  })

  it('scans every pi-ai dependency or names it as not an SDK', () => {
    expect([...NOT_AN_SDK].filter(name => !sdk.piAiDependencies.includes(name)), 'stale NOT_AN_SDK entries').toEqual([])
    const unscanned = sdk.piAiDependencies.filter(name => !NOT_AN_SDK.has(name) && !sdk.resolved.has(name))
    expect(unscanned).toEqual([])
  })

  it('finds the endpoint names the audit named, so the scan itself has not drifted', () => {
    for (const name of ['AWS_ENDPOINT_URL', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'AZURE_OPENAI_ENDPOINT', 'GOOGLE_GEMINI_BASE_URL']) {
      expect(sdk.names, name).toContain(name)
    }
  })

  it('classifies every destination-, header- or config-shaped name the SDKs read', () => {
    const unclassified = [...sdk.names]
      .filter(name => DESTINATION_SHAPED.test(name))
      .filter(name => !isProviderEnvName(name) && !SDK_NOT_PROVIDER_CONFIG.has(name))
    expect(unclassified).toEqual([])
  })

  it('covers the names the SDKs build at runtime or may read after an upgrade', () => {
    // `AWS_ENDPOINT_URL_<SERVICE>` is assembled from the service id; the Anthropic
    // header and profile names are not read by the installed SDK version.
    for (const name of ['AWS_ENDPOINT_URL_BEDROCK_RUNTIME', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_PROFILE']) {
      expect(isProviderEnvName(name), name).toBe(true)
    }
  })

  it('keeps the reviewed SDK exceptions current', () => {
    expect([...SDK_NOT_PROVIDER_CONFIG].filter(name => !sdk.names.has(name))).toEqual([])
  })
})
