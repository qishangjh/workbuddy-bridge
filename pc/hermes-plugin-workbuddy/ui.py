"""In-Hermes management surface for WorkBuddy accounts, credits and check-in.

Exposes ``/workbuddy`` slash commands and equivalent model-callable tools so the
management page does not have to be opened in a separate browser tab.
"""

from __future__ import annotations

import datetime as _dt
import json
from typing import Any

from hermes_sdk import Plugin, ToolCall

from .route import runtime

plugin = Plugin()

_HELP = """**WorkBuddy 管理**
- `/workbuddy status [cn|global]` — 查看两版账号、当前账号、模型数与签到状态
- `/workbuddy accounts [cn|global]` — 逐账号清单（hash、昵称、当前、过期与刷新状态）
- `/workbuddy account [cn|global] <账号前缀>` — 单账号详情：积分、签到、到期预警
- `/workbuddy models [cn|global]` — 模型目录与积分倍率（x0.03 / 免费 / 折扣标签）
- `/workbuddy pool [cn|global] [on|off|status|now]` — 自动选号开关与立即按到期优先选号
- `/workbuddy credits [cn|global] [账号前缀]` — 剩余积分、资源包与 7 天内到期预警
- `/workbuddy daily [cn|global] [账号前缀]` — 每日概览：积分明细、到期预警与签到连签状态
- `/workbuddy switch [cn|global] [账号前缀]` — 切换当前账号
- `/workbuddy checkin [cn|global] [on|off|now]` — 自动签到开关 / 立即签到
- `/workbuddy refresh [cn|global]` — 刷新模型目录与倍率
- `/workbuddy logout [cn|global]` — 清除本插件保存的该版账号
- `/workbuddy login [cn|global]` — 登录指引（浏览器授权）

登录请直接用 `hermes auth add workbuddy`（国内版）或 `hermes auth add workbuddy-global`（国际版）。
"""


def _edition(arg: str | None = None) -> str:
    token = (arg or "").strip().lower()
    if token in ("global", "ai", "intl", "国际", "国际版"):
        return "global"
    return "cn"


def _label(edition: str) -> str:
    return "WorkBuddy AI（国际版）" if edition == "global" else "WorkBuddy（国内版）"


def _entry(data: dict[str, Any], edition: str) -> dict[str, Any] | None:
    for item in data.get("editions") or []:
        if isinstance(item, dict) and item.get("edition") == edition:
            return item
    return None


def _format_status(data: dict[str, Any]) -> str:
    lines = ["**WorkBuddy 连接状态**", ""]
    for edition in ("cn", "global"):
        item = _entry(data, edition)
        if not item:
            continue
        accounts = item.get("accounts") or []
        active = item.get("activeHash") or ""
        lines.append(f"**{_label(edition)}** · 已登录: {'是' if item.get('signedIn') else '否'} · "
                     f"模型数: {item.get('modelCount', 0)} · 自动签到: {'开' if item.get('checkInEnabled') else '关'}")
        for acc in accounts:
            if not isinstance(acc, dict):
                continue
            h = str(acc.get("hash") or acc.get("uidHash") or "")
            name = acc.get("nickname") or acc.get("uidShort") or h[:8]
            mark = " ← 当前" if acc.get("active") or (active and h == str(active)) else ""
            lines.append(f"  - `{h[:8]}` {name}{mark}")
        if not accounts:
            lines.append("  - 暂无账号，运行 `hermes auth add "
                         + ("workbuddy-global" if edition == "global" else "workbuddy") + "`")
        lines.append("")
    return "\n".join(lines).strip()


def _num(value: Any) -> str:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return str(value)
    return f"{int(number)}" if number.is_integer() else f"{number:.2f}".rstrip("0").rstrip(".")


