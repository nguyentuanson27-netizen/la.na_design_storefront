import asyncio
import glob
import importlib.util
import json
import os
import time
import unittest
from unittest.mock import patch

from flow_worker import gflow_models, gflow_prompt_guard
from flow_worker.policy import QUOTA_EXHAUSTED_MARKER, should_fallback_from_pro
from flow_worker.server import TRY_ON_PROMPT

PERSON_ID = "11111111-1111-4111-8111-111111111111"
GARMENT_ID = "22222222-2222-4222-8222-222222222222"
MISSING_ID = "77777777-7777-4777-8777-777777777777"
FLOW_MENU = ("Nano Banana Pro", "Nano Banana 2", "Nano Banana 2.1", "Nano Banana 2 Lite", "Nano Banana 3")

HAS_GFLOW = importlib.util.find_spec("gflow_cli") is not None
HAS_PLAYWRIGHT = importlib.util.find_spec("playwright") is not None
if os.environ.get("FLOW_REQUIRE_BROWSER_TESTS") and not (HAS_GFLOW and HAS_PLAYWRIGHT):
    raise RuntimeError("FLOW_REQUIRE_BROWSER_TESTS is set but gflow-cli or playwright is missing")


_SAVED_PATCHES = None


def setUpModule():
    global _SAVED_PATCHES
    if not HAS_GFLOW:
        return
    from gflow_cli.api.transports import migrated_composer as mc

    _SAVED_PATCHES = {
        "select_image_model": mc.MigratedComposer._select_image_model,
        "apply_image_settings": mc.MigratedComposer.apply_image_settings,
        "exit_agent_mode": mc.MigratedComposer._exit_agent_mode,
        "ensure_editor": mc.MigratedComposer.ensure_editor,
        "send_prompt": mc.MigratedComposer.send_prompt,
        "mention_by_name": mc.MigratedComposer._mention_by_name,
        "clear_composer": mc.MigratedComposer.clear_composer,
        "submit_refusal": mc._submit_refusal,
        "image_body_problem": mc._image_body_problem,
        "matchers": dict(mc.IMAGE_MODEL_MENU_MATCHERS),
    }


def tearDownModule():
    if not HAS_GFLOW or _SAVED_PATCHES is None:
        return
    from gflow_cli.api.transports import migrated_composer as mc

    mc.MigratedComposer._select_image_model = _SAVED_PATCHES["select_image_model"]
    mc.MigratedComposer.apply_image_settings = _SAVED_PATCHES["apply_image_settings"]
    mc.MigratedComposer._exit_agent_mode = _SAVED_PATCHES["exit_agent_mode"]
    mc.MigratedComposer.ensure_editor = _SAVED_PATCHES["ensure_editor"]
    mc.MigratedComposer.send_prompt = _SAVED_PATCHES["send_prompt"]
    mc.MigratedComposer._mention_by_name = _SAVED_PATCHES["mention_by_name"]
    mc.MigratedComposer.clear_composer = _SAVED_PATCHES["clear_composer"]
    mc._submit_refusal = _SAVED_PATCHES["submit_refusal"]
    mc._image_body_problem = _SAVED_PATCHES["image_body_problem"]
    mc.IMAGE_MODEL_MENU_MATCHERS.clear()
    mc.IMAGE_MODEL_MENU_MATCHERS.update(_SAVED_PATCHES["matchers"])
    gflow_models._installed = False
    gflow_prompt_guard._installed = False


def install_like_the_worker() -> None:
    """The worker's child env pins GFLOW_CLI_FLOW_HOST before gflow loads (server._gflow_env)."""
    from gflow_cli.config import reset_settings

    os.environ["GFLOW_CLI_FLOW_HOST"] = "flow.google.com"
    reset_settings()
    gflow_prompt_guard.install()
    gflow_models.install()


def submit_body(*model_keys: str) -> str:
    inner = json.dumps([[TRY_ON_PROMPT, [[[None, 1, PERSON_ID]], [[None, 1, GARMENT_ID]]]], *model_keys])
    return "f.req=" + json.dumps([[["ogiZ0b", inner, None, "generic"]]]) + "&at=token"


def refusal_reply(code: int, reason: str, rpcid: str = "ogiZ0b") -> str:
    status = [code, None, [["type.googleapis.com/google.rpc.ErrorInfo", [reason]]]]
    frame = json.dumps([["wrb.fr", rpcid, None, None, None, status, "generic"]])
    return f")]}}'\n\n{len(frame)}\n{frame}\n"


