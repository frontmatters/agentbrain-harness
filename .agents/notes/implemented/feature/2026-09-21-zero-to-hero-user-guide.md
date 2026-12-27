# Agent Note: Zero-to-hero user guide

Status: implemented

## Problem

New users can start the Web UI from the root README, but the user guide begins after the server is already running and does not explain the complete path from prerequisites to regular use.

## Decision

The user guide at [`docs/user/guide/index.md`](../../../../docs/user/guide/index.md) is the English zero-to-hero path. It explains prerequisites, `npx` installation and launch, workspace selection, model configuration, the first safe task, approval behavior, headless usage, repeatable setup, troubleshooting, and links to deeper guides. The website labels this page `Zero to hero` through [`website/docs.ts`](../../../../website/docs.ts).

## Alternatives considered

**A separate manual outside the user guide:** rejected because the website already projects the guide page as the first user-facing route, and a second manual would split the onboarding path.

**Only expanding the existing provider guide:** rejected because installation, workspace selection, permissions, and first tasks are prerequisites for model configuration and belong in the onboarding guide.

## Consequences

New users have one ordered entry point from an empty machine to a verified first task. Advanced provider, SDK, plugin, and architecture details remain in their existing owning pages, so the onboarding page stays procedural rather than becoming a second reference catalog.
