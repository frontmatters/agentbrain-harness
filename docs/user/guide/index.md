# agentBrain Harness: zero to hero

This guide takes you from an empty machine to a useful agentBrain Harness setup. It covers installation, model configuration, workspace access, your first task, safe daily use, the command line, and the next steps for extending the harness.

## 1. Understand what you are installing

agentBrain Harness is a local agent runtime with a Web UI. The Web UI is the easiest starting point. It runs on your computer, keeps session data locally, and lets an agent work inside a workspace that you explicitly choose.

A useful mental model is:

1. **The launcher** starts one profile, such as `web` or `headless`.
2. **The profile** selects the capabilities loaded into that process.
3. **The workspace** is the directory the agent may inspect and modify.
4. **The model provider** supplies the language model used for responses.
5. **The session** records the conversation, tool calls, approvals, and results.

You do not need to understand plugins or Cordis to complete this guide. Those concepts matter when you build or customize the harness, which is covered in [development guides](../develop/basic/).

## 2. Install the prerequisites

Use Node.js `22.19.0` or newer Node.js `24`. Verify both Node.js and npm before installing:

```sh
node --version
npm --version
```

The recommended installation path uses `npx`. It downloads and runs the published `@agentbrain-harness/abh` package without requiring a global installation.

> **Preview status:** agentBrain Harness is in developer preview. Updates can include compatibility-breaking changes.

## 3. Start the Web UI

Open a terminal in the project you want the agent to work on. Starting from that directory makes it the default workspace location:

```sh
cd /path/to/your-project
npx @agentbrain-harness/abh web
```

The command starts the local server at `http://127.0.0.1:3080` by default and opens your browser. If you want to open the URL yourself, use:

```sh
npx @agentbrain-harness/abh web --no-open
```

Keep the terminal running while you use the Web UI. Press `Ctrl+C` to stop the server.

To confirm the launcher is available without starting a profile:

```sh
npx @agentbrain-harness/abh --help
npx @agentbrain-harness/abh --version
```

## 4. Choose a workspace

A fresh Web UI does not automatically grant an agent access to a directory. Click **Choose workspace**, add the project directory, and select it.

The invoking directory is the default workspace candidate, but the explicit selection is the important step. The session composer stays unavailable until a workspace is selected.

Choose the smallest directory that contains the files needed for the task. For example, choose one repository rather than your entire home directory. This makes file navigation clearer and limits accidental edits.

## 5. Configure your first model

Open **Settings → Models**. The fastest path is the DeepSeek provider:

1. Open the DeepSeek provider card.
2. Enter your DeepSeek API key.
3. Save the provider.
4. Select an available model in the model picker.

The key is write-only in the UI. agentBrain stores the credential in `$ABH_HOME/.credentials.yaml` and stores only a reference in settings. Do not paste API keys into chat messages, project files, or committed `.env` files.

You can also add a catalog provider such as Anthropic or OpenAI through **Add provider**. Use **Add a custom provider** for an OpenAI-compatible gateway or a self-hosted endpoint. The complete provider workflow, native authentication notes, custom model fields, and compatibility settings live in [Configure models](./providers.md).

## 6. Run your first task

Create a new session and start with a request that is easy to verify:

> Inspect this repository and explain its structure. Do not change any files.

This first request teaches you the normal interaction pattern. The agent can read files, use tools, and explain its findings. A request that says **Do not change any files** gives you a read-only learning exercise before you approve edits.

After that, try a small change with a clear acceptance check:

> Add a short section to the project README explaining how to run the tests. Show me the proposed diff before making the change.

Review the proposed change, approve the operation when the UI asks, and inspect the resulting diff in your normal version-control workflow.

## 7. Understand approvals and permissions

New sessions use the `workspace-write` permission preset by default. The agent can work in the selected workspace, while operations that require approval are shown to you by the Web UI.

Treat approval prompts as security boundaries, not as routine confirmation clicks. Read the command, file path, and reason before approving. Reject an operation when it is broader than the task, targets the wrong directory, exposes a secret, or deletes data you have not backed up.

Use these habits for reliable work:

- Ask for a plan before a multi-file change.
- Ask for a diff before accepting edits.
- Keep unrelated work in a separate branch or commit.
- Run the project's tests after changes.
- Ask the agent to summarize what changed and what remains unverified.

