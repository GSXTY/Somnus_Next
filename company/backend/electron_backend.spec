"""Freeze the product's local service as a headless Electron child process.

Only runtime data travels with the executable: the pinned business-server
deployment, the respiratory detection plugin and the bundled skills. The web
frontend is not included — the DSH shell serves the UI, so the backend's own
static routes are unused here.
"""
from pathlib import Path
import platform
import sys

# The spec sits beside launcher.py, so the frozen root is its own directory.
ROOT = Path(SPECPATH)

datas = [
    (str(ROOT / 'server/deployment/business-server.json'), 'server/deployment'),
    (str(ROOT / 'server/deployment/business-server-v1.pem'), 'server/deployment'),
    (str(ROOT / 'plugins/respiratory/plugin.json'), 'plugins/respiratory'),
    (str(ROOT / 'plugins/respiratory/tools.py'), 'plugins/respiratory'),
    (str(ROOT / 'skills/project-handoff/SKILL.md'), 'skills/project-handoff'),
    (str(ROOT / 'skills/respiratory-waveform/SKILL.md'), 'skills/respiratory-waveform'),
]

analysis = Analysis(
    [str(ROOT / 'launcher.py')],
    pathex=[str(ROOT)],
    datas=datas,
    hiddenimports=[
        'plugins.respiratory.tools',
        'server.expert_runs',
        'server.feedback_excel_batches',
        'ai_assistant.feedback_excel_import',
        'openpyxl',
        'defusedxml.ElementTree',
        'sqlglot.dialects.sqlite',
        'sqlglot.dialects.mysql',
    ],
    excludes=['webview', 'matplotlib', 'scipy', 'IPython', 'pytest', 'torch', 'tkinter'],
)
exe = EXE(
    PYZ(analysis.pure), analysis.scripts,
    name='SomnusBackend', exclude_binaries=True, console=True, upx=False,
    target_arch=platform.machine() if sys.platform == 'darwin' else None,
)
bundle = COLLECT(exe, analysis.binaries, analysis.datas, name='SomnusBackend', upx=False)
