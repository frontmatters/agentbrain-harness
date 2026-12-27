"""Rule tests for rules.json: each upstream form, and what must survive.

  python3 rebrand/test_rules.py

This directory is skipped by the sweep, so the upstream names below are quoted
on purpose.
"""
from __future__ import annotations

import importlib.util
import os
import unittest

# Loaded by path: from the repository root, `import rebrand` resolves to this
# directory as a namespace package instead of rebrand.py.
_SPEC = importlib.util.spec_from_file_location(
    "rebrand_script", os.path.join(os.path.dirname(os.path.abspath(__file__)), "rebrand.py"))
assert _SPEC is not None and _SPEC.loader is not None
rebrand = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(rebrand)

REBRANDER = rebrand.Rebrander(rebrand.load_rules())


def sweep(text: str) -> str:
    return REBRANDER.transform(text)[0]


def rename(name: str) -> str:
    for pattern, replacement in REBRANDER.path_rules:
        name = pattern.sub(replacement, name)
    return name


class ContentRules(unittest.TestCase):
    def check(self, cases: dict[str, str]) -> None:
        for upstream, fork in cases.items():
            with self.subTest(upstream=upstream):
                self.assertEqual(sweep(upstream), fork)

    def test_existing_forms(self) -> None:
        self.check({
            "@deepseek-ai/dsh-session": "@agentbrain-harness/session",
            "@deepseek-ai\\/dsh-": "@agentbrain-harness\\/",
            "dsh-tool-bash": "abh-tool-bash",
            "DSH_HOME": "ABH_HOME",
            "~/.dsh": "~/.abh",
            "dshHome": "abhHome",
            "DshEnvironment": "AbhEnvironment",
            "DeepSeek Harness": "agentBrain Harness",
        })

    def test_nul_prefixed_virtual_module_ids(self) -> None:
        self.check({
            "'\\0dsh-css:'": "'\\0abh-css:'",
            "'\\0dsh-global-css:'": "'\\0abh-global-css:'",
            "'\\0dsh-inline-css:'": "'\\0abh-inline-css:'",
            "`PTY_OK\\ndsh> `": "`PTY_OK\\nabh> `",
            '"text":"K\\ndsh> \\n[wait"': '"text":"K\\nabh> \\n[wait"',
        })

    def test_embedded_pascal_segment(self) -> None:
        self.check({
            "resolveDshHome": "resolveAbhHome",
            "parseDshArgs(argv)": "parseAbhArgs(argv)",
            "isInternalDsh(name)": "isInternalAbh(name)",
            "PrivateDshVersion": "PrivateAbhVersion",
            "recordDshSlotError": "recordAbhSlotError",
        })

    def test_snake_and_dunder(self) -> None:
        self.check({
            "__dsh_main__": "__abh_main__",
            "async function __dsh_program__()": "async function __abh_program__()",
            "plugin_dsh_base_web": "plugin_abh_base_web",
            '"$dsh_e2b_env_bin"': '"$abh_e2b_env_bin"',
            "${dsh_argv[@]}": "${abh_argv[@]}",
            "globalThis.__dshWebServer": "globalThis.__abhWebServer",
            "toolu_dsh_fixture": "toolu_abh_fixture",
            "/__dsh_invariant_probe__": "/__abh_invariant_probe__",
            "id: 'dsh_base'": "id: 'abh_base'",
        })

    def test_kebab_suffix(self) -> None:
        self.check({
            "'project-dsh'": "'project-abh'",
            "`user-dsh`": "`user-abh`",
            "powered-by-dsh attribution": "powered-by-abh attribution",
            '"fake-dsh"': '"fake-abh"',
            "subagent-dsh-sdk": "subagent-abh-sdk",
        })

    def test_scope_forms(self) -> None:
        self.check({
            "the `@deepseek-ai` organization": "the `@agentbrain-harness` organization",
            '/ "@deepseek-ai"\n        / "dsh-sdk-jsonrpc-demo"': '/ "@agentbrain-harness"\n        / "sdk-jsonrpc-demo"',
            '/ "@deepseek-ai"\n        / "abh-sdk-jsonrpc-demo"': '/ "@agentbrain-harness"\n        / "sdk-jsonrpc-demo"',
        })

    def test_repository_url(self) -> None:
        self.check({
            "https://github.com/deepseek-ai/deepseek-harness/issues":
                "https://github.com/frontmatters/agentbrain-harness/issues",
            "https://github.com/deepseek-ai/agentbrain-harness":
                "https://github.com/frontmatters/agentbrain-harness",
        })

    def test_product_class_names(self) -> None:
        self.check({
            "class DeepSeekHarness:": "class AgentBrainHarness:",
            "DeepSeekHarnessOptions": "AgentBrainHarnessOptions",
            "DeepSeekHarnessConfig(**kwargs)": "AgentBrainHarnessConfig(**kwargs)",
        })


class Survivors(unittest.TestCase):
    """The vendor, ordinary words and marked compat lines stay byte-identical."""

    def test_vendor_and_words(self) -> None:
        for text in [
            "handshake", "handshakes", "dshell", "Dshop",
            "DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "https://api.deepseek.com",
            "deepseek-chat", "deepseek-reasoner", "deepseek-v4-flash", "deepseek-official",
            "@agentbrain-harness/llm-deepseek", "web-search-deepseek", "LlmDeepSeek",
            "huggingface.co/deepseek-ai/DeepSeek-V3",
            "DeepSeek is the model vendor",
            "[note](../../archived/feature/2026-07-30-dsh-dump-config.md)",
        ]:
            with self.subTest(text=text):
                self.assertEqual(sweep(text), text)

    def test_rebrand_keep_marker(self) -> None:
        line = "export const resolveDshHome = resolveAbhHome // rebrand:keep"
        text = f"{line}\nconst x = resolveDshHome()\n"
        self.assertEqual(sweep(text), f"{line}\nconst x = resolveAbhHome()\n")


class PathRules(unittest.TestCase):
    def test_renames(self) -> None:
        for upstream, fork in {
            "dsh-session": "abh-session",
            "dsh_tool": "abh_tool",
            ".dsh": ".abh",
            "deepseek_harness": "agentbrain_harness",
            "deepseek_harness_runtime": "agentbrain_harness_runtime",
            "deepseek-harness-runtime.json": "agentbrain-harness-runtime.json",
        }.items():
            with self.subTest(upstream=upstream):
                self.assertEqual(rename(upstream), fork)

    def test_untouched(self) -> None:
        for name in ["handshake", "llm-deepseek", "web-search-deepseek", "dshell"]:
            with self.subTest(name=name):
                self.assertEqual(rename(name), name)


class SweptFiles(unittest.TestCase):
    def test_build_output_is_not_swept(self) -> None:
        # A web build writes ignored sourcemaps whose base64 VLQ mappings can
        # spell the upstream segment by chance ("EAClDshB"), failing --verify.
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            for rel in ("apps/web/dist/assets/vendor.js.map", "apps/web/src/main.ts"):
                os.makedirs(os.path.dirname(os.path.join(root, rel)), exist_ok=True)
                with open(os.path.join(root, rel), "w", encoding="utf8") as handle:
                    handle.write("x")
            saved = rebrand.REPO
            rebrand.REPO = root
            try:
                swept = sorted(os.path.relpath(path, root) for path in REBRANDER.files())
            finally:
                rebrand.REPO = saved
            self.assertEqual(swept, [os.path.join("apps", "web", "src", "main.ts")])


if __name__ == "__main__":
    unittest.main()
