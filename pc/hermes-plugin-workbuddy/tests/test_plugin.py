"""Structural and registration checks for the WorkBuddy Hermes plugin.

Runs without Hermes installed by stubbing ``providers`` and ``hermes_sdk``; the
ProviderProfile stub rejects unknown constructor kwargs just like the real
v1.1.2 dataclass, guarding against the ``edition=`` regression.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ROUTE = ROOT / "route"
BRIDGE = ROUTE / "bridge"

# Fields accepted by Hermes v1.1.2 providers.base.ProviderProfile that this plugin uses.
_PROFILE_FIELDS = {
    "name", "aliases", "display_name", "description", "signup_url",
    "auth_type", "env_vars", "base_url", "supports_streaming", "supports_vision",
    "supports_health_check", "auth_handler", "picker_group", "strict_client",
}


def _install_provider_stubs() -> dict[str, object]:
    registered: dict[str, object] = {}
    providers = types.ModuleType("providers")
    providers.register_provider = lambda profile: registered.__setitem__(profile.name, profile)

    base = types.ModuleType("providers.base")

    class ProviderProfile:
        def __init__(self, **kwargs):
            unknown = set(kwargs) - _PROFILE_FIELDS
            if unknown:
                raise TypeError(f"ProviderProfile.__init__() got unexpected keyword arguments: {sorted(unknown)}")
            for key, value in kwargs.items():
                setattr(self, key, value)

    base.ProviderProfile = ProviderProfile
    providers.base = base
    sys.modules["providers"] = providers
    sys.modules["providers.base"] = base

    sdk = types.ModuleType("hermes_sdk")

    class Plugin:
        def __init__(self):
            self.commands: list[tuple[str, object]] = []
            self.tools: list[tuple[str, object]] = []

        def command(self, name, **kwargs):
            def deco(fn):
                self.commands.append((name, fn))
                return fn
            return deco

        def tool(self, fn=None, **kwargs):
            def add(f):
                self.tools.append((kwargs.get("summary") or f.__name__, f))
                return f
            return add(fn) if fn is not None else add

    class ToolCall:
        pass

    sdk.Plugin = Plugin
    sdk.ToolCall = ToolCall
    sys.modules["hermes_sdk"] = sdk
    return registered


def _load_package():
    """Load both the root SDK plugin and the companion route provider package."""
    registered = _install_provider_stubs()
    for name in ("workbuddy", "workbuddy.ui", "workbuddy.route", "workbuddy.route.provider", "workbuddy.route.runtime"):
        sys.modules.pop(name, None)

    spec = importlib.util.spec_from_file_location(
        "workbuddy", ROOT / "__init__.py", submodule_search_locations=[str(ROOT)]
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["workbuddy"] = mod
    spec.loader.exec_module(mod)

    route_spec = importlib.util.spec_from_file_location(
        "workbuddy.route", ROUTE / "__init__.py", submodule_search_locations=[str(ROUTE)]
    )
    assert route_spec and route_spec.loader
    route_mod = importlib.util.module_from_spec(route_spec)
    sys.modules["workbuddy.route"] = route_mod
    route_spec.loader.exec_module(route_mod)
    return registered, mod


class PluginTests(unittest.TestCase):
    def test_manifest(self):
        try:
            import yaml
        except ImportError:
            self.skipTest("PyYAML not installed")
        meta = yaml.safe_load((ROOT / "plugin.yaml").read_text(encoding="utf-8"))
        route_meta = yaml.safe_load((ROUTE / "plugin.yaml").read_text(encoding="utf-8"))
        self.assertEqual(meta["name"], "workbuddy")
        self.assertEqual(meta.get("kind", "standalone"), "standalone")
        self.assertEqual(meta["provides_model_providers"], ["route"])
        self.assertIn("config_schema", meta)
        self.assertEqual(route_meta["kind"], "model-provider")

    def test_bridge_files_present(self):
        required = [
            "package.json", "login-driver.mjs", "shim-runner.mjs",
            "switch-account.mjs", "admin-page.html",
            "lib/identity.js", "lib/upstream.js", "lib/shim.js",
            "lib/auth.js", "lib/accounts.js", "lib/catalog.js",
            "lib/checkin.js", "lib/variants.js", "lib/thinking.js",
        ]
        for rel in required:
            self.assertTrue((BRIDGE / rel).is_file(), f"missing bridge/{rel}")
        pkg = json.loads((BRIDGE / "package.json").read_text(encoding="utf-8"))
        self.assertEqual(pkg["type"], "module")

    def test_python_syntax(self):
        import py_compile

        for path in [ROOT / "__init__.py", ROOT / "ui.py",
                     ROUTE / "__init__.py", ROUTE / "provider.py", ROUTE / "runtime.py"]:
            py_compile.compile(str(path), doraise=True)

    def test_registration(self):
        registered, mod = _load_package()
        self.assertEqual(set(registered), {"workbuddy", "workbuddy-global"})
        self.assertEqual(registered["workbuddy"].edition, "cn")
        self.assertEqual(registered["workbuddy-global"].edition, "global")
        self.assertTrue(registered["workbuddy"].strict_client)
        self.assertTrue(registered["workbuddy-global"].strict_client)
        self.assertEqual(registered["workbuddy"].auth_type, "api_key")
        self.assertEqual(registered["workbuddy"].env_vars, ("WORKBUDDY_BRIDGE_API_KEY",))
        self.assertTrue(callable(registered["workbuddy"].auth_handler))
        self.assertTrue(callable(registered["workbuddy"].fetch_models))
        self.assertTrue(callable(registered["workbuddy"].create_client))
        self.assertEqual(registered["workbuddy"].base_url, "http://127.0.0.1:39319/v1")
        self.assertEqual(registered["workbuddy-global"].base_url, "http://127.0.0.1:39321/v1")
        self.assertIn("plugin", mod.__all__)

    def test_in_hermes_ui(self):
        _, mod = _load_package()
        sdk_plugin = mod.plugin
        self.assertEqual([name for name, _ in sdk_plugin.commands], ["workbuddy"])
        self.assertEqual(len(sdk_plugin.tools), 8)
        ui = sys.modules["workbuddy.ui"]
        help_text = sdk_plugin.commands[0][1](None, "help")
        self.assertIn("/workbuddy status", help_text)
        self.assertIn("/workbuddy daily", help_text)
        self.assertIn("/workbuddy models", help_text)
        self.assertIn("/workbuddy accounts", help_text)
        self.assertIn("/workbuddy pool", help_text)
        sample = {
            "editions": [{
                "edition": "cn", "signedIn": True, "modelCount": 12,
                "checkInEnabled": False, "activeHash": "abcdef123456",
                "accounts": [{"hash": "abcdef123456", "uidShort": "11223344", "active": True}],
            }]
        }
        status_text = ui._format_status(sample)
        self.assertIn("WorkBuddy（国内版）", status_text)
        self.assertIn("← 当前", status_text)

    def test_connect_info_and_stable_token(self):
        import tempfile

        _, _ = _load_package()
        runtime = sys.modules["workbuddy.route.runtime"]
        with tempfile.TemporaryDirectory() as tmp:
            os.environ["WORKBUDDY_HERMES_DATA_DIR"] = tmp
            try:
                (Path(tmp) / "workbuddy-shim.json").write_text(
                    json.dumps([
                        {"edition": "cn", "baseUrl": "http://127.0.0.1:39319", "apiKey": "k1"},
                        {"edition": "global", "baseUrl": "http://127.0.0.1:39321", "apiKey": "k1"},
                    ]),
                    encoding="utf-8",
                )
                info = runtime.connect_info()
                self.assertEqual(info["cn"]["apiKey"], "k1")
                self.assertEqual(info["global"]["apiKey"], "k1")
                self.assertEqual(runtime.edition_for("workbuddy-global"), "global")
                self.assertEqual(runtime.edition_for("workbuddy"), "cn")
                self.assertEqual(runtime.global_port(), 39321)
                token1 = runtime.stable_token()
                self.assertEqual(runtime.stable_token(), token1)
                self.assertGreaterEqual(len(token1), 32)
            finally:
                os.environ.pop("WORKBUDDY_HERMES_DATA_DIR", None)


if __name__ == "__main__":
    unittest.main()
