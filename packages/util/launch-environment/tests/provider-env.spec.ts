import { describe, expect, it, vi } from 'vitest'
import { isProviderEnvName, isScrubbedChildEnvEntry, scrubbedParentEnv } from '../src/index.ts'

describe('isProviderEnvName', () => {
  it.each([
    // Declared credential references.
    'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN',
    'COPILOT_GITHUB_TOKEN', 'HF_TOKEN',
    // Endpoints, OAuth hosts and callback hosts pi-ai and the DeepSeek adapters read.
    'DEEPSEEK_BASE_URL', 'DEEPSEEK_SEARCH_BASE_URL', 'AZURE_OPENAI_BASE_URL', 'AZURE_OPENAI_RESOURCE_NAME',
    'KIMI_OAUTH_HOST', 'KIMI_CODE_OAUTH_HOST', 'PI_OAUTH_CALLBACK_HOST', 'AWS_CONTAINER_CREDENTIALS_FULL_URI',
    // AWS SDK endpoint overrides and config files.
    'AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_BEDROCK_RUNTIME', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE',
    // Anthropic SDK headers and profile config.
    'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_PROFILE',
    // The Vertex location becomes part of the request host (`https://<location>-aiplatform...`).
    'GOOGLE_CLOUD_LOCATION',
    // Suffix rules for providers added later.
    'FOO_API_KEY', 'FOO_BASE_URL', 'FOO_ENDPOINT', 'FOO_OAUTH_HOST', 'FOO_CALLBACK_HOST', 'FOO_CUSTOM_HEADERS',
    // Case-insensitive, because Windows environment names are.
    'foo_base_url', 'Kimi_OAuth_Host',
  ])('treats %s as provider configuration', (name) => {
    expect(isProviderEnvName(name)).toBe(true)
  })

  it.each([
    'PATH', 'HOME', 'NODE_ENV', 'DATABASE_URL', 'AWS_REGION', 'GOOGLE_CLOUD_PROJECT', 'API_KEY_ROTATION_DAYS',
    'BASE_URL', 'ENDPOINT', '', 'FOO_BASE_URLS', 'AWS_PROFILE', 'OPENAI_ORG_ID',
  ])('leaves %j alone', (name) => {
    expect(isProviderEnvName(name)).toBe(false)
  })
})

