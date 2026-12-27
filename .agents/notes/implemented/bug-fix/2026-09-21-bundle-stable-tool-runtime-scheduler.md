# Agent Note: Bundle-stable tool runtime scheduler

Status: implemented

## Problem

The agent loop can receive a `ToolRuntime` instance from a separately bundled copy of `@agentbrain-harness/tools`. The scheduler property was keyed by `Symbol()`, so the symbol imported by the loop did not identify the property installed by the runtime. The first native tool call then failed with `Cannot read properties of undefined (reading 'prepare')` before the tool executor ran.

## Decision

`TOOL_RUNTIME_SCHEDULER` uses `Symbol.for('@agentbrain-harness/tools.scheduler')`. Independently loaded or bundled copies of the tools package therefore address the same internal scheduler property while retaining a non-string property key.

## Alternatives considered

**A string property key:** rejected because it unnecessarily exposes the internal scheduler slot to ordinary string-keyed consumers.

**A runtime fallback in the agent loop:** rejected because it would duplicate or bypass the ToolRuntime preparation, dispatch, and finalization pipeline instead of fixing the identity mismatch.

**Keeping `Symbol()`:** rejected because package bundling and loader composition can legitimately create more than one module instance.

## Consequences

Native tool calls remain on the existing scheduler pipeline, and the fix applies to shell, filesystem, and search tools without changing their public tool contracts. The global symbol registry is process-wide; the namespaced key prevents accidental overlap with unrelated packages. A focused regression assertion pins the bundle-stable key, and the existing agent-loop scheduler tests continue to cover execution behavior.
