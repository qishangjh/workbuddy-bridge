"""Hermes SDK plugin for WorkBuddy account, credit and check-in management.

The model providers themselves live in ``route/``, declared via
``provides_model_providers: [route]`` in ``plugin.yaml``. That layout follows the
Hermes v1.1.2 plugin contract: a ``kind: model-provider`` manifest is skipped by
the general PluginManager, so exporting SDK commands/tools from the same package
would never register ``/workbuddy``. Splitting them into a standalone parent plus
a companion provider route makes both halves load.
"""

from .ui import plugin

__all__ = ["plugin"]
