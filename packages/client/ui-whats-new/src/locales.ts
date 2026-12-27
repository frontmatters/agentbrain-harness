/**
 * `whats-new` namespace dictionaries: the dialog chrome and every release
 * item's text. A release entry names its items by key only, so this file is
 * the one place their wording lives; the browser dialog renders the active
 * locale and `CHANGELOG.md` is generated from the English dictionary.
 */

/** Dictionary namespace owned by this package. */
export const WHATS_NEW_NS = 'whats-new'

/** Dutch dictionary (the key-set source of truth). */
export const nl = {
  'trigger': 'Wat is er nieuw',
  'trigger.unread': 'Wat is er nieuw (ongelezen)',
  'title': 'Wat is er nieuw',
  'release.version': 'Versie {version}',
  'kind.security': 'Beveiliging',
  'kind.changed': 'Gewijzigd',
  'kind.feature': 'Nieuw',
  'kind.fix': 'Oplossingen',
  'release.2026-12-sandbox-root.title': 'De sandbox ook als root in een container',
  'release.2026-12-sandbox-root.note': 'Een kleine release: de Linux-sandbox werkt nu ook als abh als root draait, en alle pakketten zijn weer vanuit CI gepubliceerd.',
  'item.bwrapRoot': 'Op Linux weigerde abh als root in een container (zonder CAP_SYS_ADMIN) elk commando met "no sandbox backend is usable". De sandbox maakt nu een eigen user namespace waar de host dat toestaat, zodat commando\'s daar ook ingeperkt draaien.',
  'item.bwrapUserNamespace': 'Ook als root met volledige rechten draaien ingeperkte commando\'s nu in een user namespace, waar de host dat toestaat. Ze kunnen daardoor geen bestanden meer wijzigen die van andere gebruikers zijn; de alleen-lezen-mappen en afgeschermde geheimen blijven zoals ze waren.',
  'item.provenanceAgain': 'Alle pakketten van deze versie zijn vanuit GitHub Actions gepubliceerd, met een herkomstverklaring (provenance). Bij 0.1.2 zijn de laatste 51 pakketten met de hand gepubliceerd en hadden die er geen.',
  'release.2026-12-dependency-advisories.title': 'Afhankelijkheden zonder bekende meldingen',
  'release.2026-12-dependency-advisories.note': 'Versie 0.1.2 is de eerste npm-release na 0.1.0-rc.12 en bevat ook alles van 0.1.1 hieronder.',
  'item.katexTrust': 'Wiskunde in de chat wordt weergegeven met KaTeX 0.18. Een vervuild object-prototype kan KaTeX daardoor niet meer overhalen om vertrouwde weergave aan te zetten, zoals links in een formule.',
  'item.dependencyAudit': 'De E2B-sandbox gebruikt e2b 2.68, met tar 8, glob 14 en undici 8. Samen met bijgewerkte parse5, semver en testtooling meldt npm audit bij de release geen kwetsbaarheden in de pakketten die abh installeert.',
  'item.katexClasses': 'KaTeX 0.18 geeft zijn interne klassen het voorvoegsel katex- (katex-base, katex-strut, katex-sizing). Eigen stijlen die op base, strut of sizing mikken, moeten worden aangepast.',
  'release.2026-12-security-audit.title': 'Beveiligingsaudit december 2026',
  'release.2026-12-security-audit.note': 'Hieronder staat alleen de beveiligingsaudit. Versie 0.1.1 bevat ook eerdere wijzigingen sinds 0.1.0-rc die hier niet staan, zoals Gemini via de Generative Language API, het live verbindingslampje bij providers en een knop om de verbinding van een provider opnieuw te testen.',
  'item.browserLogin': 'De lokale webinterface meldt je aan via de link die abh toont. Het starttoken in die link wordt omgezet in een HttpOnly-cookie, zodat webpagina\'s en lokale programma\'s zonder de aanmeldlink de Host-API niet kunnen gebruiken.',
  'item.sandboxSecrets': 'Op macOS, en op Linux met bubblewrap, kunnen opdrachten in de sandbox geen geheimen meer lezen, zoals inloggegevens, SSH-sleutels en cloudlogins, en de configuratie van de harness en git-hooks niet meer wijzigen. De eigen bestandstools van de agent weigeren die leesacties op elk platform.',
  'item.sandboxPid': 'Op Linux met bubblewrap krijgen opdrachten in de sandbox een eigen procesruimte (PID-namespace) en kunnen ze niet meer via /proc bij andere processen komen.',
  'item.runCodeApproval': 'run_code vraagt om je toestemming voordat het code op je computer uitvoert, tenzij de sessie volledige toegang heeft.',
  'item.cordisApproval': 'Elke versie van een dynamisch Cordis-pakket heeft jouw goedkeuring nodig voordat die draait.',
  'item.remoteImages': 'Externe afbeeldingen in de chat laden pas als je erop klikt, of direct vanaf hosts die je in Instellingen vertrouwt.',
  'item.providerEnv': 'Providerinstellingen in het .env-bestand van een project worden met een waarschuwing genegeerd, en API-sleutels en andere geheimen worden verwijderd uit de omgeving van opdrachten die de agent uitvoert.',
  'item.noFraming': 'Pagina\'s van de webinterface weigeren te laden in een frame op een andere site. Dat voorkomt clickjacking op de goedkeuringsknoppen.',
  'item.bashHistory': 'De persistente bash-tool vervangt ! en !! niet meer door eerdere opdrachten, dus er draait precies de opdracht die je hebt goedgekeurd.',
  'item.pwshQuotes': 'Op Windows kunnen bestandsnamen met typografische aanhalingstekens niet meer uit PowerShell-opdrachten breken.',
  'item.dependencyFloors': 'Kwetsbare afhankelijkheden zijn bijgewerkt naar versies met een oplossing; bij de release stonden er geen kritieke meldingen open.',
  'item.pnpmPolicy': 'Onze builds volgen een expliciet supply-chainbeleid: een nieuwe versie van een afhankelijkheid moet minstens een dag oud zijn, en een pakket dat zijn publicatiebewijs kwijtraakt, wordt geweigerd.',
  'item.ciPinned': 'Elke externe CI-action is vastgezet op een commit, zodat een verplaatste tag de releaseworkflows niet kan omleiden.',
  'item.sandboxBreaks': 'Binnen de sandbox werken SSH-remotes voor git, gh, kubectl, privéregistries uit ~/.npmrc, de credential helper van de sleutelhanger, open en osascript, lokale diensten via een Unix-socket in je thuismap of tijdelijke mappen (zoals cmux of colima) en het schrijven van git config niet meer. In een git-worktree waarvan de hoofdrepository buiten de werkmap ligt, werken git add en commit niet. Zie de sandboxdocumentatie in docs/subsystems/sandbox.md.',
  'item.headlessCordis': 'Headless- en ACP-runs zonder volledige toegang kunnen run_code niet meer gebruiken en geen dynamisch Cordis-pakket meer uitvoeren dat alleen op de host draait, omdat niemand het kan goedkeuren.',
  'item.projectEnv': 'Het .env-bestand van een project levert geen API-sleutels voor providers meer; zet ze in $ABH_HOME/.env of in Instellingen.',
  'item.sdkDefaultRoute': 'De SDK gebruikt zonder opgegeven provider dezelfde standaardroute als de app, niet meer DeepSeek: zet $ABH_LLM_API_KEY (en eventueel $ABH_LLM_MODEL). DeepSeek blijft beschikbaar met provider deepseek-official.',
  'item.watcherClose': 'Een bestandswatcher voor instellingen of inloggegevens laat de host niet meer crashen als er na het sluiten nog een fout binnenkomt.',
  'item.staleLock': 'Een schrijflock die een gecrasht proces heeft achtergelaten, wordt overgenomen in plaats van elke volgende opslag van instellingen en inloggegevens te blokkeren.',
  'item.corruptSession': 'Eén beschadigd sessiebestand maakt de sessielijst niet meer leeg; de andere sessies blijven zichtbaar.',
  'item.pythonSdk': 'De Python-SDK is weer te importeren als agentbrain_harness; de oude klassenaam van upstream werkt nog als verouderde alias.',
  'item.cookieLockout': 'Na aanmelden bij de webinterface op veel poorten krijgt de browser niet langer HTTP 431 van elke lokale instantie.',
  'item.settingsPhone': 'Het venster Instellingen werkt op telefoons: één kolom, een scrollende rij met secties en aanraakdoelen van 44 px.',
  'item.cordisButtons': 'Het Cordis-paneel toont goedkeuringskeuzes als knoppen met tekst in plaats van losse pictogrammen.',
} satisfies Record<string, string>