def _parse_dt(value: Any) -> _dt.datetime | None:
    raw = str(value or "").strip().replace("T", " ")[:19]
    try:
        return _dt.datetime.strptime(raw, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def _expiry_warning(end_time: Any, name: str, now: _dt.datetime, days: int = 7) -> str:
    """Human-readable expiry warning, adapted from L0NE-6/WorkBuddy-Daily (MIT)."""
    end = _parse_dt(end_time)
    if end is None:
        return ""
    delta = (end - now).total_seconds() / 86400.0
    if delta < 0:
        return f"⚠️{name}已到期"
    if delta <= days:
        when = "今日" if end.date() == now.date() else f"{end.month}月{end.day}日"
        return f"⚠️{name}{when}到期（剩余 {max(0, int(delta))} 天）"
    return ""


def _format_credits(edition: str, account_hash: str | None = None) -> str:
    payload: dict[str, Any] = {"edition": edition}
    if account_hash:
        payload["hash"] = account_hash
    data = runtime.admin_api("/api/credits", payload)
    credits = (data or {}).get("credits")
    if not isinstance(credits, dict):
        return f"{_label(edition)}：暂未获取到额度（可能尚未登录）。"
    accounts = [a for a in (credits.get("accounts") or []) if isinstance(a, dict)]
    total = credits.get("total", sum(float(a.get("remain") or 0) for a in accounts))
    lines = [f"**{_label(edition)} 积分**", f"剩余合计：{_num(total)}"]
    now = _dt.datetime.now()
    warnings = []
    for entry in accounts:
        name = entry.get("packageName") or "资源包"
        remain = float(entry.get("remain") or 0)
        end = entry.get("packageEndTime") or entry.get("cycleEndTime")
        suffix = f" · 到期 {str(end)[:16]}" if end else ""
        lines.append(f"  - {name}：{_num(remain)}{suffix}")
        warning = _expiry_warning(end, name, now)
        if warning and remain > 0:
            warnings.append(warning)
    if warnings:
        lines.append("到期预警：" + "；".join(warnings))
    return "\n".join(lines)


def _format_checkin(edition: str, account_hash: str | None = None) -> str:
    payload: dict[str, Any] = {"edition": edition}
    if account_hash:
        payload["hash"] = account_hash
    data = runtime.admin_api("/api/checkin-status", payload)
    info = (data or {}).get("checkIn") or {}
    if not isinstance(info, dict) or not info:
        return f"{_label(edition)}：暂无签到活动读数。"
    parts = [f"今日已签：{'是' if info.get('claimed') else '否'}"]
    if info.get("active") is False:
        parts.append("签到活动未开启/已结束")
    if "streakDays" in info:
        parts.append(f"签到连签 {info['streakDays']} 天")
    if "totalCredits" in info:
        parts.append(f"累计 {_num(info['totalCredits'])}")
    if info.get("nextStreakDay"):
        parts.append(f"距下一连签奖励 {info['nextStreakDay']} 天")
    warning = _expiry_warning(
        info.get("endTime"), info.get("activityName") or "签到活动", _dt.datetime.now())
    if warning:
        parts.append(warning)
    return f"{_label(edition)} 签到：" + " · ".join(parts)


def _accounts_data(edition: str) -> dict[str, Any]:
    return runtime.admin_api("/api/accounts", {"edition": edition}) or {}


def _resolve_account(edition: str, prefix: str) -> str:
    key = prefix.strip().lower()
    for entry in _accounts_data(edition).get("accounts") or []:
        if not isinstance(entry, dict):
            continue
        h = str(entry.get("hash") or "")
        name = str(entry.get("nickname") or "")
        if h.lower().startswith(key) or (key and key in name.lower()):
            return h
    raise ValueError(f"未找到账号 `{prefix}`（用 `/workbuddy accounts {edition}` 查看可用账号）")


def _format_accounts(edition: str) -> str:
    accounts = _accounts_data(edition).get("accounts") or []
    lines = [f"**{_label(edition)} 账号清单**（共 {len(accounts)} 个）"]
    for entry in accounts:
        if not isinstance(entry, dict):
            continue
        h = str(entry.get("hash") or "")
        mark = " ← 当前" if entry.get("active") else ""
        state = "已过期" if entry.get("expired") else "可用"
        refresh = "有刷新令牌" if entry.get("hasRefresh") else "无刷新令牌"
        name = entry.get("nickname") or ""
        lines.append(f"  - `{h[:8]}` {name}{mark} · {state} · {refresh}")
    if not accounts:
        lines.append("  - 暂无账号")
    return "\n".join(lines)


def _format_models(edition: str) -> str:
    models = (runtime.admin_api("/api/models", {"edition": edition}) or {}).get("models") or []
    lines = [f"**{_label(edition)} 模型倍率**（共 {len(models)} 个）"]
    for entry in models:
        if not isinstance(entry, dict):
            continue
        mid = str(entry.get("id") or "")
        credits = entry.get("credits")
        badges = [str(b) for b in (entry.get("badges") or [])]
        timed_free = any("限时免费" in badge for badge in badges)
        # Keep the upstream "限时免费" label instead of stacking a second "免费".
        if entry.get("free") and not timed_free:
            rate = "免费"
        elif isinstance(credits, str) and credits != "":
            rate = credits
        else:
            rate = "倍率未知"
        badge_text = " " + "/".join(badges) if badges else ""
        lines.append(f"  - `{mid}` {rate}{badge_text}")
    return "\n".join(lines)


def _pool(edition: str, mode: str = "status") -> str:
    mode = (mode or "status").lower()
    if mode not in ("status", "on", "off", "now"):
        raise ValueError("pool 参数应为 status|on|off|now")
    data = runtime.admin_api("/api/pool", {"edition": edition, "action": mode}) or {}
    lines = [f"**{_label(edition)} 自动选号**：{'开启' if data.get('enabled') else '关闭'}"]
    lines.append("规则：72 小时内到期积分优先 → 保持当前账号 → 余额高；排除过期/无刷新令牌/低于安全线")
    if mode == "now" and "eligible" in data:
        for row in data.get("eligible") or []:
            h = str(row.get("hash") or "")
            mark = " ← 选中" if h == data.get("selected") else ""
            lines.append(f"  - `{h[:8]}` {row.get('nickname') or ''}{mark} · 余额 {_num(row.get('total'))} · 72h内到期 {_num(row.get('expiringSoon'))}")
        for row in data.get("rejected") or []:
            lines.append(f"  - `{str(row.get('hash') or '')[:8]}` 排除：{row.get('reason')}")
        if data.get("switched"):
            lines.append(f"已切换到 `{str(data.get('selected') or '')[:8]}`")
    return "\n".join(lines)


def _credits(edition: str, prefix: str | None = None) -> str:
    return _format_credits(edition, _resolve_account(edition, prefix) if prefix else None)


def _daily(edition: str, prefix: str | None = None) -> str:
    account_hash = _resolve_account(edition, prefix) if prefix else None
    return _format_credits(edition, account_hash) + "\n\n" + _format_checkin(edition, account_hash)


def _account_detail(edition: str, prefix: str) -> str:
    account_hash = _resolve_account(edition, prefix)
    return f"**{_label(edition)} 账号 `{account_hash[:8]}`**\n\n" \
        + _format_credits(edition, account_hash) + "\n\n" + _format_checkin(edition, account_hash)


def _switch(edition: str, prefix: str, ctx: Any = None) -> str:
    data = runtime.status()
    item = _entry(data, edition) or {}
    accounts = item.get("accounts") or []
    if not accounts:
        return f"{_label(edition)}：没有已保存的账号。"
    hashes = [str(a.get("hash") or a.get("uidHash") or "") for a in accounts if isinstance(a, dict)]
    hashes = [h for h in hashes if h]
    if prefix:
        matches = [h for h in hashes if h.startswith(prefix)]
        if not matches:
            return f"未找到以 `{prefix}` 开头的账号。可用：{', '.join(h[:8] for h in hashes)}"
        target = matches[0]
    else:
        chosen = None
        if ctx is not None and hasattr(ctx, "ask_choice"):
            try:
                chosen = ctx.ask_choice(
                    f"选择 {_label(edition)} 账号",
                    [f"{h[:8]} · {(a.get('nickname') or a.get('name') or '')}".strip()
                     for h, a in zip(hashes, accounts)],
                )
            except Exception:
                chosen = None
        if chosen is None:
            return "请指定账号前缀：`/workbuddy switch " + edition + " <账号前缀>`\n" + \
                   "可用账号：" + ", ".join(f"`{h[:8]}`" for h in hashes)
        target = hashes[int(chosen) - 1] if isinstance(chosen, int) and 1 <= chosen <= len(hashes) \
            else next((h for h in hashes if chosen.startswith(h[:8])), hashes[0])
    runtime.admin_api("/api/switch", {"edition": edition, "hash": target})
    return f"已切换到 {_label(edition)} 账号 `{target[:8]}`。"


def _checkin(edition: str, mode: str) -> str:
    mode = (mode or "status").lower()
    if mode == "now":
        data = runtime.admin_api("/api/checkin-now", {"edition": edition})
        return f"{_label(edition)} 签到结果：{(data or {}).get('message') or '完成'}"
    if mode in ("on", "off"):
        runtime.admin_api("/api/checkin", {"edition": edition, "enabled": mode == "on"})
        return f"{_label(edition)} 自动签到已{'开启' if mode == 'on' else '关闭'}。"
    data = runtime.status()
    item = _entry(data, edition) or {}
    return f"{_label(edition)} 自动签到：{'开' if item.get('checkInEnabled') else '关'}"


_EDITION_WORDS = ("cn", "global", "ai", "intl", "国际", "国际版")


def _edition_and_prefix(rest: list[str]) -> tuple[str, str | None]:
    if rest and rest[0].lower() in _EDITION_WORDS:
        return _edition(rest[0]), rest[1] if len(rest) > 1 else None
    return "cn", rest[0] if rest else None


@plugin.command("workbuddy", description="WorkBuddy 账号、模型倍率、额度与签到管理",
                args_hint="status|accounts|account|models|pool|credits|daily|switch|checkin|refresh|logout|login")
def workbuddy_command(ctx: Any, raw_args: str) -> str:
    parts = (raw_args or "").strip().split()
    if not parts or parts[0] in ("help", "-h", "?"):
        return _HELP
    action = parts[0].lower()
    rest = parts[1:]
    try:
        if action == "status":
            return _format_status(runtime.status())
        if action == "pool":
            edition = _edition(rest[0]) if rest and rest[0] in _EDITION_WORDS else "cn"
            mode = rest[1] if rest and rest[0] in _EDITION_WORDS and len(rest) > 1 else (rest[0] if rest else "status")
            return _pool(edition, mode)
        if action == "accounts":
            return _format_accounts(_edition(rest[0] if rest else None))
        if action == "account":
            edition, prefix = _edition_and_prefix(rest)
            if not prefix:
                return "请指定账号前缀：`/workbuddy account [cn|global] <账号前缀>`"
            return _account_detail(edition, prefix)
        if action == "models":
            return _format_models(_edition(rest[0] if rest else None))
        if action == "credits":
            edition, prefix = _edition_and_prefix(rest)
            return _credits(edition, prefix)
        if action == "daily":
            edition, prefix = _edition_and_prefix(rest)
            return _daily(edition, prefix)
        if action == "switch":
            edition = _edition(rest[0] if len(rest) == 1 and rest[0] in ("cn", "global", "ai") else None)
            prefix = rest[-1] if rest and rest[-1] not in ("cn", "global", "ai") else ""
            return _switch(edition, prefix, ctx)
        if action == "checkin":
            edition = _edition(rest[0] if len(rest) == 1 and rest[0] in ("cn", "global", "ai") else None)
            mode = rest[-1] if rest and rest[-1] in ("on", "off", "now") else "status"
            return _checkin(edition, mode)
        if action == "refresh":
            edition = _edition(rest[0] if rest else None)
            data = runtime.admin_api("/api/catalog", {"edition": edition})
            return f"{_label(edition)} 模型目录已刷新，共 {(data or {}).get('count', 0)} 个模型。"
        if action == "logout":
            edition = _edition(rest[0] if rest else None)
            ok = runtime.logout(edition)
            return f"{_label(edition)} 凭据已清除：{'是' if ok else '否（无记录）'}。"
        if action == "login":
            edition = _edition(rest[0] if rest else None)
            cmd = "hermes auth add workbuddy-global" if edition == "global" else "hermes auth add workbuddy"
            return f"请在终端运行 `{cmd}`，按提示在浏览器完成授权。"
        return f"未知子命令 `{action}`。\n\n{_HELP}"
    except Exception as exc:
        return f"WorkBuddy 管理操作失败：{exc}"


@plugin.tool(summary="查看 WorkBuddy 账号状态与剩余额度")
def workbuddy_status() -> str:
    """Show signed-in WorkBuddy / WorkBuddy AI accounts, current account, model count and credits overview."""
    try:
        return _format_status(runtime.status())
    except Exception as exc:
        return f"WorkBuddy status unavailable: {exc}"


@plugin.tool(summary="切换 WorkBuddy 账号")
def workbuddy_switch_account(edition: str = "cn", account_prefix: str = "") -> str:
    """Switch the active WorkBuddy account for a region. edition is 'cn' or 'global'; account_prefix identifies the account hash."""
    try:
        return _switch(_edition(edition), account_prefix)
    except Exception as exc:
        return f"WorkBuddy switch failed: {exc}"


@plugin.tool(summary="WorkBuddy 每日签到")
def workbuddy_checkin(edition: str = "cn", mode: str = "now") -> str:
    """Check in now ('now') or toggle automatic daily check-in ('on'/'off'/'status') for 'cn' or 'global'."""
    try:
        return _checkin(_edition(edition), mode)
    except Exception as exc:
        return f"WorkBuddy check-in failed: {exc}"


@plugin.tool(summary="刷新 WorkBuddy 模型目录")
def workbuddy_refresh_catalog(edition: str = "cn") -> str:
    """Refresh the WorkBuddy model catalog and credit multipliers for 'cn' or 'global'."""
    try:
        data = runtime.admin_api("/api/catalog", {"edition": _edition(edition)})
        return f"Refreshed {_edition(edition)} catalog: {(data or {}).get('count', 0)} models."
    except Exception as exc:
        return f"WorkBuddy catalog refresh failed: {exc}"


@plugin.tool(summary="WorkBuddy 每日概览：积分、到期预警与签到")
def workbuddy_daily_report(edition: str = "cn", account_prefix: str = "") -> str:
    """Read-only daily overview for 'cn' or 'global', optionally for one account hash/nickname prefix."""
    try:
        return _daily(_edition(edition), account_prefix or None)
    except Exception as exc:
        return f"WorkBuddy daily overview failed: {exc}"


@plugin.tool(summary="查看 WorkBuddy 账号清单与过期状态")
def workbuddy_accounts(edition: str = "cn") -> str:
    """List saved accounts for 'cn' or 'global' with active/expired/refresh state."""
    try:
        return _format_accounts(_edition(edition))
    except Exception as exc:
        return f"WorkBuddy accounts unavailable: {exc}"


@plugin.tool(summary="查看 WorkBuddy 模型目录与积分倍率")
def workbuddy_model_catalog(edition: str = "cn") -> str:
    """List model ids with their credit multipliers (x0.03 / free / badges) for 'cn' or 'global'."""
    try:
        return _format_models(_edition(edition))
    except Exception as exc:
        return f"WorkBuddy model catalog unavailable: {exc}"


@plugin.tool(summary="WorkBuddy 自动选号开关与立即选号")
def workbuddy_account_pool(edition: str = "cn", mode: str = "status") -> str:
    """Toggle automatic account selection ('on'/'off'), read 'status', or rank and select now ('now')."""
    try:
        return _pool(_edition(edition), mode)
    except Exception as exc:
        return f"WorkBuddy account pool failed: {exc}"