## 8. Use agentBrain for a real development task

A strong task request names the goal, the scope, the constraints, and the evidence you expect. For example:

> Investigate why the login test fails. Inspect the authentication code and the failing test first. Do not change files until you explain the likely cause. Then propose the smallest fix, implement it, run the focused test, and report the exact command and result.

The agent can maintain a plan, inspect repository instructions, edit files, run commands, search the web when the profile provides web tools, and continue the same session as you refine the task.

Start a new session when the task has a different goal or needs a clean context. Continue the existing session when the agent needs the earlier decisions, files, or tool results.

## 9. Run one task from the terminal

The `headless` profile is useful for scripts, automation, and quick experiments. It runs one fresh persisted session and prints the final answer:

```sh
cd /path/to/your-project
npx @agentbrain-harness/abh --profile headless "Summarize the repository without changing files."
```

The command uses the invoking directory as the workspace root. It exits successfully when the task completes and exits nonzero when the task fails. Configure the model through the same provider settings used by the Web UI.

For a Python integration, use the [Python SDK guide](./python-sdk.md). It explains workspace paths, session roots, repeated calls, and lifecycle cleanup.

## 10. Make the setup repeatable

Run `abh` from the project directory you want to work on, or select the workspace explicitly in the Web UI. Keep the repository instructions that the agent should follow in `AGENTS.md`, `CLAUDE.md`, or the equivalent project documentation.

The launcher stores profiles below `$ABH_HOME/profiles/<name>`. The `web` and `headless` profiles initialize automatically on first use. You can inspect the composed configuration without booting the application:

```sh
npx @agentbrain-harness/abh web --dump-config
```

Use configuration patches only after you understand the default profile. Profile composition, plugin management, and command ownership are documented in the [CLI reference](../../../apps/cli/reference/README.md).

## 11. Troubleshoot the first run

**The browser did not open.** Use `npx @agentbrain-harness/abh web --no-open`, then visit `http://127.0.0.1:3080` manually. Check the terminal for the actual bound URL.

**The composer is disabled.** Select a workspace and a model. Both are required before the Web UI can submit a session.

**The model request reports `MISSING_CREDENTIAL`.** Save the provider key in **Settings → Models**, or configure the environment variable referenced by the provider.

**The model request reports `UNKNOWN_MODEL`.** Select a model that the provider exposes, or add the model to the custom provider configuration.

**The provider returns authentication errors.** Confirm the key, endpoint, account permissions, and selected model. For custom OpenAI-compatible gateways, read the compatibility section in [Configure models](./providers.md).

**The command cannot find Node.js.** Install a supported Node.js version, open a new terminal, and rerun `node --version` before retrying.

**The agent proposes changes outside the project.** Stop and inspect the selected workspace, the requested path, and the approval details. A broad path is usually a workspace-selection or task-scoping error.

## 12. Choose your next step

You are ready for regular use when you can start the Web UI, select a workspace, configure a model, complete a read-only task, and approve a small verified edit.

Continue with the path that matches your goal:

- [Configure models](./providers.md) for other providers, custom endpoints, vision input, and gateway compatibility.
- [Use the Python SDK](./python-sdk.md) to run sessions from an application or script.
- [Build your first plugin](../develop/basic/) to add a capability to the harness.
- [Build a tool](../develop/basic/tool.md) to expose a typed operation to an agent.
- [Read the architecture](../../architecture.md) to understand profiles, plugins, services, and the agent loop.
- [Read the CLI reference](../../../apps/cli/reference/README.md) for profile composition, flags, storage, and deployment details.

## Glossary

| Term | Meaning |
| --- | --- |
| **Agent** | The model-driven runtime that reads the workspace, calls tools, and produces a response. |
| **ABH_HOME** | The home directory where agentBrain stores profiles, credentials, settings, and other local state. |
| **Headless profile** | A command-line profile that runs one task without opening the Web UI. |
| **Model provider** | A configured service that supplies the language model and authentication route. |
| **Profile** | A named composition of plugin bundles that defines one runnable agentBrain surface. |
| **Session** | A persisted conversation containing prompts, model output, approvals, tool calls, and results. |
| **Workspace** | The project directory selected as the agent's working area. |