class ModelKeyAndQuotaDetailTest(unittest.TestCase):
    def test_nano_banana_2_1_is_proven_only_by_the_configured_key_alone(self):
        problem = gflow_models.nano_banana_2_1_body_problem
        key = "NANO_BANANA_2_1"
        self.assertIsNone(problem(submit_body(key), key))
        # Nano Banana 2's key, an unknown key, or a second model key are never 2.1.
        self.assertIsNotNone(problem(submit_body("NARWHAL"), key))
        self.assertIsNotNone(problem(submit_body("MYSTERY_MODEL"), key))
        self.assertIsNotNone(problem(submit_body(key, "GEM_PIX_2"), key))

    def test_unconfigured_key_fails_closed_and_lists_only_enum_tokens(self):
        detail = gflow_models.nano_banana_2_1_body_problem(submit_body("SOME_NEW_KEY"), None)
        self.assertIn("WIRE_MODEL_CANDIDATES=SOME_NEW_KEY", detail)
        for shopper_data in (PERSON_ID, GARMENT_ID, "first reference image", "token"):
            self.assertNotIn(shopper_data, detail)

    def test_configured_key_must_look_like_a_wire_enum(self):
        for value, expected in (
            ("NANO_BANANA_2_1", "NANO_BANANA_2_1"),
            ("", None),
            ("bad key", None),
            ("BELUGA_THINKING_MED", None),
            ("BELUGA_THINKING_LOW", None),
        ):
            with patch.dict(os.environ, {"FLOW_NANO_BANANA_2_1_MODEL_KEY": value}):
                self.assertEqual(gflow_models.configured_model_key(), expected)

    def test_another_models_key_is_never_accepted_as_nano_banana_2_1(self):
        for key in (*gflow_models.KNOWN_MODEL_KEYS, "BELUGA_THINKING_MED", "BELUGA_THINKING_HIGH"):
            with self.subTest(key=key):
                with patch.dict(os.environ, {"FLOW_NANO_BANANA_2_1_MODEL_KEY": key}):
                    self.assertIsNone(gflow_models.configured_model_key())
                # Even if it reached the check directly, a submit carrying that key is refused.
                self.assertIsNotNone(gflow_models.nano_banana_2_1_body_problem(submit_body(key), key))

    def test_any_resource_exhausted_image_submit_falls_back(self):
        for reasons in ((), ("PUBLIC_ERROR_QUOTA",), ("PUBLIC_ERROR_PER_MINUTE_LIMIT",), ("PUBLIC_ERROR_DAILY_QUOTA",)):
            with self.subTest(reasons=reasons):
                detail = gflow_models.quota_refusal_detail("ogiZ0b", 8, reasons)
                self.assertIn(QUOTA_EXHAUSTED_MARKER, detail)
                self.assertTrue(should_fallback_from_pro(7, detail))
        self.assertIsNone(gflow_models.quota_refusal_detail("ogiZ0b", 7, ("PUBLIC_ERROR_UNUSUAL_ACTIVITY",)))
        self.assertIsNone(gflow_models.quota_refusal_detail("MZZa6b", 8, ()))

    def test_nano_banana_3_wire_key_accepts_beluga_thinking_and_rejects_others(self):
        problem = gflow_models.nano_banana_3_body_problem
        self.assertIsNone(problem(submit_body("BELUGA_THINKING_MED")))
        self.assertIsNone(problem(submit_body("BELUGA_THINKING_LOW")))
        self.assertIsNotNone(problem(submit_body("BELUGA")))
        self.assertIsNotNone(problem(submit_body("GEM_PIX_2")))
        self.assertIsNotNone(problem(submit_body("BELUGA_THINKING_MED", "BELUGA")))
        self.assertIsNotNone(problem(submit_body("BELUGA_THINKING_MED", "BELUGA_THINKING_LOW")))
        self.assertIsNotNone(
            problem(submit_body("BELUGA_THINKING_MED", "CUSTOM_2_1"), disallowed_2_1_key="CUSTOM_2_1")
        )
        self.assertIsNotNone(problem(submit_body("CUSTOM_2_1"), disallowed_2_1_key="CUSTOM_2_1"))
        self.assertIsNone(problem(submit_body("CUSTOM_NB3_KEY"), "CUSTOM_NB3_KEY"))
        self.assertIsNotNone(problem(submit_body("BELUGA_THINKING_MED"), "CUSTOM_NB3_KEY"))
        self.assertIsNotNone(problem(submit_body("CUSTOM_NB3_KEY", "BELUGA_THINKING_MED"), "CUSTOM_NB3_KEY"))
        # 2.1 guard also rejects Nano 3 wire keys and mixed bodies.
        p21 = gflow_models.nano_banana_2_1_body_problem
        self.assertIsNotNone(p21(submit_body("BELUGA_THINKING_MED"), "BELUGA_THINKING_MED"))
        self.assertIsNotNone(p21(submit_body("NANO_BANANA_2_1", "BELUGA_THINKING_MED"), "NANO_BANANA_2_1"))
        self.assertIsNotNone(
            p21(submit_body("NANO_BANANA_2_1", "CUSTOM_NB3_KEY"), "NANO_BANANA_2_1", disallowed_nano3_key="CUSTOM_NB3_KEY")
        )
        # Invalid FLOW_NANO_BANANA_3_MODEL_KEY config fails closed rather than accepting defaults.
        for bad in ("bad key", "GEM_PIX_2", "BELUGA", "NANO_BANANA_2_1"):
            with patch.dict(
                os.environ,
                {"FLOW_NANO_BANANA_2_1_MODEL_KEY": "NANO_BANANA_2_1", "FLOW_NANO_BANANA_3_MODEL_KEY": bad},
            ):
                self.assertIsNone(gflow_models.configured_nano3_model_key())
                self.assertIsNotNone(gflow_models.nano_banana_3_config_problem())


