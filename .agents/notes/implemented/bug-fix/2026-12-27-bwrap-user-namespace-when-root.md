# Agent Note: give bwrap a user namespace where the host allows one

Status: implemented

## Problem

Run as root, bwrap assumes it holds the privileges to create its mount and PID namespaces directly and does not create a user namespace. Root inside a container usually lacks CAP_SYS_ADMIN, so `clone` fails with "Creating new namespace failed: Operation not permitted", the provider's functional probe fails, and every command is refused with "no sandbox backend is usable on this host". In a `catthehacker/ubuntu:act-24.04` job container the same bwrap 0.9.0 binary confined the command as an ordinary user and as root with `--unshare-user`, and failed as root without it. Anyone running abh as root in a container where user namespaces are allowed hit the same refusal.

## Decision

[`bwrapProfileArgs`](../../../../packages/sandbox/sandbox-local/src/profiles.ts) adds `--unshare-user-try` to every profile, and the functional probe uses the same arguments. bwrap then creates a user namespace where the host allows one and continues without it where it does not. [`prepare-ci-bubblewrap.sh`](../../../../scripts/prepare-ci-bubblewrap.sh) probes with the same flag.

The host still has to allow the user namespace and a fresh `/proc` mount. In a Docker job container on Ubuntu 24.04 that takes an AppArmor profile that permits `userns` (`apparmor_restrict_unprivileged_userns=1` blocks unconfined processes) and `systempaths=unconfined` (a masked `/proc` makes the kernel refuse the mount). act_runner 0.6.1 does not pass `systempaths=unconfined` through to the job container, so the sandbox lanes run on GitHub's hosted runners only.

## Alternatives considered

- **`--unshare-user`.** A setuid bwrap on a host without unprivileged user namespaces, which works today without one, would fail.
- **CAP_SYS_ADMIN for the CI job containers.** bwrap then works as root without a user namespace, but every job gets a capability that widens what code in it can do; it also leaves root-in-container users of abh without a sandbox.
- **Running the sandbox jobs as an ordinary user.** The web lane installs browser dependencies with apt as root, and the image has no passwordless-sudo user.

## Verification

`local.spec.ts` pins the flag in the read-only and workspace-write argument lists and in the deny-list case. In an act_runner job container with that AppArmor profile, the probe gets past namespace creation and stops at the proc mount, as described above.

## Consequences

- Real root with CAP_SYS_ADMIN now also runs the command in a user namespace. Inside it, root has no capabilities over files whose owner is not mapped, so a confined command can no longer write files owned by other users; the read-only binds and masks are unchanged.
- [`2026-08-06-bwrap-private-pid-namespace.md`](2026-08-06-bwrap-private-pid-namespace.md) still holds: `--unshare-pid` stays.
