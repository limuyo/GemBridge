#!/usr/bin/env python3
"""Optional 1-command helper to add/remove a compact Task Effort Booster panel
inside GemBridge's existing /ui console without modifying any MCP core logic.

Usage:
  python extras/task-effort-booster/enable_in_ui.py          # enable in /ui
  python extras/task-effort-booster/enable_in_ui.py --remove # restore original
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
HTML_PATH = ROOT / "gateway" / "ui_assets" / "console.html"
PY_PATH = ROOT / "gateway" / "local_ui.py"

HTML_ANCHOR = '          <div class="mode-grid" role="radiogroup" id="ov-mode-group" aria-labelledby="mode-heading"></div>\n        </div>'
HTML_BLOCK = '''

        <!-- GEMBRIDGE_EFFORT_BOOSTER_START -->
        <div class="sec-group" id="ov-effort-booster-sec">
          <div class="panel">
            <div class="panel-row">
              <div class="row-meta">
                <div class="row-title">
                  <span>&#9889; Task 思考强度设置 (Gemini Web)</span>
                  <span class="pill mono">High / Medium / Low</span>
                </div>
                <p class="row-desc">在 Gemini 网页端 Task 模式中自定义思考强度（免油猴扩展 / 一键引导），原版 MCP 核心零侵入。</p>
              </div>
              <div class="row-ctrl">
                <a class="btn btn-xs" href="/ui/effort-booster" target="_blank" rel="noopener">设置引导 &rarr;</a>
              </div>
            </div>
          </div>
        </div>
        <!-- GEMBRIDGE_EFFORT_BOOSTER_END -->'''

PY_HANDLER_ANCHOR = '    async def handle_hub_oauth_callback('
PY_HANDLER_BLOCK = '''    # GEMBRIDGE_EFFORT_BOOSTER_HANDLER_START
    async def handle_ui_effort_booster(request: Request) -> Response:
        cls = ui_guard.classify_request(request)
        if cls is None:
            return Response(status_code=404)
        mode, _peer_str, _validated_host = cls
        if mode != "loopback" and ui_guard.get_valid_session(request) is None:
            return Response(status_code=401)
        page_path = Path(__file__).resolve().parent.parent / "extras" / "task-effort-booster" / "index.html"
        if not page_path.is_file():
            return Response("Task Effort Booster page not found.", status_code=404)
        return HTMLResponse(
            page_path.read_text(encoding="utf-8"),
            status_code=200,
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )
    # GEMBRIDGE_EFFORT_BOOSTER_HANDLER_END

'''

PY_ROUTE_ANCHOR = '        Route("/ui", handle_ui, methods=["GET"]),'
PY_ROUTE_LINE = '\n        Route("/ui/effort-booster", handle_ui_effort_booster, methods=["GET"]),  # GEMBRIDGE_EFFORT_BOOSTER_ROUTE'


def enable() -> None:
    html = HTML_PATH.read_text(encoding="utf-8")
    if "GEMBRIDGE_EFFORT_BOOSTER_START" not in html:
        assert HTML_ANCHOR in html, "Anchor not found in gateway/ui_assets/console.html"
        HTML_PATH.write_text(html.replace(HTML_ANCHOR, HTML_ANCHOR + HTML_BLOCK, 1), encoding="utf-8")

    py = PY_PATH.read_text(encoding="utf-8")
    if "GEMBRIDGE_EFFORT_BOOSTER_HANDLER_START" not in py:
        assert PY_HANDLER_ANCHOR in py, "Handler anchor not found in gateway/local_ui.py"
        py = py.replace(PY_HANDLER_ANCHOR, PY_HANDLER_BLOCK + PY_HANDLER_ANCHOR, 1)
    if "GEMBRIDGE_EFFORT_BOOSTER_ROUTE" not in py:
        assert PY_ROUTE_ANCHOR in py, "Route anchor not found in gateway/local_ui.py"
        py = py.replace(PY_ROUTE_ANCHOR, PY_ROUTE_ANCHOR + PY_ROUTE_LINE, 1)
    PY_PATH.write_text(py, encoding="utf-8")
    print("Enabled Task Effort Booster entry in GemBridge /ui console.")


def remove() -> None:
    html = HTML_PATH.read_text(encoding="utf-8")
    if HTML_BLOCK in html:
        HTML_PATH.write_text(html.replace(HTML_BLOCK, "", 1), encoding="utf-8")

    py = PY_PATH.read_text(encoding="utf-8")
    py = py.replace(PY_HANDLER_BLOCK, "", 1).replace(PY_ROUTE_LINE, "", 1)
    PY_PATH.write_text(py, encoding="utf-8")
    print("Removed Task Effort Booster entry from GemBridge /ui console.")


if __name__ == "__main__":
    if "--remove" in sys.argv:
        remove()
    else:
        enable()
