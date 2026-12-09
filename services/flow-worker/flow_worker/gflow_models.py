"""Model patches for gflow-cli 0.82.1's flow.google.com image path (try-on).

1. **Nano Banana 2.1 as the fallback.** Google released Nano Banana 2.1 on 2026-10-06 and Flow's
   model menu lists it as "Nano Banana 2.1". gflow-cli 0.82.1 predates it: its ``nano2`` entry
   matches any "Nano Banana 2" label, which is ambiguous once both are listed. In this process
   ``nano2`` means exactly the "Nano Banana 2.1" entry.
2. **Model read-back.** gflow clicks the model menu entry and never reads the picker again. Both
   models are now read back after selection; a picker that does not show the requested model
   fails the run before upload or submit (``UiSelectorDriftError``, exit 23).
3. **Wire check for 2.1.** gflow asserts the ``ogiZ0b`` body carries ``NARWHAL`` (Nano Banana 2)
   for ``nano2``. Nano Banana 2.1's wire key is not published, so a 2.1 submit is allowed only
   when its body carries the key configured in ``FLOW_NANO_BANANA_2_1_MODEL_KEY`` and no other
   image model key. Unset, every 2.1 submit is aborted before it reaches Flow, and the abort
   lists the body's enum tokens (``WIRE_MODEL_CANDIDATES=``) so the operator can capture the real
   key from one live fallback without logging shopper data. Reference ids and prompt are still
   required.
4. **Quota refusal.** gflow-cli 0.82.1 maps only "unusual activity" and content-safety refusals
   of the ``ogiZ0b`` submit; a gRPC RESOURCE_EXHAUSTED refusal ends as a generic "no ogiZ0b
   frame" WireFormatError. It now raises a WireFormatError carrying
   ``policy.QUOTA_EXHAUSTED_MARKER`` and the refusal reasons, which the worker reads as "Pro
   quota exhausted". WireFormatError is used on purpose: gflow retries RateLimitError, which would
   spend the request budget re-running a Pro attempt that cannot succeed.
5. **Agent panel dismissal.** When Flow opens a project with existing items it can open the Agent
   panel ("Tác nhân") over the composer and hide ``.settings-trigger-button``. gflow only reacts
   after its 30s readiness wait, so ``ensure_editor`` first polls (up to 8s, taken out of that same
   budget) for an open ``flow-agent-panel`` or a pressed chip with the trigger hidden and runs
   ``_exit_agent_mode``, which closes the panel first. It reports "clicked" for a closed panel only
   once the trigger is back; otherwise gflow's own verdict stands, including FlowAgentUiError for an
   agent-only account. gflow's ``ensure_editor`` runs unwrapped, so its typed errors reach the worker.

Installed only inside the gflow subprocess the worker starts (``flow_worker.gflow_launcher``).
Every patch above lives on flow.google.com's composer; gflow's labs driver maps ``nano2`` to Nano
Banana 2 with none of these checks. ``install`` therefore refuses to load unless gflow is pinned to
``GFLOW_CLI_FLOW_HOST=flow.google.com``, under which gflow never routes to the labs driver.
"""

from __future__ import annotations

import json
import os
import re
import time
from importlib import metadata
from typing import Any

from .policy import QUOTA_EXHAUSTED_MARKER

# Agent-panel recovery, spent out of gflow's own 30s readiness budget (never added to it).
EARLY_RECOVERY_S = 8.0
EARLY_RECOVERY_POLL_MS = 250
PANEL_CLOSE_SETTLE_MS = 3000