describe('isScrubbedChildEnvEntry', () => {
  it.each([
    ['OPENAI_API_KEY', 'sk-x'],
    ['ABH_LLM_API_KEY', 'sk-x'],
    ['ABH_LLM_MODEL', 'chat'],
    ['abh_lower', 'x'],
    ['ANTHROPIC_CUSTOM_HEADERS', 'Authorization: Bearer x'],
    ['FOO_CUSTOM_HEADERS', 'X-Token: x'],
    ['HF_TOKEN', 'hf_x'],
    ['GH_TOKEN', 'x'],
    ['GOOGLE_APPLICATION_CREDENTIALS', '/keys/sa.json'],
    ['AWS_SECRET_ACCESS_KEY', 'x'],
    ['AWS_ACCESS_KEY_ID', 'x'],
    ['AWS_SESSION_TOKEN', 'x'],
    ['API_KEY', 'x'],
    // Concatenations that are words of their own.
    ['APIKEY', 'x'],
    ['STRIPE_APIKEY', 'x'],
    ['MY_SECRETKEY', 'x'],
    ['SLACK_ACCESSTOKEN', 'x'],
    ['npm_config__authToken', 'x'],
    ['GPG_PASSPHRASE', 'x'],
    // A secret word at the end of a concatenation, with a trailing digit, or
    // behind a non-underscore separator.
    ['GITHUBTOKEN', 'x'],
    ['SLACKTOKEN', 'x'],
    ['DBPASSWORD', 'x'],
    ['MYAPIKEY', 'x'],
    ['STRIPESECRET', 'x'],
    ['TOKEN2', 'x'],
    ['SECRET1', 'x'],
    ['KEY1', 'x'],
    ['PASSWORD2', 'x'],
    ['FOO-TOKEN', 'x'],
    ['SPRING.DATASOURCE.PASSWORD', 'x'],
    ['GH_PAT', 'ghp_x'],
    ['DB_PASSWD', 'x'],
    ['DB_PASSWORD', 'x'],
    ['ADMIN_PWD', 'x'],
    ['MY_SECRET', 'x'],
    ['NPM_TOKEN', 'x'],
    ['BASIC_AUTH', 'x'],
    ['AWS_CREDENTIALS_FILE', 'x'],
    ['SESSION_COOKIE', 'x'],
    ['DATABASE_URL', 'postgres://u:p@h/db'],
    ['HTTPS_PROXY', 'http://user:pass@proxy.example:3128'],
    ['REDIS_URL', 'redis://:only-pass@cache:6379'],
    ['JDBC', 'jdbc:mysql://root:hunter2@db/app'],
  ])('drops %s', (name, value) => {
    expect(isScrubbedChildEnvEntry(name, value)).toBe(true)
  })

  it.each([
    ['PATH', '/usr/bin'],
    ['HOME', '/home/me'],
    ['LANG', 'en_US.UTF-8'],
    ['LC_ALL', 'C'],
    ['TERM', 'xterm-256color'],
    ['TMPDIR', '/tmp'],
    ['USER', 'me'],
    ['SHELL', '/bin/zsh'],
    // The shell's working directories, not passwords: only `_PWD` names are.
    ['PWD', '/work'],
    ['OLDPWD', '/work/prev'],
    // Socket and file pointers child tools need; they carry no secret themselves.
    ['SSH_AUTH_SOCK', '/tmp/ssh-agent.sock'],
    ['XAUTHORITY', '/run/user/1000/Xauthority'],
    // Words that merely contain a credential word.
    ['GIT_AUTHOR_NAME', 'Me'],
    ['GIT_AUTHOR_EMAIL', 'me@example.test'],
    ['GIT_AUTHOR_DATE', '2026-12-05T12:00:00'],
    ['AUTHOR', 'Me'],
    ['KEYBOARD', 'us'],
    ['KEYCHAIN', 'login'],
    ['MONKEY', 'patch'],
    ['TOKENIZERS_PARALLELISM', 'false'],
    ['BYPASS_CACHE', '1'],
    ['BYPASS', '1'],
    // git's askpass helper: `PASS` ends a word here but is not a whole word.
    ['GIT_ASKPASS', '/usr/libexec/git-core/git-gui--askpass'],
    ['LESSKEY', '/home/me/.less'],
    // Plain destinations: refused in a project .env, but harmless in a child.
    ['OTEL_EXPORTER_OTLP_ENDPOINT', 'http://localhost:4318'],
    ['AWS_ENDPOINT_URL', 'http://localhost:4566'],
    ['VITE_API_BASE_URL', 'http://localhost:3000'],
    ['AZURE_OPENAI_BASE_URL', 'https://example.test'],
    ['AWS_CONFIG_FILE', '/home/me/.aws/config'],
    ['HTTPS_PROXY', 'http://proxy.example:3128'],
    ['DATABASE_URL', 'postgres://h/db'],
    ['DOCS_URL', 'https://user@example.test/docs'],
    ['PORT_URL', 'http://localhost:8080/path@v2'],
    ['PATHS_NOTE', 'compare'],
  ])('keeps %s', (name, value) => {
    expect(isScrubbedChildEnvEntry(name, value)).toBe(false)
  })
})

describe('scrubbedParentEnv', () => {
  it('copies the parent environment minus scrubbed entries', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-parent')
    vi.stubEnv('ABH_LLM_API_KEY', 'sk-harness')
    vi.stubEnv('DATABASE_URL', 'postgres://u:p@h/db')
    vi.stubEnv('GH_PAT', 'ghp_x')
    vi.stubEnv('DB_PASSWD', 'x')
    vi.stubEnv('LANG', 'en_US.UTF-8')
    vi.stubEnv('TERM', 'xterm')
    vi.stubEnv('PWD', '/work')
    vi.stubEnv('SCRUB_PROBE_PLAIN', 'visible')
    try {
      const env = scrubbedParentEnv()
      for (const name of ['OPENAI_API_KEY', 'ABH_LLM_API_KEY', 'DATABASE_URL', 'GH_PAT', 'DB_PASSWD']) {
        expect(env[name], name).toBeUndefined()
      }
      expect(env.LANG).toBe('en_US.UTF-8')
      expect(env.TERM).toBe('xterm')
      expect(env.PWD).toBe('/work')
      expect(env.SCRUB_PROBE_PLAIN).toBe('visible')
      expect(env.PATH).toBe(process.env.PATH)
      // A fresh object: mutating it never reaches the parent.
      env.SCRUB_PROBE_PLAIN = 'changed'
      expect(process.env.SCRUB_PROBE_PLAIN).toBe('visible')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
