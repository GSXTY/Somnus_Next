"""Standalone host for the product backend during development.

Runs the same ASGI application the packaged desktop starts, on a loopback port.
The desktop shell proxies `/api/*` to this process, so the browser plugins keep
using same-origin relative URLs.

The backend admits "native desktop" calls only when they carry a per-launch
secret in `x-data-agent-native` (see `ai_assistant/project_access.py`). The
packaged shell generates it and keeps it in memory; here it comes from the
environment so the proxy plugin can forward the same value.

Environment:
  SOMNUS_DATA_DIR        data directory (defaults to the module's own default)
  SOMNUS_PORT            loopback port (default 8765)
  SOMNUS_HOST            bind address (default 127.0.0.1)
  SOMNUS_NATIVE_TOKEN    64-char hex secret; generated when absent
"""
import os
import secrets

# `shared` is the mode the packaged Windows desktop uses. The native-desktop
# checks in project_access.py reject any other mode, but that mode also turns on
# the account login gate, which needs the company business server. Default to the
# isolated mode so the data tools run without an account; set
# SOMNUS_SESSION_MODE=shared together with SOMNUS_MANAGED_DESKTOP=1 to exercise
# the account-bound features.
os.environ.setdefault("AI_AGENT_SESSION_MODE", os.environ.get("SOMNUS_SESSION_MODE", "isolated"))

# DesktopAccess pops this variable in its constructor, so it must be present
# before the application module is imported.
os.environ["RESPIRATORY_VIEWER_PROJECT_TOKEN"] = (
    os.environ.get("SOMNUS_NATIVE_TOKEN") or secrets.token_hex(32)
)

import uvicorn  # noqa: E402

from server.app import create_app  # noqa: E402

app = create_app(
    data_dir=os.environ.get("SOMNUS_DATA_DIR") or None,
    managed_desktop=os.environ.get("SOMNUS_MANAGED_DESKTOP") == "1",
)

if __name__ == "__main__":
    uvicorn.run(
        app,
        host=os.environ.get("SOMNUS_HOST", "127.0.0.1"),
        port=int(os.environ.get("SOMNUS_PORT", "8765")),
        log_level="info",
    )