@unittest.skipUnless(HAS_GFLOW, "needs gflow-cli 0.82.1")
class GflowModelPatchTest(unittest.TestCase):
    """Real gflow-cli 0.82.1 functions with the launcher's patches installed."""

    @classmethod
    def setUpClass(cls):
        install_like_the_worker()

    def test_patches_refuse_to_load_unless_gflow_is_pinned_to_flow_google_com(self):
        from gflow_cli.config import reset_settings

        for host in ("auto", "labs.google"):
            with (
                self.subTest(host=host),
                patch.object(gflow_models, "_installed", False),
                patch.dict(os.environ, {"GFLOW_CLI_FLOW_HOST": host}),
            ):
                reset_settings()
                with self.assertRaisesRegex(RuntimeError, "GFLOW_CLI_FLOW_HOST=flow.google.com"):
                    gflow_models.install()
        reset_settings()

    def test_pinned_host_never_routes_any_page_to_the_labs_driver(self):
        from gflow_cli.api.transports._common import migrated_route

        for url in ("https://labs.google/fx/tools/flow/project/x", "about:blank", "", "https://flow.google.com/"):
            for prefer in (False, True):
                with self.subTest(url=url, prefer=prefer):
                    self.assertEqual(migrated_route(url, "flow.google.com", prefer_migrated=prefer), "migrated")

    def test_nano2_matches_exactly_the_nano_banana_2_1_menu_entry(self):
        from gflow_cli.api.image import Model
        from gflow_cli.api.transports import migrated_composer as mc

        unpatched = mc.ModelMenuMatcher("Nano Banana 2", excludes=("Lite",))
        self.assertEqual([e for e in FLOW_MENU if unpatched.matches(e)], ["Nano Banana 2", "Nano Banana 2.1"])
        matcher = mc.IMAGE_MODEL_MENU_MATCHERS[Model.NARWHAL]
        self.assertEqual([e for e in FLOW_MENU if matcher.matches(e)], ["Nano Banana 2.1"])
        self.assertFalse(matcher.matches("Nano Banana 2.1 Lite"))
        nano3_matcher = mc.IMAGE_MODEL_MENU_MATCHERS[Model.GEM_PIX_2]
        self.assertEqual([e for e in FLOW_MENU if nano3_matcher.matches(e)], ["Nano Banana 3"])
        self.assertTrue(nano3_matcher.matches("🍌 Nano Banana 3"))

    def test_resource_exhausted_submit_reply_becomes_a_marked_non_retried_error(self):
        from gflow_cli.api.transports import migrated_composer as mc
        from gflow_cli.errors import RateLimitError, WafRejectionError, WireFormatError

        refusal = mc._submit_refusal(refusal_reply(8, "PUBLIC_ERROR_DAILY_IMAGE_QUOTA"), ("ogiZ0b",))
        self.assertIsInstance(refusal, WireFormatError)
        self.assertNotIsInstance(refusal, RateLimitError)
        self.assertIn(QUOTA_EXHAUSTED_MARKER, refusal.detail)
        self.assertTrue(should_fallback_from_pro(7, refusal.detail))

        undifferentiated = mc._submit_refusal(refusal_reply(8, "PUBLIC_ERROR_IMAGE_QUOTA"), ("ogiZ0b",))
        self.assertTrue(should_fallback_from_pro(7, undifferentiated.detail))

        unusual = mc._submit_refusal(refusal_reply(7, "PUBLIC_ERROR_UNUSUAL_ACTIVITY"), ("ogiZ0b",))
        self.assertIsInstance(unusual, WafRejectionError)
        self.assertIsNone(mc._submit_refusal(refusal_reply(8, "X", rpcid="MZZa6b"), ("ogiZ0b",)))

    def test_nano_banana_2_1_submit_needs_the_configured_key_at_the_wire(self):
        from gflow_cli.api.image import Model
        from gflow_cli.api.transports import migrated_composer as mc

        refs = (PERSON_ID, GARMENT_ID)
        with (
            patch.object(gflow_prompt_guard, "_expected_prompt", TRY_ON_PROMPT),
            patch.dict(os.environ, {"FLOW_NANO_BANANA_2_1_MODEL_KEY": "NANO_BANANA_2_1"}),
        ):
            self.assertIsNone(mc._image_body_problem(submit_body("NANO_BANANA_2_1"), refs, Model.NARWHAL))
            self.assertIsNotNone(mc._image_body_problem(submit_body("NARWHAL"), refs, Model.NARWHAL))
            self.assertIsNotNone(mc._image_body_problem(submit_body("GEM_PIX_2"), refs, Model.NARWHAL))
            # Nano Banana 3 uses BELUGA_THINKING_* and rejects legacy/2.1 keys.
            self.assertIsNone(mc._image_body_problem(submit_body("BELUGA_THINKING_MED"), refs, Model.GEM_PIX_2))
            self.assertIsNone(mc._image_body_problem(submit_body("BELUGA_THINKING_LOW"), refs, Model.GEM_PIX_2))
            self.assertIsNotNone(mc._image_body_problem(submit_body("GEM_PIX_2"), refs, Model.GEM_PIX_2))
            self.assertIsNotNone(mc._image_body_problem(submit_body("BELUGA"), refs, Model.GEM_PIX_2))
            self.assertIsNotNone(mc._image_body_problem(submit_body("NARWHAL"), refs, Model.GEM_PIX_2))
            # References and prompt are still required.
            self.assertIsNotNone(mc._image_body_problem(submit_body("NANO_BANANA_2_1"), (PERSON_ID, MISSING_ID), Model.NARWHAL))
        with (
            patch.object(gflow_prompt_guard, "_expected_prompt", TRY_ON_PROMPT),
            patch.dict(os.environ, {"FLOW_NANO_BANANA_2_1_MODEL_KEY": ""}),
        ):
            self.assertIn(
                "WIRE_MODEL_CANDIDATES=NANO_BANANA_2_1",
                mc._image_body_problem(submit_body("NANO_BANANA_2_1"), refs, Model.NARWHAL),
            )
        for key in gflow_models.KNOWN_MODEL_KEYS:
            with (
                self.subTest(configured=key),
                patch.object(gflow_prompt_guard, "_expected_prompt", TRY_ON_PROMPT),
                patch.dict(os.environ, {"FLOW_NANO_BANANA_2_1_MODEL_KEY": key}),
            ):
                self.assertIsNotNone(mc._image_body_problem(submit_body(key), refs, Model.NARWHAL))

    def test_cross_model_mixed_keys_and_invalid_config_fail_closed_through_mc(self):
        from gflow_cli.api.image import Model
        from gflow_cli.api.transports import migrated_composer as mc

        refs = (PERSON_ID, GARMENT_ID)
        with (
            patch.object(gflow_prompt_guard, "_expected_prompt", TRY_ON_PROMPT),
            patch.dict(
                os.environ,
                {"FLOW_NANO_BANANA_2_1_MODEL_KEY": "NANO_BANANA_2_1", "FLOW_NANO_BANANA_3_MODEL_KEY": ""},
            ),
        ):
            # Cross-model rejection in both directions.
            self.assertIsNotNone(mc._image_body_problem(submit_body("BELUGA_THINKING_MED"), refs, Model.NARWHAL))
            self.assertIsNotNone(mc._image_body_problem(submit_body("NANO_BANANA_2_1"), refs, Model.GEM_PIX_2))
            # Mixed / ambiguous bodies carrying keys from both models.
            self.assertIsNotNone(
                mc._image_body_problem(submit_body("NANO_BANANA_2_1", "BELUGA_THINKING_MED"), refs, Model.NARWHAL)
            )
            self.assertIsNotNone(
                mc._image_body_problem(submit_body("BELUGA_THINKING_MED", "NANO_BANANA_2_1"), refs, Model.GEM_PIX_2)
            )
            self.assertIsNotNone(
                mc._image_body_problem(submit_body("BELUGA_THINKING_MED", "BELUGA"), refs, Model.GEM_PIX_2)
            )
            # Reference and prompt guards still fail closed for Nano Banana 3.
            self.assertIsNotNone(
                mc._image_body_problem(submit_body("BELUGA_THINKING_MED"), (PERSON_ID, MISSING_ID), Model.GEM_PIX_2)
            )
            empty_prompt = "f.req=" + json.dumps([[["ogiZ0b", json.dumps([["", [[[None, 1, PERSON_ID]], [[None, 1, GARMENT_ID]]]], "BELUGA_THINKING_MED"]), None, "generic"]]]) + "&at=token"
            self.assertIsNotNone(mc._image_body_problem(empty_prompt, refs, Model.GEM_PIX_2))

        # Invalid Nano Banana 3 override fails closed even if body has BELUGA_THINKING_MED.
        for bad_override in ("bad key", "GEM_PIX_2", "BELUGA", "NANO_BANANA_2_1"):
            with (
                self.subTest(bad_override=bad_override),
                patch.object(gflow_prompt_guard, "_expected_prompt", TRY_ON_PROMPT),
                patch.dict(
                    os.environ,
                    {"FLOW_NANO_BANANA_2_1_MODEL_KEY": "NANO_BANANA_2_1", "FLOW_NANO_BANANA_3_MODEL_KEY": bad_override},
                ),
            ):
                self.assertIsNotNone(mc._image_body_problem(submit_body("BELUGA_THINKING_MED"), refs, Model.GEM_PIX_2))

        # Valid explicit Nano Banana 3 override rejects other models and mixed bodies.
        with (
            patch.object(gflow_prompt_guard, "_expected_prompt", TRY_ON_PROMPT),
            patch.dict(
                os.environ,
                {"FLOW_NANO_BANANA_2_1_MODEL_KEY": "NANO_BANANA_2_1", "FLOW_NANO_BANANA_3_MODEL_KEY": "CUSTOM_NB3_KEY"},
            ),
        ):
            self.assertIsNone(mc._image_body_problem(submit_body("CUSTOM_NB3_KEY"), refs, Model.GEM_PIX_2))
            self.assertIsNotNone(mc._image_body_problem(submit_body("BELUGA_THINKING_MED"), refs, Model.GEM_PIX_2))
            self.assertIsNotNone(
                mc._image_body_problem(submit_body("NANO_BANANA_2_1", "CUSTOM_NB3_KEY"), refs, Model.NARWHAL)
            )