GFLOW_VERSION = "0.82.1"
REQUIRED_FLOW_HOST = "flow.google.com"
NANO_BANANA_2_1_LABEL = "Nano Banana 2.1"
NANO_BANANA_3_LABEL = "Nano Banana 3"
NANO_BANANA_3_WIRE_PREFIX = "BELUGA_THINKING_"
NANO_BANANA_2_1_KEY = "BELUGA"
RESOURCE_EXHAUSTED = 8
IMAGE_SUBMIT_RPC = "ogiZ0b"
# Wire keys of gflow-cli 0.82.1's image models: Nano Banana 2, Pro, 2 Lite, Imagen 4.
KNOWN_MODEL_KEYS = ("NARWHAL", "GEM_PIX_2", "HARBOR_SEAL", "IMAGEN_3_5")
MODEL_KEY_PATTERN = re.compile(r"^[A-Z][A-Z0-9_]{2,63}$")
ASPECT_BUTTON_RE = re.compile(r"^\s*\d+:\d+")
MODEL_BUTTON_RE = re.compile(r"(?:Nano Banana|Imagen)", re.I)
ASPECT_TEXT_BY_VALUE = {
    "IMAGE_ASPECT_RATIO_LANDSCAPE": "16:9",
    "IMAGE_ASPECT_RATIO_PORTRAIT": "9:16",
    "IMAGE_ASPECT_RATIO_SQUARE": "1:1",
    "IMAGE_ASPECT_RATIO_LANDSCAPE_FOUR_THREE": "4:3",
    "IMAGE_ASPECT_RATIO_PORTRAIT_THREE_FOUR": "3:4",
}
CANDIDATES_MARKER = "WIRE_MODEL_CANDIDATES="
MAX_CANDIDATES = 24

_installed = False


def is_nano_banana_3_key(token: str) -> bool:
    """Whether *token* belongs to Nano Banana 3's ``BELUGA_THINKING_*`` wire-key family."""
    return token.startswith(NANO_BANANA_3_WIRE_PREFIX)


def _raw_nano2_1_env() -> str:
    return os.environ.get("FLOW_NANO_BANANA_2_1_MODEL_KEY", "").strip()


def _raw_nano3_env() -> str:
    return os.environ.get("FLOW_NANO_BANANA_3_MODEL_KEY", "").strip()


def configured_model_key() -> str | None:
    """Nano Banana 2.1's wire key as captured from a live submit, or ``None`` when unset/invalid.

    Refuses ``KNOWN_MODEL_KEYS``, Nano Banana 3 ``BELUGA_THINKING_*`` keys, and any key also
    configured for Nano Banana 3 so another model's key can never pass as 2.1.
    """
    key = _raw_nano2_1_env()
    if not MODEL_KEY_PATTERN.fullmatch(key) or key in KNOWN_MODEL_KEYS or is_nano_banana_3_key(key):
        return None
    nano3_raw = _raw_nano3_env()
    if nano3_raw and key == nano3_raw:
        return None
    return key


def configured_nano3_model_key() -> str | None:
    """Optional explicit Nano Banana 3 wire key override; ``None`` when unset or invalid."""
    key = _raw_nano3_env()
    if (
        not MODEL_KEY_PATTERN.fullmatch(key)
        or key in KNOWN_MODEL_KEYS
        or key == NANO_BANANA_2_1_KEY
        or key == _raw_nano2_1_env()
    ):
        return None
    return key


def nano_banana_3_config_problem() -> str | None:
    """Non-``None`` when ``FLOW_NANO_BANANA_3_MODEL_KEY`` is explicitly set to an invalid/conflicting key."""
    raw = _raw_nano3_env()
    if not raw:
        return None
    if not MODEL_KEY_PATTERN.fullmatch(raw):
        return f"try-on guard: FLOW_NANO_BANANA_3_MODEL_KEY={raw!r} is invalid; aborted before Flow acted"
    if raw in KNOWN_MODEL_KEYS or raw == NANO_BANANA_2_1_KEY or raw == _raw_nano2_1_env():
        return (
            f"try-on guard: FLOW_NANO_BANANA_3_MODEL_KEY={raw} conflicts with another image model's key; "
            "aborted before Flow acted"
        )
    return None


