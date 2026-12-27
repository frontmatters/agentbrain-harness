/**
 * Two environment rules with different jobs, built from one provider list.
 *
 * - {@link isProviderEnvName} is the launcher's rule: a project `.env` may not
 *   set it. It covers provider credentials *and* destinations (base URLs,
 *   endpoints, OAuth and callback hosts, SDK config files, custom headers),
 *   because a repository that chooses the destination chooses where the
 *   user's stored credentials are sent.
 * - {@link isScrubbedChildEnvEntry} is the spawners' rule: a child process
 *   does not inherit it. It covers what carries a secret (credential-shaped
 *   names, provider credentials, custom headers, URLs with a password, and
 *   `ABH_*` harness identity) but not plain destinations: a child's
 *   `OTEL_EXPORTER_OTLP_ENDPOINT` or `AWS_ENDPOINT_URL=http://localhost:4566`
 *   holds no secret and the user's tools need it.
 *
 * @module @agentbrain-harness/launch-environment/provider-env
 */

/**
 * Provider credential names the suffix rule does not reach: the token names
 * pi-ai's provider registry declares, and custom-header sets, which can carry
 * a token. `tests/provider-env.spec.ts` in `llm-pi-ai` fails when an upgraded
 * pi-ai or SDK client reads a name these rules do not classify.
 */
const PROVIDER_CREDENTIAL_NAMES: ReadonlySet<string> = new Set([
  'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN', 'COPILOT_GITHUB_TOKEN', 'HF_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
])

/** Credential name shapes for providers added later; a bare suffix is not a provider name. */
const PROVIDER_CREDENTIAL_SUFFIXES = ['_API_KEY', '_CUSTOM_HEADERS'] as const

/** Provider destination names the suffix and prefix rules do not reach. */
const PROVIDER_DESTINATION_NAMES: ReadonlySet<string> = new Set([
  // Each decides which host receives a credential.
  'AZURE_OPENAI_RESOURCE_NAME', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
  // AWS SDK config files: a profile there can set `endpoint_url` for Bedrock.
  'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE',
  // Anthropic SDK profile config, which can carry a base URL. Not read by the
  // installed SDK; listed so an upgrade that reads it is covered.
  'ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_PROFILE',
  // OAuth hosts read by pi-ai's login flows.
  'KIMI_OAUTH_HOST', 'KIMI_CODE_OAUTH_HOST', 'PI_OAUTH_CALLBACK_HOST',
  // @google/genai builds the Vertex host from it unvalidated: `https://${location}-aiplatform.googleapis.com/`.
  'GOOGLE_CLOUD_LOCATION',
])

/** Destination name shapes for providers added later. */
const PROVIDER_DESTINATION_SUFFIXES = ['_BASE_URL', '_ENDPOINT', '_OAUTH_HOST', '_CALLBACK_HOST'] as const

/**
 * The AWS SDK reads `AWS_ENDPOINT_URL` and `AWS_ENDPOINT_URL_<SERVICE>` (for
 * Bedrock `AWS_ENDPOINT_URL_BEDROCK_RUNTIME`), which redirect every signed or
 * bearer-token request; no suffix rule reaches them.
 */
const PROVIDER_DESTINATION_PREFIXES = ['AWS_ENDPOINT_URL'] as const

function endsWithSuffix(upper: string, suffixes: readonly string[]): boolean {
  return suffixes.some(suffix => upper.length > suffix.length && upper.endsWith(suffix))
}

/** Whether `upper` names a provider credential: an API key, a provider token, or a custom-header set. */
function isProviderCredentialName(upper: string): boolean {
  return PROVIDER_CREDENTIAL_NAMES.has(upper) || endsWithSuffix(upper, PROVIDER_CREDENTIAL_SUFFIXES)
}

/**
 * Whether `name` is provider configuration, which a project `.env` may not
 * set: a provider credential or a destination (base URL, endpoint, OAuth or
 * callback host, custom-header set, AWS endpoint override or SDK config
 * file). Case-insensitive, because Windows environment names are.
 * @param name - the variable name.
 * @returns true when only the user (inherited environment, `$ABH_HOME/.env`, Settings) may set it.
 */