MODEL_PICKER = """<!doctype html><html><body>
<div id="pane"><button id="model"><span id="label">Nano Banana Pro</span><mat-icon>arrow_drop_down</mat-icon></button></div>
<div id="menu" hidden></div>
<script>
const sticky = %s;
const menu = document.getElementById("menu");
for (const name of %s) {
  const item = document.createElement("button");
  item.setAttribute("role", "menuitem");
  item.textContent = name;
  item.onclick = () => { if (!sticky) document.getElementById("label").textContent = name; menu.hidden = true; };
  menu.appendChild(item);
}
document.getElementById("model").onclick = () => { menu.hidden = false; };
</script></body></html>"""


def _browser_executable():
    candidates = [os.environ.get("FLOW_TEST_CHROME", "")]
    candidates += sorted(glob.glob("/opt/pw-browsers/chromium-*/chrome-linux/chrome"))
    candidates.append("/opt/google/chrome/chrome")
    return next((path for path in candidates if path and os.access(path, os.X_OK)), None)


@unittest.skipUnless(HAS_GFLOW and HAS_PLAYWRIGHT, "needs gflow-cli 0.82.1 and playwright")
class NanoBanana21PickerTest(unittest.TestCase):
    """gflow's real _select_image_model against Flow's menu with both Nano Banana 2 entries."""

    @classmethod
    def setUpClass(cls):
        cls.browser_path = _browser_executable()
        if cls.browser_path is None:
            if os.environ.get("FLOW_REQUIRE_BROWSER_TESTS"):
                raise RuntimeError("FLOW_REQUIRE_BROWSER_TESTS is set but no browser was found")
            raise unittest.SkipTest("needs a Chromium/Chrome binary")
        install_like_the_worker()

    def select(self, *, sticky: bool):
        from gflow_cli.api.image import Model
        from gflow_cli.api.transports import migrated_composer as mc
        from playwright.async_api import async_playwright

        async def scenario():
            async with async_playwright() as playwright:
                browser = await playwright.chromium.launch(executable_path=self.browser_path, args=["--no-sandbox"])
                try:
                    page = await browser.new_page()
                    await page.set_content(MODEL_PICKER % ("true" if sticky else "false", json.dumps(FLOW_MENU)))
                    try:
                        await mc.MigratedComposer()._select_image_model(page, page.locator("#pane"), Model.NARWHAL)
                    except Exception as error:  # noqa: BLE001 - asserted by the caller
                        return None, error
                    return await page.locator("#label").text_content(), None
                finally:
                    await browser.close()

        return asyncio.run(scenario())

    def test_fallback_selects_nano_banana_2_1(self):
        label, error = self.select(sticky=False)
        self.assertIsNone(error)
        self.assertEqual(label, "Nano Banana 2.1")

    def test_a_picker_that_does_not_show_2_1_after_the_click_fails_the_run(self):
        from gflow_cli.errors import UiSelectorDriftError

        label, error = self.select(sticky=True)
        self.assertIsNone(label)
        self.assertIsInstance(error, UiSelectorDriftError)
        self.assertIn("refusing to generate with another model", str(error))

    def test_two_dropdown_pane_picks_nano_banana_3_without_touching_aspect_dropdown(self):
        from gflow_cli.api.image import Model
        from gflow_cli.api.transports import migrated_composer as mc
        from playwright.async_api import async_playwright

        html = """<!doctype html><html><body>
        <div id="pane">
          <button id="aspect">3:4<mat-icon>arrow_drop_down</mat-icon></button>
          <button id="model"><span id="label">🍌 Nano Banana 2.1</span><mat-icon>arrow_drop_down</mat-icon></button>
        </div>
        <div id="menu" hidden></div>
        <script>
        const menu = document.getElementById("menu");
        for (const name of ["🍌 Nano Banana 2 Lite", "🍌 Nano Banana 2.1", "🍌 Nano Banana 3"]) {
          const item = document.createElement("button");
          item.setAttribute("role", "menuitem");
          item.textContent = name;
          item.onclick = () => { document.getElementById("label").textContent = name; menu.hidden = true; };
          menu.appendChild(item);
        }
        document.getElementById("aspect").onclick = () => { throw new Error("clicked aspect"); };
        document.getElementById("model").onclick = () => { menu.hidden = false; };
        </script></body></html>"""

        async def scenario():
            async with async_playwright() as playwright:
                browser = await playwright.chromium.launch(executable_path=self.browser_path, args=["--no-sandbox"])
                try:
                    page = await browser.new_page()
                    await page.set_content(html)
                    await mc.MigratedComposer()._select_image_model(page, page.locator("#pane"), Model.GEM_PIX_2)
                    return await page.locator("#label").text_content()
                finally:
                    await browser.close()

        self.assertEqual(asyncio.run(scenario()), "🍌 Nano Banana 3")

    def test_aspect_dropdown_selects_9_16_and_count_x1(self):
        from gflow_cli.api.image import Aspect, GenerateImageRequest, Model
        from gflow_cli.api.transports import migrated_composer as mc
        from playwright.async_api import async_playwright

        html = """<!doctype html><html><body>
        <button class="settings-trigger-button">Settings</button>
        <div role="dialog" id="pane">
          <div role="radiogroup">
            <button role="radio" aria-checked="true"><mat-icon>image</mat-icon>Hình ảnh</button>
            <button role="radio" aria-checked="false"><mat-icon>videocam</mat-icon>Video</button>
            <button id="aspect"><span id="aspect-label">3:4</span><mat-icon>arrow_drop_down</mat-icon></button>
            <button id="model"><span id="label">🍌 Nano Banana 3</span><mat-icon>arrow_drop_down</mat-icon></button>
            <button id="count-1" role="radio" aria-checked="false">x1</button>
            <button id="count-2" role="radio" aria-checked="true">x2</button>
          </div>
        </div>
        <div id="menu" hidden></div>
        <script>
        const menu = document.getElementById("menu");
        document.getElementById("aspect").onclick = () => {
          menu.innerHTML = "";
          for (const ratio of ["3:4 Chân dung", "9:16 Tin bài"]) {
            const item = document.createElement("button");
            item.setAttribute("role", "menuitemradio");
            item.textContent = ratio;
            item.onclick = () => { document.getElementById("aspect-label").textContent = ratio.split(" ")[0]; menu.hidden = true; };
            menu.appendChild(item);
          }
          menu.hidden = false;
        };
        for (const btn of [document.getElementById("count-1"), document.getElementById("count-2")]) {
          btn.onclick = () => {
            document.getElementById("count-1").setAttribute("aria-checked", btn.id === "count-1" ? "true" : "false");
            document.getElementById("count-2").setAttribute("aria-checked", btn.id === "count-2" ? "true" : "false");
          };
        }
        </script></body></html>"""

        async def scenario():
            async with async_playwright() as playwright:
                browser = await playwright.chromium.launch(executable_path=self.browser_path, args=["--no-sandbox"])
                try:
                    page = await browser.new_page()
                    await page.set_content(html)
                    comp = mc.MigratedComposer()
                    comp._open_pane = lambda _p: asyncio.sleep(0, result=page.locator("#pane"))
                    comp._close_pane = lambda _p, **_k: asyncio.sleep(0)
                    req = GenerateImageRequest(prompt="test", model=Model.GEM_PIX_2, aspect=Aspect.from_cli("9:16"), count=1)
                    await comp.apply_image_settings(page, req)
                    return (
                        await page.locator("#aspect-label").text_content(),
                        await page.locator("#label").text_content(),
                        await page.locator("#count-1").get_attribute("aria-checked"),
                        await page.locator("#count-2").get_attribute("aria-checked"),
                    )
                finally:
                    await browser.close()

        self.assertEqual(asyncio.run(scenario()), ("9:16", "🍌 Nano Banana 3", "true", "false"))