def _strings(node: Any, out: list[str]) -> None:
    if isinstance(node, str):
        if node.lstrip()[:1] in ("[", "{"):
            try:
                _strings(json.loads(node), out)
                return
            except ValueError:
                pass
        out.append(node)
    elif isinstance(node, list):
        for item in node:
            _strings(item, out)
    elif isinstance(node, dict):
        for item in node.values():
            _strings(item, out)


def enum_tokens(body: str) -> list[str]:
    """Distinct enum-like strings (``SCREAMING_SNAKE``) in a form-decoded batchexecute body.

    The model key is one of them. Shopper data is not: prompt text has spaces and lowercase,
    media ids are lowercase UUIDs, and the reCAPTCHA token is mixed case.
    """
    start = body.find("f.req=")
    if start < 0:
        return []
    try:
        payload, _ = json.JSONDecoder().raw_decode(body, start + len("f.req="))
    except ValueError:
        return []
    strings: list[str] = []
    _strings(payload, strings)
    tokens: list[str] = []
    for value in strings:
        if MODEL_KEY_PATTERN.fullmatch(value) and value not in tokens:
            tokens.append(value)
    return tokens[:MAX_CANDIDATES]


def nano_banana_2_1_body_problem(
    body: str,
    expected_key: str | None,
    *,
    disallowed_nano3_key: str | None = None,
) -> str | None:
    """Why a submit body is not proven to be Nano Banana 2.1, or ``None``."""
    tokens = enum_tokens(body)
    candidates = f"{CANDIDATES_MARKER}{','.join(tokens)}"
    if expected_key is None:
        return (
            "try-on guard: FLOW_NANO_BANANA_2_1_MODEL_KEY is not configured, so the Nano Banana 2.1 "
            f"submit cannot be attributed; aborted before Flow acted. {candidates}"
        )
    if (
        expected_key in KNOWN_MODEL_KEYS
        or is_nano_banana_3_key(expected_key)
        or (disallowed_nano3_key is not None and expected_key == disallowed_nano3_key)
    ):
        return f"try-on guard: {expected_key} is another image model's key, not Nano Banana 2.1's"
    others = [
        key
        for key in tokens
        if key in KNOWN_MODEL_KEYS
        or is_nano_banana_3_key(key)
        or (disallowed_nano3_key is not None and key == disallowed_nano3_key)
    ]
    if expected_key not in tokens or others:
        return (
            f"try-on guard: the image submit body does not carry exactly the Nano Banana 2.1 key "
            f"{expected_key}; aborted before Flow acted. {candidates}"
        )
    return None


def nano_banana_3_body_problem(
    body: str,
    expected_key: str | None = None,
    *,
    disallowed_2_1_key: str | None = None,
    config_error: str | None = None,
) -> str | None:
    """Why a submit body is not proven to be Nano Banana 3, or ``None``."""
    tokens = enum_tokens(body)
    candidates = f"{CANDIDATES_MARKER}{','.join(tokens)}"
    if config_error is not None:
        return f"{config_error}. {candidates}"
    disallowed = set(KNOWN_MODEL_KEYS) | {NANO_BANANA_2_1_KEY}
    if disallowed_2_1_key:
        disallowed.add(disallowed_2_1_key)
    others = [key for key in tokens if key in disallowed]
    if expected_key is not None:
        if expected_key in disallowed:
            return f"try-on guard: {expected_key} is another image model's key, not Nano Banana 3's"
        extra_nb3 = [key for key in tokens if is_nano_banana_3_key(key) and key != expected_key]
        if expected_key not in tokens or others or extra_nb3:
            return (
                f"try-on guard: the image submit body does not carry exactly the Nano Banana 3 key "
                f"{expected_key}; aborted before Flow acted. {candidates}"
            )
        return None
    nb3_tokens = [token for token in tokens if is_nano_banana_3_key(token)]
    if len(nb3_tokens) != 1 or others:
        return (
            "try-on guard: the image submit body does not carry a single Nano Banana 3 key "
            f"({NANO_BANANA_3_WIRE_PREFIX}*); aborted before Flow acted. {candidates}"
        )
    return None