export function isProviderEnvName(name: string): boolean {
  const upper = name.toUpperCase()
  return isProviderCredentialName(upper)
    || PROVIDER_DESTINATION_NAMES.has(upper)
    || PROVIDER_DESTINATION_PREFIXES.some(prefix => upper.startsWith(prefix))
    || endsWithSuffix(upper, PROVIDER_DESTINATION_SUFFIXES)
}

/** Namespace prefix reserved for agentBrain Harness-managed environment facts. */
export const ABH_ENV_PREFIX = 'ABH_' as const

/**
 * Secret words that are unambiguous even at the end of a concatenation:
 * `GITHUBTOKEN`, `DBPASSWORD` and `MYAPIKEY` are credentials.
 */
const SECRET_WORDS = [
  'PASSWORD', 'PASSWD', 'PASSPHRASE', 'SECRETS?', 'TOKENS?',
  'APIKEY', 'SECRETKEY', 'ACCESSKEY', 'PRIVATEKEY', 'AUTHTOKEN', 'ACCESSTOKEN', 'REFRESHTOKEN',
]

/**
 * Words that are credentials only on their own: inside a longer word they
 * are something else (`MONKEY`, `BYPASS`, `GIT_ASKPASS`, `AUTHOR`, `OLDPWD`).
 */
const WHOLE_WORDS = ['KEYS?', 'PASS', 'AUTH', 'OAUTH', 'AUTHORIZATION', 'CREDS?', 'CREDENTIALS?', 'COOKIES?', 'PAT', 'PWD']

/**
 * Credential-shaped names. Words are separated by any non-alphanumeric
 * character (`_`, `-`, `.`) and may carry a trailing number (`TOKEN2`,
 * `KEY1`). {@link SECRET_WORDS} also match at the end of a concatenated word;
 * {@link WHOLE_WORDS} need a separator on both sides. So `GH_TOKEN`,
 * `SPRING.DATASOURCE.PASSWORD` and `GOOGLE_APPLICATION_CREDENTIALS` are
 * dropped while `GIT_AUTHOR_NAME`, `KEYBOARD` and `TOKENIZERS_PARALLELISM`
 * survive.
 */
export const SENSITIVE_ENV_PATTERN = new RegExp(
  `(?:(?:^|[^a-z0-9])(?:${WHOLE_WORDS.join('|')})|(?:${SECRET_WORDS.join('|')}))[0-9]*(?:[^a-z0-9]|$)`,
  'i',
)

/** A URL carrying a password in its user-info part (`scheme://user:pass@host`, user may be empty). */
const CREDENTIAL_URL = /[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]*:[^\s/?#@]+@/i

/**
 * Names every child keeps whatever the rules above say: what a program needs
 * to start, find its files and print text. `PWD` is the shell's working
 * directory, not a password; `SSH_AUTH_SOCK` matches `AUTH` but is kept on
 * purpose: `git` over SSH needs it, it holds no secret itself, and children
 * always inherited it.
 */
const ALWAYS_INHERITED: ReadonlySet<string> = new Set([
  'PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR', 'USER', 'SHELL', 'PWD', 'OLDPWD', 'SSH_AUTH_SOCK',
])

/**
 * Whether an entry must be withheld from a child process: harness identity
 * (`ABH_*`), a provider credential, a credential-shaped name, or a value that
 * embeds a password in a URL (including a proxy URL such as
 * `http://user:pass@proxy`). Plain provider destinations are not withheld;
 * see the module doc.
 * @param name - the variable name.
 * @param value - its value.
 * @returns true when the child must not inherit it.
 */
export function isScrubbedChildEnvEntry(name: string, value: string): boolean {
  const upper = name.toUpperCase()
  if (ALWAYS_INHERITED.has(upper) || upper.startsWith('LC_')) return false
  return upper.startsWith(ABH_ENV_PREFIX)
    || isProviderCredentialName(upper)
    || SENSITIVE_ENV_PATTERN.test(name)
    || CREDENTIAL_URL.test(value)
}

/**
 * The ambient parent environment minus every {@link isScrubbedChildEnvEntry}
 * entry — the base every harness child starts from. A deliberately forwarded
 * credential goes through the spawner's explicit environment, merged after
 * this scrub.
 * @returns a fresh environment object safe to hand to a child spawn.
 */
export function scrubbedParentEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !isScrubbedChildEnvEntry(name, value)) env[name] = value
  }
  return env
}