@unittest.skipUnless(HAS_GFLOW and HAS_PLAYWRIGHT, "needs gflow-cli 0.82.1 and playwright")
class AgentPanelDismissalTest(unittest.TestCase):
    """gflow's real _exit_agent_mode, patched to close Flow's Agent panel first."""

    PANEL = """<flow-agent-panel>
      <button id="panel-close"><mat-icon>close</mat-icon></button>
    </flow-agent-panel>"""
    # Flow's own image viewer / dialogs also carry a close icon; the patch must never touch them.
    VIEWER = """<div class="viewer"><button id="viewer-close" aria-label="Close"><mat-icon>close</mat-icon></button></div>"""
    TRIGGER = """<button class="settings-trigger-button" hidden></button>"""

    @classmethod
    def setUpClass(cls):
        cls.browser_path = _browser_executable()
        if cls.browser_path is None:
            if os.environ.get("FLOW_REQUIRE_BROWSER_TESTS"):
                raise RuntimeError("FLOW_REQUIRE_BROWSER_TESTS is set but no browser was found")
            raise unittest.SkipTest("needs a Chromium/Chrome binary")
        install_like_the_worker()

    def run_exit(self, body: str, script: str = ""):
        from gflow_cli.api.transports import migrated_composer as mc
        from playwright.async_api import async_playwright

        html = f"<!doctype html><html><body>{body}<script>{script}</script></body></html>"

        async def scenario():
            async with async_playwright() as playwright:
                browser = await playwright.chromium.launch(executable_path=self.browser_path, args=["--no-sandbox"])
                try:
                    page = await browser.new_page()
                    await page.set_content(html)
                    state, err = await mc.MigratedComposer._exit_agent_mode(page)
                    return {
                        "state": state,
                        "err": err,
                        "panel": await page.locator("flow-agent-panel").count(),
                        "viewer": await page.locator("#viewer-close").count(),
                        "pressed": await page.locator("button.agent-mode-chip[aria-pressed='true']").count(),
                        "trigger": await page.locator(".settings-trigger-button").is_visible(),
                    }
                finally:
                    await browser.close()

        return asyncio.run(scenario())

    CLOSE_PANEL = "document.getElementById('panel-close').onclick = () => document.querySelector('flow-agent-panel').remove();"
    UNPRESS_CHIP = (
        "const chip = document.querySelector('button.agent-mode-chip');"
        "chip.onclick = () => { chip.setAttribute('aria-pressed', 'false');"
        " document.querySelector('.settings-trigger-button').removeAttribute('hidden'); };"
    )

    def test_closes_the_panel_and_turns_a_pressed_chip_off(self):
        chip = '<button class="agent-mode-chip" aria-pressed="true">Tác nhân</button>'
        result = self.run_exit(self.PANEL + chip + self.TRIGGER, self.CLOSE_PANEL + self.UNPRESS_CHIP)
        self.assertIsNone(result["err"])
        self.assertEqual(result["state"], "clicked")
        self.assertEqual(result["panel"], 0)
        self.assertEqual(result["pressed"], 0)
        self.assertTrue(result["trigger"])

    def test_a_closed_panel_alone_is_not_reported_as_an_agent_only_account(self):
        # No chip in the page: gflow's own answer would be "absent", which it raises as
        # FlowAgentUiError (exit 25). Closing the panel was the fix, so gflow must wait for the trigger.
        reveal = "document.getElementById('panel-close').onclick = () => {"
        reveal += " document.querySelector('flow-agent-panel').remove();"
        reveal += " document.querySelector('.settings-trigger-button').removeAttribute('hidden'); };"
        result = self.run_exit(self.PANEL + self.TRIGGER, reveal)
        self.assertIsNone(result["err"])
        self.assertEqual(result["state"], "clicked")
        self.assertEqual(result["panel"], 0)
        self.assertTrue(result["trigger"])

    def test_without_an_agent_panel_nothing_is_clicked_and_the_state_is_gflows_own(self):
        result = self.run_exit(self.VIEWER + self.TRIGGER)
        self.assertEqual(result["state"], "absent")
        self.assertEqual(result["viewer"], 1)

    def test_an_unrelated_close_button_is_left_alone_when_the_panel_is_open(self):
        chip = '<button class="agent-mode-chip" aria-pressed="true">Tác nhân</button>'
        result = self.run_exit(self.VIEWER + self.PANEL + chip + self.TRIGGER, self.CLOSE_PANEL + self.UNPRESS_CHIP)
        self.assertEqual(result["state"], "clicked")
        self.assertEqual(result["viewer"], 1)

    def test_a_closed_panel_with_the_trigger_still_hidden_keeps_gflows_absent_verdict(self):
        # Closing the panel does not prove a classic composer exists: no chip + hidden trigger is
        # gflow's agent-only signature, so it must not be turned into "clicked".
        close_only = "document.getElementById('panel-close').onclick = () => document.querySelector('flow-agent-panel').remove();"
        result = self.run_exit(self.PANEL + self.TRIGGER, close_only)
        self.assertEqual(result["state"], "absent")
        self.assertFalse(result["trigger"])

    # --- through gflow's real ensure_editor ---------------------------------------------------

    PROJECT = "33333333-3333-4333-8333-333333333333"
    CHIP = '<button class="agent-mode-chip" aria-pressed="false">Tác nhân</button>'

    def run_editor(self, body: str, script: str = "", *, timeout_s: float = 30.0):
        from gflow_cli.api.transports import migrated_composer as mc
        from playwright.async_api import async_playwright

        html = f"<!doctype html><html><body>{body}<script>{script}</script></body></html>"

        async def scenario():
            async with async_playwright() as playwright:
                browser = await playwright.chromium.launch(executable_path=self.browser_path, args=["--no-sandbox"])
                try:
                    page = await browser.new_page()
                    await page.route(
                        "https://flow.google.com/**",
                        lambda route: route.fulfill(status=200, content_type="text/html", body=html),
                    )
                    started = time.monotonic()
                    error = None
                    try:
                        await mc.MigratedComposer().ensure_editor(page, self.PROJECT, timeout_s=timeout_s)
                    except Exception as exc:  # the typed error is the assertion
                        error = exc
                    return {
                        "error": error,
                        "elapsed": time.monotonic() - started,
                        "viewer": await page.locator("#viewer-close").count(),
                        "panel": await page.locator("flow-agent-panel").count(),
                    }
                finally:
                    await browser.close()

        return asyncio.run(scenario())

    def test_ensure_editor_leaves_a_late_rendered_agent_panel_long_before_the_readiness_timeout(self):
        # The panel mounts 1.5s after load (Angular hydration), hides the trigger, and closing it
        # brings the trigger back. gflow alone would sit out the whole 30s gate first.
        mount = (
            "setTimeout(() => {"
            " document.body.insertAdjacentHTML('afterbegin',"
            " '<flow-agent-panel><button id=\"panel-close\"><mat-icon>close</mat-icon></button></flow-agent-panel>');"
            " document.getElementById('panel-close').onclick = () => {"
            "  document.querySelector('flow-agent-panel').remove();"
            "  document.querySelector('.settings-trigger-button').removeAttribute('hidden'); };"
            "}, 1500);"
        )
        result = self.run_editor(self.VIEWER + self.TRIGGER, mount, timeout_s=30.0)
        self.assertIsNone(result["error"])
        self.assertLess(result["elapsed"], 10.0)
        self.assertEqual(result["panel"], 0)
        self.assertEqual(result["viewer"], 1)

    def test_ensure_editor_turns_a_pressed_chip_off_without_waiting_out_the_gate(self):
        chip = '<button class="agent-mode-chip" aria-pressed="true">Tác nhân</button>'
        result = self.run_editor(chip + self.TRIGGER, self.UNPRESS_CHIP, timeout_s=30.0)
        self.assertIsNone(result["error"])
        self.assertLess(result["elapsed"], 10.0)

    def test_ensure_editor_touches_nothing_on_a_healthy_composer(self):
        trigger = '<button class="settings-trigger-button"></button>'
        result = self.run_editor(self.VIEWER + self.CHIP + trigger)
        self.assertIsNone(result["error"])
        self.assertLess(result["elapsed"], 3.0)
        self.assertEqual(result["viewer"], 1)

    def test_ensure_editor_keeps_the_typed_agent_only_error_when_closing_the_panel_does_not_help(self):
        from gflow_cli.errors import FlowAgentUiError

        close_only = "document.getElementById('panel-close').onclick = () => document.querySelector('flow-agent-panel').remove();"
        result = self.run_editor(self.PANEL + self.TRIGGER, close_only, timeout_s=6.0)
        self.assertIsInstance(result["error"], FlowAgentUiError)
        self.assertFalse(result["error"].retryable)
        self.assertEqual(result["panel"], 0)


if __name__ == "__main__":
    unittest.main()