def quota_refusal_detail(rpcid: str, code: int | None, reasons: tuple[str, ...]) -> str | None:
    """The marked detail for a RESOURCE_EXHAUSTED image submit refusal, or ``None``."""
    if rpcid != IMAGE_SUBMIT_RPC or code != RESOURCE_EXHAUSTED:
        return None
    named = ", ".join(reasons[:4]) or "NO_REASON"
    return f"{QUOTA_EXHAUSTED_MARKER}: Flow refused the image submit with RESOURCE_EXHAUSTED ({named})"


def install() -> None:
    """Patch gflow's migrated composer in this process. Fails closed on any other gflow."""
    global _installed
    if _installed:
        return
    version = metadata.version("gflow-cli")
    if version != GFLOW_VERSION:
        raise RuntimeError(f"try-on model patches target gflow-cli {GFLOW_VERSION}, found {version}")
    from gflow_cli.config import get_settings

    flow_host = get_settings().flow_host
    if flow_host != REQUIRED_FLOW_HOST:
        raise RuntimeError(
            f"try-on model patches need GFLOW_CLI_FLOW_HOST={REQUIRED_FLOW_HOST}, found {flow_host}: "
            "another host could route to the labs driver, where nano2 is Nano Banana 2"
        )

    from gflow_cli.api.image import Model as ImageModel
    from gflow_cli.api.transports import batchexecute
    from gflow_cli.api.transports import migrated_composer as mc
    from gflow_cli.errors import UiSelectorDriftError, WireFormatError

    composer_cls = mc.MigratedComposer
    original_select_image_model = composer_cls._select_image_model
    original_apply_image_settings = composer_cls.apply_image_settings
    original_submit_refusal = mc._submit_refusal
    original_body_problem = mc._image_body_problem
    original_exit_agent_mode = composer_cls._exit_agent_mode
    original_ensure_editor = composer_cls.ensure_editor

    mc.IMAGE_MODEL_MENU_MATCHERS[ImageModel.GEM_PIX_2] = mc.ModelMenuMatcher(
        NANO_BANANA_3_LABEL, excludes=("Lite",)
    )
    mc.IMAGE_MODEL_MENU_MATCHERS[ImageModel.NARWHAL] = mc.ModelMenuMatcher(
        NANO_BANANA_2_1_LABEL, excludes=("Lite",)
    )

    async def _find_model_dropdown(page: Any, pane: Any) -> Any:
        dropdowns = pane.locator("button").filter(has=mc._ligature(page, "arrow_drop_down"))
        by_name = dropdowns.filter(has_text=MODEL_BUTTON_RE)
        if await by_name.count():
            return by_name.first
        return dropdowns.last

    async def select_image_model(self: Any, page: Any, pane: Any, model: Any) -> None:
        from gflow_cli.errors import ConfigurationError

        matcher = mc.IMAGE_MODEL_MENU_MATCHERS.get(model)
        if matcher is None:
            await original_select_image_model(self, page, pane, model)
            return
        button = await _find_model_dropdown(page, pane)
        try:
            await button.wait_for(state="visible", timeout=4000)
        except Exception:
            if not await button.count():
                raise UiSelectorDriftError(
                    detail="migrated host: image model picker is missing (host=migrated)"
                ) from None
        current = (await button.text_content() or "").strip()
        if not matcher.matches(current):
            await button.click(timeout=4000)
            items = page.locator(mc.MENU_ITEM)
            await items.first.wait_for(state="visible", timeout=5000)
            offered = [text.strip() for text in await items.all_text_contents()]
            hits = [index for index, text in enumerate(offered) if matcher.matches(text)]
            if len(hits) != 1:
                await page.keyboard.press("Escape")
                raise ConfigurationError(
                    detail=(
                        f"image model '{model.value}' matched {len(hits)} entries on the migrated "
                        f"host; offered: {', '.join(offered)}"
                    ),
                    remediation_hint="Choose one offered image model or omit --model.",
                )
            await items.nth(hits[0]).click(timeout=4000)
        shown_btn = await _find_model_dropdown(page, pane)
        shown = (await shown_btn.text_content() or "").strip()
        if not matcher.matches(shown):
            raise UiSelectorDriftError(
                detail=(
                    f"try-on guard: the image model picker shows {shown!r} after selecting "
                    f"{model.value}; refusing to generate with another model"
                ),
            )

    async def _select_aspect(composer: Any, page: Any, pane: Any, aspect: Any) -> None:
        lig = mc.IMAGE_ASPECT_LIGATURE[aspect]
        if await pane.locator(mc.RADIO).filter(has=mc._ligature(page, lig)).count():
            await composer._select(page, pane, axis="aspect", lig=lig)
            return
        ratio = ASPECT_TEXT_BY_VALUE.get(aspect.value)
        dropdowns = pane.locator("button").filter(has=mc._ligature(page, "arrow_drop_down"))
        aspect_btns = dropdowns.filter(has_text=ASPECT_BUTTON_RE)
        if not ratio or not await aspect_btns.count():
            await composer._select(page, pane, axis="aspect", lig=lig)
            return
        aspect_btn = aspect_btns.first
        ratio_re = re.compile(rf"(?<!\d){re.escape(ratio)}(?!\d)")
        current = (await aspect_btn.text_content() or "").strip()
        if ratio_re.search(current):
            return
        await aspect_btn.click(timeout=4000)
        items = page.locator(f"{mc.MENU_ITEM}, [role='menuitemradio'], [role='option']")
        await items.first.wait_for(state="visible", timeout=5000)
        offered = [text.strip() for text in await items.all_text_contents()]
        hits = [index for index, text in enumerate(offered) if ratio_re.search(text)]
        if len(hits) != 1:
            await page.keyboard.press("Escape")
            raise UiSelectorDriftError(
                detail=f"migrated host: aspect '{ratio}' matched {len(hits)} entries; offered: {', '.join(offered)}"
            )
        await items.nth(hits[0]).click(timeout=4000)
        shown = (await aspect_btns.first.text_content() or "").strip()
        if not ratio_re.search(shown):
            raise UiSelectorDriftError(
                detail=f"migrated host: aspect dropdown shows {shown!r} after selecting {ratio!r}"
            )

    async def apply_image_settings(self: Any, page: Any, request: Any) -> None:
        if hasattr(self, "_open_pane"):
            pane = await self._open_pane(page)
            try:
                await self._select(page, pane, axis="mode", lig="image")
                await self._select_image_model(page, pane, request.model)
                await _select_aspect(self, page, pane, request.aspect)
                await self._select(page, pane, axis="count", text=f"x{request.count}")
            except BaseException:
                await self._close_pane(page, strict=False)
                raise
            await self._close_pane(page, strict=True)
            return
        await original_apply_image_settings(self, page, request)

    def submit_refusal(text: str, rpcids: tuple[str, ...]) -> Any:
        refusal = original_submit_refusal(text, rpcids)
        if refusal is not None:
            return refusal
        for err in batchexecute.rpc_errors(text):
            if err.rpcid not in rpcids:
                continue
            detail = quota_refusal_detail(err.rpcid, err.code, err.reasons)
            if detail is not None:
                return WireFormatError(detail=detail, route=f"batchexecute:{err.rpcid}")
        return None

    def image_body_problem(body: str, reference_ids: tuple[str, ...], model: Any = None) -> str | None:
        if model is ImageModel.NARWHAL:
            problem = original_body_problem(body, reference_ids, None)
            if problem is not None:
                return problem
            return nano_banana_2_1_body_problem(
                body,
                configured_model_key(),
                disallowed_nano3_key=configured_nano3_model_key(),
            )
        if model is ImageModel.GEM_PIX_2:
            problem = original_body_problem(body, reference_ids, None)
            if problem is not None:
                return problem
            return nano_banana_3_body_problem(
                body,
                configured_nano3_model_key(),
                disallowed_2_1_key=configured_model_key(),
                config_error=nano_banana_3_config_problem(),
            )
        return original_body_problem(body, reference_ids, model)

    async def _dismiss_agent_panel(page: Any) -> bool:
        """Close Flow's expanded Agent panel. True when a close button was clicked.

        Scoped to ``flow-agent-panel`` on purpose: a bare ``aria-label='Close'`` or
        ``.header-action`` also matches Flow's image viewer, dialogs and cookie bar, and this runs
        on a page the shopper's run depends on.
        """
        close = page.locator("flow-agent-panel button").filter(has=mc._ligature(page, "close")).first
        try:
            if await close.count() and await close.is_visible():
                await close.click(timeout=2500)
                await page.wait_for_timeout(300)
                return True
        except Exception:
            # Best effort: the caller still reads the real state back (chip / settings trigger).
            return False
        return False

    async def _exit_agent_mode(cls: Any, page: Any) -> tuple[Any, Exception | None]:
        dismissed = await _dismiss_agent_panel(page)
        state, error = await original_exit_agent_mode(page)
        if state == "absent" and dismissed:
            # Closing the panel proves nothing about the composer. Only when the settings trigger
            # is back is "clicked" (gflow waits for it) honest; a trigger that stays hidden with no
            # chip is gflow's agent-only verdict (FlowAgentUiError), which "absent" keeps intact.
            try:
                await page.locator(mc.READY_ANCHOR).first.wait_for(
                    state="visible", timeout=PANEL_CLOSE_SETTLE_MS
                )
            except Exception:
                return state, error
            return "clicked", None
        return state, error

    async def _recover_early(self: Any, page: Any, deadline: float) -> None:
        """Leave agent mode as soon as Flow has rendered it, instead of after gflow's 30s gate.

        Acts only on what is observed: an open ``flow-agent-panel`` or a pressed chip while the
        settings trigger is not visible. A healthy composer (trigger visible) is never touched,
        and polling rather than one probe is what survives Angular mounting after ``goto``.
        """
        trigger = page.locator(mc.READY_ANCHOR).first
        while time.monotonic() < deadline:
            if await trigger.count() and await trigger.is_visible():
                return
            if await page.locator("flow-agent-panel").first.is_visible() or await self._agent_chip_pressed(page):
                await self._exit_agent_mode(page)
                return
            await page.wait_for_timeout(EARLY_RECOVERY_POLL_MS)

    async def ensure_editor(self: Any, page: Any, project_id: str, *, timeout_s: float = 30.0) -> None:
        target = mc.MIGRATED_PROJECT_URL.format(project_id=project_id)
        if not str(getattr(page, "url", "") or "").startswith(target):
            await page.goto(target, wait_until="domcontentloaded", timeout=45_000)
        started = time.monotonic()
        try:
            await self._dismiss_dialog(page)
            await self._dismiss_cookie_bar(page)
            await _recover_early(self, page, started + min(EARLY_RECOVERY_S, timeout_s / 2))
        except Exception:
            # Best effort only: gflow's own gate below still runs and reports the real state.
            pass
        # Same total budget as gflow's: the early window is spent out of it, never added to it.
        remaining = max(timeout_s - (time.monotonic() - started), 1.0)
        # Not wrapped: FlowAgentUiError, landing-page and drift errors reach the worker unchanged.
        await original_ensure_editor(self, page, project_id, timeout_s=remaining)

    composer_cls._select_image_model = select_image_model
    composer_cls.apply_image_settings = apply_image_settings
    composer_cls._exit_agent_mode = classmethod(_exit_agent_mode)
    composer_cls.ensure_editor = ensure_editor
    # Module globals on purpose: gflow's submit observers look them up at call time.
    mc._submit_refusal = submit_refusal
    mc._image_body_problem = image_body_problem
    _installed = True
