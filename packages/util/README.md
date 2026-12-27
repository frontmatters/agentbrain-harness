# util/ — low-level shared utilities

These packages provide small primitives shared by multiple capability families and depend on no harness package outside `util/` (`native-command` uses `launch-environment`'s child-environment scrub). Business semantics remain with each consuming capability.

| Package | Role |
|---|---|
| [`brand/`](brand/README.md) | Provides nominally branded types |
| [`paths/`](home-paths/README.md) | Resolves the Harness data root and shared paths |
| [`timeout/`](timeout/README.md) | Provides deadline and timeout classification primitives |
| [`retention/`](output-retention/README.md) | Bounds retained text and item collections |
| [`atomic-write/`](atomic-write/README.md) | Replaces files atomically |
| [`native-command/`](native-command/README.md) | Runs host-native commands without a shell |
