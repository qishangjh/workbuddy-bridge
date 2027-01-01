"""Hermes model-provider profiles for WorkBuddy (CN) and WorkBuddy AI (Global).

Both profiles route through the bundled loopback bridge, which handles the
WorkBuddy gateway's UA/channel checks, mandatory streaming, request dialect,
token refresh, account rotation and catalog credits. Hermes only sees a local
OpenAI-compatible endpoint with a **stable** port and bearer token, so no
config.yaml alias or manual API key is needed.
"""

from __future__ import annotations

import datetime as _dt
import logging
import time
from typing import Any

from providers.base import ProviderProfile

from . import runtime

log = logging.getLogger("hermes.plugins.workbuddy")


class WorkBuddyProfile(ProviderProfile):
    """A WorkBuddy edition backed by the bundled loopback OpenAI-compatible bridge."""

    # Class attribute, NOT a dataclass field: ProviderProfile in Hermes v1.1.2 is a
    # @dataclass and rejects unknown constructor kwargs such as ``edition=``.
    edition: str = "cn"

    def _connection(self) -> dict[str, Any]:
        info = runtime.ensure_running()
        entry = info.get(self.edition)
        if not entry:
            raise RuntimeError(
                f"WorkBuddy bridge has no connect info for edition '{self.edition}'. "
                "Sign in with `hermes auth add workbuddy"
                + ("-global" if self.edition == "global" else "")
                + "`."
            )
        return entry

    def fetch_models(
        self, *, api_key: str | None = None, base_url: str | None = None,
        timeout: float = 15.0,
    ) -> list[str] | None:
        conn = self._connection()
        try:
            data = runtime._http_json(
                f"{conn['baseUrl']}/v1/models",
                timeout=timeout,
                headers={"Authorization": f"Bearer {conn['apiKey']}"},
            )
        except Exception as exc:
            log.warning("WorkBuddy catalog fetch failed: %s", exc)
            return None
        models = (data or {}).get("data") or []
        return [m["id"] for m in models if isinstance(m, dict) and m.get("id")] or None

    def create_client(self, **client_kwargs: Any) -> Any | None:
        """Build an OpenAI client pinned to the loopback bridge with proxy bypass."""
        conn = self._connection()
        base_url = f"{conn['baseUrl']}/v1"
        api_key = conn["apiKey"]
        try:
            import httpx
            from openai import OpenAI
        except ImportError as exc:
            raise RuntimeError(
                "WorkBuddy provider requires the 'openai' and 'httpx' packages "
                "bundled with Hermes."
            ) from exc
        raw_timeout = client_kwargs.get("timeout")
        timeout = float(raw_timeout) if isinstance(raw_timeout, (int, float)) and raw_timeout > 0 else 600.0
        http_client = httpx.Client(trust_env=False, timeout=timeout)
        return OpenAI(
            base_url=base_url, api_key=api_key, http_client=http_client, max_retries=0
        )

    def build_api_kwargs_extras(
        self, *, reasoning_config: dict | None = None, **context: Any
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """The bridge forces streaming and adapts the upstream request dialect."""
        return {}, {"stream": True}

    def account_usage_policy(self) -> dict[str, Any]:
        """Show WorkBuddy credits persistently in /usage, /status and the status chip."""
        return {
            "fetch_mode": "on_demand",
            "display_mode": "persistent",
            "show_in_status": True,
            "show_unavailable": False,
            "precision": 1,
        }

    def fetch_account_usage(self, *, base_url: str | None = None, api_key: str | None = None) -> Any | None:
        """Expose WorkBuddy billing credits to Hermes' native account-usage surfaces."""
        try:
            from hermes_sdk.models import AccountUsage, UsageWindow
        except ImportError:
            return None
        try:
            data = (runtime.admin_api("/api/credits", {"edition": self.edition}) or {}).get("credits")
        except Exception as exc:
            log.warning("WorkBuddy account usage fetch failed: %s", exc)
            return None
        if not isinstance(data, dict):
            return None
        total = float(data.get("total") or 0)
        accounts = [a for a in (data.get("accounts") or []) if isinstance(a, dict)]
        total_size = float(data.get("totalSize") or 0) or sum(float(a.get("size") or 0) for a in accounts)
        used = round(max(0.0, min(100.0, (1.0 - total / total_size) * 100)), 1) if total_size > 0 else 0.0
        now = _dt.datetime.now()
        now_ts = time.time()
        earliest_reset = None
        details = []
        for entry in accounts:
            remain = float(entry.get("remain") or 0)
            name = entry.get("packageName") or "资源包"
            end = entry.get("packageEndTime") or entry.get("cycleEndTime")
            line = f"{name}: 剩余 {remain:g} 分"
            if isinstance(end, str) and end:
                try:
                    end_dt = _dt.datetime.strptime(end.replace("T", " ")[:19], "%Y-%m-%d %H:%M:%S")
                    line += f" · 到期 {end_dt:%m-%d %H:%M}"
                    delta_days = (end_dt - now).total_seconds() / 86400
                    if 0 <= delta_days <= 7 and remain > 0:
                        line += " ⚠️即将到期"
                    ts = end_dt.replace(tzinfo=_dt.timezone(_dt.timedelta(hours=8))).timestamp()
                    if ts > now_ts and (earliest_reset is None or ts < earliest_reset):
                        earliest_reset = ts
                except ValueError:
                    pass
            details.append(line)
        edition_name = "WorkBuddy AI" if self.edition == "global" else "WorkBuddy"
        return AccountUsage(
            provider=self.name,
            title=f"{edition_name}（剩余 {total:g} 分）",
            fetched_at=now_ts,
            plan=str(data.get("plan") or ""),
            windows=(UsageWindow(
                label=edition_name,
                used_percent=used,
                reset_at=earliest_reset,
                detail=f"剩余 {total:g} 分 / 总额 {total_size:g} 分",
                scope="account",
            ),),
            details=tuple(details),
        )


def _auth_handler_for(edition: str):
    def handler(action: str, args: Any) -> bool:
        return runtime.auth_handler(action, args, edition=edition)

    return handler


def _profile(edition: str, **kwargs: Any) -> WorkBuddyProfile:
    profile = WorkBuddyProfile(**kwargs)
    # Assigned after construction so the dataclass constructor never sees ``edition``.
    profile.edition = edition
    # Surface client creation errors instead of silently falling back to the
    # standard OpenAI client with an empty/stale key (which produces a 401).
    profile.strict_client = True
    return profile


workbuddy = _profile(
    "cn",
    name="workbuddy",
    aliases=("workbuddy-cn", "wb-cn"),
    display_name="WorkBuddy",
    description="WorkBuddy (China) models via local bridge — browser sign-in, multi-account, credits",
    signup_url="https://www.workbuddy.cn",
    auth_type="api_key",
    env_vars=(runtime.API_KEY_ENV,),
    base_url=f"http://127.0.0.1:{runtime.DEFAULT_BRIDGE_PORT}/v1",
    supports_streaming=True,
    supports_vision=True,
    supports_health_check=False,  # /healthz requires the bridge's Bearer token
    auth_handler=_auth_handler_for("cn"),
    picker_group=("workbuddy", "WorkBuddy", "WorkBuddy (China) and WorkBuddy AI"),
)

workbuddy_global = _profile(
    "global",
    name="workbuddy-global",
    aliases=("workbuddy-ai", "wb-global"),
    display_name="WorkBuddy AI",
    description="WorkBuddy AI (international) models via local bridge — browser sign-in, multi-account, credits",
    signup_url="https://www.workbuddy.ai",
    auth_type="api_key",
    env_vars=(runtime.API_KEY_ENV,),
    base_url=f"http://127.0.0.1:{runtime.DEFAULT_GLOBAL_BRIDGE_PORT}/v1",
    supports_streaming=True,
    supports_vision=True,
    supports_health_check=False,
    auth_handler=_auth_handler_for("global"),
    picker_group=("workbuddy", "WorkBuddy", "WorkBuddy (China) and WorkBuddy AI"),
)
