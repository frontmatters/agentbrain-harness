# Agent Note: Hide the whole harness home from confined commands

Status: implemented

## Problem

The shared read-deny list named two files in the harness home, `.credentials.yaml` and `.env`, plus a name prefix for the credentials temp copies. bwrap can mount only over a path that exists at launch, so it masked each file with `/dev/null`. The local credentials provider rewrites the document atomically (temp copy, then rename) while a confined command may be running; the rename replaced the masked name, and the command then read the new document. Measured on 2026-12-11 on Ubuntu 24.04 with bubblewrap 0.9.0: a confined `sleep 2; cat $ABH_HOME/.credentials.yaml` printed the rewritten secret.

## Decision

`secretReadDenyPaths()` lists the harness home directory itself, so every dialect hides it as a whole: bwrap masks it with an empty tmpfs, Seatbelt denies the subpath, and the in-process file fence and search filter refuse paths beneath it. A name created or renamed inside a masked directory stays hidden. `secretReadAllowPaths()` re-opens one path read-only, `$ABH_HOME/skills`, because a skill runs its scripts through the confined shell; bwrap re-binds it after the mask, Seatbelt allows it after the deny, and `isSecretReadPath` exempts it. Writes there stay denied, since the harness home is on the write-deny list. The per-file entries remain for a workspace inside the harness home, where bwrap does not mask the directory (the tmpfs would hide the workspace) and masks the secret files one by one instead. The owner chose the whole home over per-file masks (`dp-2026-12-11-harness`, H6).

## Alternatives considered

**Keep per-file masks.** Rejected: a rewrite during a run escapes them on Linux, which is the measured failure.

**Hide the home without exceptions.** Rejected: skills installed in the harness home could no longer run their scripts.

## Consequences

A confined command sees an empty harness home apart from `skills`; session logs, settings and attachments are not readable from it. Landlock still expresses no deny list and stays `partial`.

## Verification

`pnpm exec vitest run packages/sandbox/ packages/fs/fs-sandbox packages/fs/tool-fs-search` covers the profiles, the deny predicates and the file fence. The rewrite race was run against a real bwrap in a Linux VM: red on the per-file masks, green with the directory mask.
