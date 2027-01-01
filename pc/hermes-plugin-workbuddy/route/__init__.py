"""Hermes model-provider registration for WorkBuddy / WorkBuddy AI.

Registered from the package ``__init__.py`` (not a submodule) because
``providers.__init__`` re-executes only ``__init__.py`` on later discovery passes
while cached submodules keep their old class objects.
"""

from providers import register_provider

from .provider import workbuddy, workbuddy_global

register_provider(workbuddy)
register_provider(workbuddy_global)

__all__ = ["workbuddy", "workbuddy_global"]