/** The whats-new namespace key union. */
export type WhatsNewKey = keyof typeof nl

/** Keys that name one release item's text. */
export type WhatsNewItemKey = Extract<WhatsNewKey, `item.${string}`>

/** Keys that name a release's own headline. */
export type WhatsNewReleaseTitleKey = Extract<WhatsNewKey, `release.${string}.title`>

/** Keys that name a release's scope note, shown above its items. */
export type WhatsNewReleaseNoteKey = Extract<WhatsNewKey, `release.${string}.note`>

/** English dictionary, checked complete against the nl key set. */
export const en = {
  'trigger': 'What\'s new',
  'trigger.unread': 'What\'s new (unread)',
  'title': 'What\'s new',
  'release.version': 'Version {version}',
  'kind.security': 'Security',
  'kind.changed': 'Changed',
  'kind.feature': 'New',
  'kind.fix': 'Fixes',
  'release.2026-12-sandbox-root.title': 'The sandbox as root in a container',
  'release.2026-12-sandbox-root.note': 'A small release: the Linux sandbox now also works when abh runs as root, and every package is published from CI again.',
  'item.bwrapRoot': 'On Linux, abh running as root in a container (without CAP_SYS_ADMIN) refused every command with "no sandbox backend is usable". The sandbox now creates its own user namespace where the host allows one, so commands run confined there too.',
  'item.bwrapUserNamespace': 'Running as root with full privileges, confined commands now also run in a user namespace where the host allows one. They can no longer change files owned by other users; read-only folders and masked secrets are unchanged.',
  'item.provenanceAgain': 'Every package of this version is published from GitHub Actions with a provenance statement. In 0.1.2 the last 51 packages were published by hand and had none.',
  'release.2026-12-dependency-advisories.title': 'Dependencies without known advisories',
  'release.2026-12-dependency-advisories.note': 'Version 0.1.2 is the first npm release after 0.1.0-rc.12 and also contains everything in 0.1.1 below.',
  'item.katexTrust': 'Math in chat is rendered with KaTeX 0.18, so a polluted object prototype can no longer switch KaTeX to trusted rendering, such as links in a formula.',
  'item.dependencyAudit': 'The E2B sandbox uses e2b 2.68, with tar 8, glob 14 and undici 8. Together with refreshed parse5, semver and test tooling, npm audit reports no vulnerabilities at release in the packages abh installs.',
  'item.katexClasses': 'KaTeX 0.18 prefixes its internal classes with katex- (katex-base, katex-strut, katex-sizing). Custom styles that target base, strut or sizing need updating.',
  'release.2026-12-security-audit.title': 'Security audit, December 2026',
  'release.2026-12-security-audit.note': 'Only the security audit is listed below. Version 0.1.1 also contains earlier changes since 0.1.0-rc that are not listed here, such as Gemini over the Generative Language API, the live connection light on provider rows, and a button to retest a provider\'s connection.',
  'item.browserLogin': 'The local web UI signs you in through the link abh prints. Its launch token is exchanged for an HttpOnly cookie, so web pages and local programs without the sign-in link cannot use the Host API.',
  'item.sandboxSecrets': 'On macOS, and on Linux with bubblewrap, sandboxed commands can no longer read secrets such as credentials, SSH keys and cloud logins, or change the harness configuration and git hooks. The agent\'s own file tools refuse those reads on every platform.',
  'item.sandboxPid': 'On Linux with bubblewrap, sandboxed commands get their own process namespace and can no longer reach into other processes through /proc.',
  'item.runCodeApproval': 'run_code asks for your approval before it runs code on your computer, unless the session has full access.',
  'item.cordisApproval': 'Every version of a dynamic Cordis package needs your approval before it runs.',
  'item.remoteImages': 'Remote images in chat load only when you click them, or directly from hosts you trust in Settings.',
  'item.providerEnv': 'Provider settings in a project\'s .env file are ignored with a warning, and API keys and other secrets are removed from the environment of commands the agent runs.',
  'item.noFraming': 'Web UI pages refuse to load inside a frame on another site, which prevents clickjacking on the approval buttons.',
  'item.bashHistory': 'The persistent bash tool no longer replaces ! and !! with earlier commands, so the command that runs is exactly the one you approved.',
  'item.pwshQuotes': 'On Windows, file names with typographic quotes can no longer break out of PowerShell commands.',
  'item.dependencyFloors': 'Vulnerable dependencies were raised to fixed versions; at release, no critical advisories were open.',
  'item.pnpmPolicy': 'Our builds follow an explicit supply-chain policy: a new dependency version must be at least a day old, and a package that loses its publication evidence is refused.',
  'item.ciPinned': 'Every external CI action is pinned to a commit, so a moved tag cannot redirect the release workflows.',
  'item.sandboxBreaks': 'Inside the sandbox, SSH git remotes, gh, kubectl, private registries from ~/.npmrc, the keychain credential helper, open and osascript, local services over a Unix socket in your home or temp folders (such as cmux or colima), and git config writes no longer work. In a git worktree whose main repository lies outside the workspace, git add and commit do not work. See the sandbox documentation in docs/subsystems/sandbox.md.',
  'item.headlessCordis': 'Headless and ACP runs without full access can no longer use run_code or run a host-only dynamic Cordis package, because nobody is there to approve them.',
  'item.projectEnv': 'A project\'s .env file no longer supplies provider API keys; put them in $ABH_HOME/.env or in Settings.',
  'item.sdkDefaultRoute': 'Without a provider the SDK now uses the same default route as the app instead of DeepSeek: set $ABH_LLM_API_KEY (and optionally $ABH_LLM_MODEL). DeepSeek stays available as provider deepseek-official.',
  'item.watcherClose': 'A settings or credentials file watcher no longer crashes the host when an error arrives after it closed.',
  'item.staleLock': 'A write lock left behind by a crashed process is taken over instead of blocking every later save of settings and credentials.',
  'item.corruptSession': 'One corrupt session file no longer empties the session list; the other sessions stay listed.',
  'item.pythonSdk': 'The Python SDK imports again as agentbrain_harness; the old upstream class name still works as a deprecated alias.',
  'item.cookieLockout': 'After signing in to the web UI on many ports, the browser no longer gets HTTP 431 from every local instance.',
  'item.settingsPhone': 'The Settings dialog works on phones: one column, a scrolling row of sections, and 44px touch targets.',
  'item.cordisButtons': 'The Cordis panel shows approval decisions as labelled buttons instead of bare icons.',
} satisfies Record<WhatsNewKey, string>
