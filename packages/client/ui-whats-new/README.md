# @agentbrain-harness/client-ui-whats-new

What's new from one source. The release list in `src/releases/` names each release (`id`, `version`, ISO `date`, optional headline and scope-note keys) and its lines as `{ kind, key }`, with `kind` one of `security`, `changed`, `feature`, or `fix`. The dialog and the changelog both list the lines under one heading per kind, in that order. The text of every key lives in the `whats-new` namespace dictionaries in `src/locales.ts`, Dutch as the key-set source and English checked complete against it. Three surfaces read that list:

- the browser half seats a What's new entry in `sidebar.footer.action`, directly above Settings, and opens a dialog listing every release in the active locale;
- `scripts/gen-changelog.ts` renders the root `CHANGELOG.md` from the English dictionary;
- the same generator writes `apps/cli/config/update-notices.json`, from which the `abh` CLI prints one line after upgrading, such as `abh 0.1.1: 13 security fixes, 3 changes, 6 bug fixes, see What's new in abh web`. It prints only when stdout and stderr are terminals, never for the `headless` or `acp` profiles or `-h`/`--help`, and only when the running version is newer than the recorded one.

To add a release, put a new file in `src/releases/`, place it first in `RELEASES`, add its keys to both dictionaries, and run `pnpm run gen-changelog`. The pre-commit hook regenerates both files when a release, dictionary, or the renderer is staged, and `scripts/gen-changelog.client.spec.ts` fails the test lane when they are stale. `pnpm run verify-changelog` is the standalone check. Never reuse an `id`: it is the seen mark. The newest release's `version` must equal the CLI's package version, and dates must not increase down the list; the release spec checks both. The changelog escapes Markdown-significant characters in dictionary text.

The entry carries an unread dot while the newest release id differs from the stored seen mark. Opening the dialog clears the dot at once, for this page even before the Host has answered, and writes the newest id to `whats-new.seen` in `$ABH_HOME/settings.yaml` through the settings scope, so every browser on the same ABH home agrees. The Host half registers that namespace. Until the Host answers, the dot stays hidden rather than flashing. A non-loopback page, whose scope runs in memory mode, or a read-only or unavailable section keeps the seen mark process-local, and the dot returns after a reload.

The release list ships in the plugin bundle rather than as a lazily loaded chunk: it is a few kilobytes of keys, the dictionaries register with the other namespaces at boot, and client plugin bundles are single closure factories without a code-splitting path.

The `/client` exports are the plugin body (`apply`/`inject`) plus contract types; the component, the seen controller, and the release data stay package-internal.

## Model Experience

None, as the package renders release notes in the browser and stores a seen mark in user settings; nothing here reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **Dates render as ISO dates** — the dialog shows `2026-12-08` in every locale instead of a localized long date.
- **The dialog does not trap focus** — the dialog moves focus to its close button and the shared `Modal` primitive closes it on Escape, but Tab can leave the dialog; a focus trap belongs in the primitive, for every dialog at once.
- **Only the running version's line prints** — after skipping several releases the CLI names the one it runs, not the ones in between; `CHANGELOG.md` lists them all.
