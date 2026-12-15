"""Run the external Detector V31 CLI and expose its published report.

设计要点：
  - Somnus 不自带这套算法；用子进程调用 Detector 自己的 ``run_cli.py``，行为与它在
    命令行里跑完全一致（"现在检测都用 detector"）。
  - 每个任务在 ``<data>/expert-runs/<run_id>/`` 下工作：CSV 写进去，Detector 的
    审核目录也生成在里面，便于整体归档或删除。
  - Detector 的产物是 ``published_<stamp>/comparison.html`` 加若干 CSV/JSON；
    这里只负责找到它、把日志尾部回给界面、按文件名提供下载。
  - 不改 Detector 目录、不读它的 api_key.txt；密钥由 Detector 自己的规则决定。
"""
from __future__ import annotations

import csv
from contextvars import ContextVar
from functools import wraps
import hashlib
from itertools import islice
import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from server import paths

MODES = ('light', 'fast', 'deep')
DEFAULT_DETECTOR_DIR = Path(r'D:\VVFLY\analyze_test_data_csv\Detector_v31_release')
MAX_LINE = 400
MAX_LINES = 300
STARTUP_TIMEOUT = 90
PYTHON_READY = '[Somnus] python-ready'
SITE_READY = '[Somnus] site-ready'
# Announce native interpreter startup before site initialization or third-party imports.
# Restore the normal script argv and import directory before loading the CLI.
_BOOTSTRAP = """import sys
print('[Somnus] python-ready', flush=True)
import os, site
sys.argv = sys.argv[1:]
sys.path[0] = os.path.dirname(sys.argv[0])
site.main()
print('[Somnus] site-ready', flush=True)
import runpy
runpy.run_path(sys.argv[0], run_name='__main__')
"""


def detector_dir() -> Path | None:
    """Detector 目录：优先 EXPERT_DETECTOR_DIR，其次默认路径。"""
    configured = os.getenv('EXPERT_DETECTOR_DIR', '').strip()
    candidate = Path(configured).expanduser() if configured else DEFAULT_DETECTOR_DIR
    return candidate if (candidate / 'run_cli.py').is_file() else None


def interpreter() -> str | None:
    """运行 Detector 的 Python。打包后的后端里没有 python，必须外置。"""
    configured = os.getenv('EXPERT_PYTHON', '').strip()
    if configured:
        return str(Path(configured).resolve()) if Path(configured).is_file() else shutil.which(configured)
    detector = detector_dir()
    if detector:
        venv_python = detector / '.venv' / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
        if venv_python.is_file():
            return str(venv_python)
    for name in ('python', 'python3'):
        found = shutil.which(name)
        if found and not (os.name == 'nt' and 'windowsapps' in Path(found).parent.name.lower()):
            return found
    return None


_account_scope = ContextVar('expert_account_scope', default=None)


def for_account(scope):
    """Bind every backend operation to one account, including cache admission."""
    if scope is not None and not re.fullmatch(r'[a-f0-9]{64}', scope):
        raise ValueError('检测账号范围无效')
    class BoundBackend:
        def __getattr__(self, name):
            function = globals()[name]
            @wraps(function)
            def call(*args, **kwargs):
                token = _account_scope.set(scope)
                try:
                    return function(*args, **kwargs)
                finally:
                    _account_scope.reset(token)
            return call
    return BoundBackend()


def runs_root() -> Path:
    root = paths.default_data_dir() / 'expert-runs'
    if _account_scope.get() is not None:
        root = root / 'accounts' / _account_scope.get()
    root.mkdir(parents=True, exist_ok=True)
    return root


def _safe_name(name: str) -> str:
    base = os.path.basename(name or 'recording.csv').strip() or 'recording.csv'
    cleaned = ''.join(ch for ch in base if ch not in '\\/:*?"<>|').strip('. ')
    return cleaned if cleaned.lower().endswith('.csv') else f'{cleaned or "recording"}.csv'


class Run:
    def __init__(self, run_id: str, directory: Path, mode: str, csv_path: Path, digest: str = '') -> None:
        self.id = run_id
        self.directory = directory
        self.mode = mode
        self.csv_path = csv_path
        self.status = 'running'
        self.stage = 'starting'
        self.stage_label = '正在启动 Detector 的 Python 解释器'
        self.source_sha256 = digest
        self.python_ready = False
        self.error = ''
        self.started = time.time()
        self.finished: float | None = None
        self.lines: list[str] = []
        self.report: Path | None = None
        self.guard = threading.RLock()

    def log(self, line: str) -> None:
        text = line.rstrip()
        if not text:
            return
        with self.guard:
            if text == PYTHON_READY:
                self.python_ready = True
                self.stage_label = 'Python 已启动，正在初始化运行环境'
                text = self.stage_label
            elif text == SITE_READY:
                self.stage_label = '正在加载 Detector 和波形计算依赖'
                text = self.stage_label
            elif text.startswith(('原始 CSV', '准备回放')):
                self.stage, self.stage_label = 'reading', '正在读取 CSV 和整理波形'
            elif text.startswith(('建立队列', '1/7', '2/7', '3/7', '1–3/7')):
                self.stage, self.stage_label = 'screening', '正在筛查气流和建立候选队列'
            elif text.startswith(('4/7', '5/7', '6/7', '7/7', '设备气流补证')):
                self.stage, self.stage_label = 'reviewing', '正在核对候选并记录审核决定'
            elif text.startswith(('生成 HTML', '报告已生成')):
                self.stage, self.stage_label = 'publishing', '正在生成检测报告'
            self.lines.append(text[:MAX_LINE])
            del self.lines[:-MAX_LINES]

    def snapshot(self) -> dict[str, Any]:
        with self.guard:
            return self._snapshot()

    def _snapshot(self) -> dict[str, Any]:
        payload = {
            'id': self.id,
            'mode': self.mode,
            'status': self.status,
            'stage': self.stage,
            'stage_label': self.stage_label,
            'source_sha256': self.source_sha256,
            'error': self.error,
            'started': self.started,
            'finished': self.finished,
            'elapsed': round((self.finished or time.time()) - self.started, 1),
            'log': self.lines[-40:],
            'report': bool(self.report),
            'file': self.csv_path.name,
        }
        return payload


_lock = threading.Lock()
_runs: dict[str, Run] = {}


def _publish(run: Run) -> None:
    # The engine also writes a preview comparison.html before any review takes place.
    # Only a complete publication can be exposed as a finished detection.
    for pattern in ('*/review_*/published_*/review_audit.json', '*/p_*/review_audit.json'):
        for audit_file in sorted(run.directory.glob(pattern), reverse=True):
            report = audit_file.with_name('comparison.html')
            formal = audit_file.with_name('reviewed_events.csv')
            if not report.is_file() or not formal.is_file():
                continue
            try:
                audit = json.loads(audit_file.read_text(encoding='utf-8-sig'))
            except (OSError, ValueError):
                continue
            if not isinstance(audit, dict) or audit.get('pending_candidate_ids') != [] or not audit.get('source_sha256'):
                continue
            if run.source_sha256 and audit['source_sha256'] != run.source_sha256:
                continue
            if run.mode and audit.get('review_mode') != run.mode:
                continue
            run.report = report
            run.source_sha256 = audit['source_sha256']
            run.mode = audit.get('review_mode') or run.mode
            return


def _monitor(run: Run, process: subprocess.Popen, log_path: Path) -> int:
    # Read only new bytes. Keep incomplete UTF-8 characters and unfinished lines
    # across polls. The child keeps direct file handles for both output streams.
    deadline = time.monotonic() + STARTUP_TIMEOUT
    remainder = b''
    with log_path.open('rb') as stream:
        while True:
            # Poll first, then drain. No late child writes can be missed after exit.
            code = process.poll()
            while data := stream.read(65536):
                *lines, remainder = (remainder + data).split(b'\n')
                for line in lines:
                    run.log(line.decode('utf-8', errors='replace'))
                # A malformed unbroken output line should not grow indefinitely.
                remainder = remainder[:8192]
            if code is not None:
                run.log(remainder.decode('utf-8', errors='replace'))
                return code
            if not run.python_ready and time.monotonic() >= deadline:
                process.kill()
                process.wait()
                raise RuntimeError(f'Python 启动超时（{STARTUP_TIMEOUT:g} 秒），Detector 尚未开始读取 CSV。请检查外置 Python 设置后重试。')
            time.sleep(0.15)


def _execute(run: Run, detector: Path, python: str) -> None:
    env = {
        key: value for key, value in os.environ.items()
        if not key.startswith('_PYI')
        and key not in ('_MEIPASS', '_MEIPASS2', 'PYTHONHOME', 'PYTHONPATH')
        and not key.upper().startswith('PYINSTALLER')
    }
    env.update({
        'PYTHONIOENCODING': 'utf-8', 'PYTHONDONTWRITEBYTECODE': '1',
        'PYTHONUTF8': '1', 'PYTHONUNBUFFERED': '1',
    })
    args = [python, '-S', '-u', '-c', _BOOTSTRAP, str(detector / 'run_cli.py'),
            str(run.csv_path), '--mode', run.mode]
    try:
        log_path = run.directory / 'detector.log'
        with log_path.open('wb') as log_file:
            process = subprocess.Popen(
                args, cwd=str(detector), env=env, stdin=subprocess.DEVNULL,
                stdout=log_file, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
            )
        code = _monitor(run, process, log_path)
        if code != 0:
            detail = run.lines[-1] if run.python_ready and run.lines else '解释器未完成启动'
            raise RuntimeError(f'Detector 退出（代码 {code}）。{detail}')
        _publish(run)
        if run.report is None:
            raise ValueError('Detector 已退出，但未生成与输入 CSV 匹配的正式审核报告。')
    except Exception as error:
        with run.guard:
            run.error = str(error) or type(error).__name__
            run.log(run.error)
            run.stage_label = '检测失败'
            run.finished = time.time()
            run.status = 'failed'
    else:
        with run.guard:
            run.stage_label = '检测完成'
            run.stage = 'finished'
            run.finished = time.time()
            run.status = 'done'


def start(csv_bytes: bytes, filename: str, mode: str) -> dict[str, Any]:
    """写盘并在后台启动一次 Detector 审核，立即返回任务标识。"""
    if mode not in MODES:
        raise ValueError('检测模式无效')
    if not csv_bytes:
        raise ValueError('空文件')
    # 防御：只接受看起来像 CSV 的内容，避免把错误响应写进文件后让 Detector 卡住。
    if csv_bytes[:2048].count(b'\n') < 1 or len(csv_bytes) < 1024:
        raise ValueError('收到的内容不像 CSV 文件（请先在页面里打开 CSV）')
    return _start_source(filename, mode, hashlib.sha256(csv_bytes).hexdigest(), len(csv_bytes),
                         lambda target: target.write_bytes(csv_bytes))


def start_file(source: Path, filename: str, mode: str, expected_sha256: str, *, max_bytes=256 * 1024 * 1024) -> dict[str, Any]:
    """Start an explicitly authorized immutable CSV resource without buffering it in memory."""
    if mode not in MODES:
        raise ValueError('invalid_detection_mode')
    if not source.is_file() or source.is_symlink() or source.is_junction():
        raise ValueError('invalid_detection_resource')
    size = source.stat().st_size
    if not 1024 <= size <= max_bytes:
        raise ValueError('invalid_detection_resource_size')
    with source.open('rb') as stream:
        prefix = stream.read(2048)
    if prefix.count(b'\n') < 1:
        raise ValueError('invalid_detection_csv')
    with source.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if not isinstance(expected_sha256, str) or digest != expected_sha256:
        raise ValueError('detection_resource_digest_mismatch')

    def copy_source(target):
        with source.open('rb') as reader, target.open('xb') as writer:
            shutil.copyfileobj(reader, writer, length=1024 * 1024)
        with target.open('rb') as reader:
            copied = hashlib.file_digest(reader, 'sha256').hexdigest()
        if copied != digest:
            target.unlink(missing_ok=True)
            raise ValueError('detection_resource_changed')

    return _start_source(filename, mode, digest, size, copy_source)


def _start_source(filename, mode, digest, size, write_source):
    detector = detector_dir()
    if detector is None:
        raise ValueError('找不到 Detector 目录（设置 EXPERT_DETECTOR_DIR）')
    python = interpreter()
    if python is None:
        raise ValueError('找不到 Python 解释器（设置 EXPERT_PYTHON）')

    name = _safe_name(filename)
    with _lock:
        for active in _runs.values():
            if (active.directory.parent == runs_root() and active.status == 'running' and active.mode == mode
                    and active.source_sha256 == digest and active.csv_path.name == name):
                return active.snapshot()
        run_id = time.strftime('%Y%m%d-%H%M%S-') + uuid.uuid4().hex[:6]
        directory = runs_root() / run_id
        directory.mkdir()
        csv_path = directory / name
        write_source(csv_path)
        run = Run(run_id, directory, mode, csv_path, digest)
        run.log(f'输入: {csv_path.name}（{size} 字节）· 模式 {mode}')
        run.log(f'外置 Python: {python}')
        _runs[run.id] = run
    threading.Thread(target=_execute, args=(run, detector, python), daemon=True,
                     name=f'expert-{run.id}').start()
    return run.snapshot()


def get(run_id: str) -> Run:
    with _lock:
        run = _runs.get(run_id)
    if run is not None:
        if run.directory.parent != runs_root():
            raise KeyError(run_id)
        return run
    # 进程重启后，磁盘上仍有历史任务；只做只读恢复，不假装在跑。
    directory = runs_root() / run_id
    if not re.fullmatch(r'\d{8}-\d{6}-[0-9a-f]{6}', run_id) or not directory.is_dir():
        raise KeyError(run_id)
    csv_files = sorted(directory.glob('*.csv'))
    restored = Run(run_id, directory, '', csv_files[0] if csv_files else directory / 'recording.csv')
    restored.started = restored.csv_path.stat().st_mtime if csv_files else directory.stat().st_mtime
    restored.finished = restored.started
    restored.status = 'failed'
    restored.stage_label = '检测服务已重启'
    restored.error = '未找到该任务的正式审核结果。可重新提交原始 CSV。'
    if csv_files:
        # Hash only runs with a publication. Incomplete uploads can be very large.
        if any(directory.glob('*/review_*/published_*/review_audit.json')) or any(directory.glob('*/p_*/review_audit.json')):
            with restored.csv_path.open('rb') as stream:
                restored.source_sha256 = hashlib.file_digest(stream, 'sha256').hexdigest()
            _publish(restored)
    if restored.report:
        restored.status, restored.stage, restored.stage_label = 'done', 'finished', '检测完成'
        restored.error = ''
        restored.finished = max(restored.started, restored.report.stat().st_mtime)
        with _lock:
            return _runs.setdefault(run_id, restored)
    return restored


def report_file(run_id: str, name: str = 'comparison.html') -> tuple[Path, str]:
    run = get(run_id)
    if run.report is None:
        raise KeyError('report')
    folder = run.report.parent
    requested = (folder / os.path.basename(name)).resolve()
    if folder.resolve() not in requested.parents and requested != folder.resolve():
        raise KeyError('report')
    if not requested.is_file():
        raise KeyError('report')
    suffix = requested.suffix.lower()
    kind = {'.html': 'text/html; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
            '.json': 'application/json; charset=utf-8'}.get(suffix, 'application/octet-stream')
    return requested, kind


def _rows(path: Path, limit: int | None = None) -> list[dict[str, str]]:
    if not path.is_file():
        return []
    with path.open('r', encoding='utf-8-sig', newline='') as stream:
        return list(islice(csv.DictReader(stream), limit))


def events(run_id: str, limit: int | None = None) -> list[dict[str, str]]:
    """把 reviewed_events.csv 读成行对象（只含正式事件）。"""
    run = get(run_id)
    if run.report is None:
        return []
    return _rows(run.report.parent / 'reviewed_events.csv', limit)


def summary(run_id: str) -> dict[str, Any]:
    run = get(run_id)
    payload = run.snapshot()
    if run.report is not None:
        payload['files'] = sorted(p.name for p in run.report.parent.iterdir() if p.is_file())
    return payload


_DATA_TAG = re.compile(r'<script[^>]*id=["\']data["\'][^>]*>(.*?)</script>', re.S | re.I)


def analysis(run_id: str) -> dict[str, Any]:
    """返回 Detector 报告里的结构化结果（不含绘图点，体积很小）。

    报告把全部数据内嵌在 <script id="data"> 里；这里只取时间类信息——
    呼吸周期、峰值、包络、事件与漏斗——供前端在自绘波形上叠加标注。
    波形本身由前端用 CSV + 同一套滤波绘制，所以不返回 plots（那是 15 MB）。
    """
    run = get(run_id)
    if run.report is None:
        raise KeyError('report')
    match = _DATA_TAG.search(run.report.read_text(encoding='utf-8', errors='replace'))
    if not match:
        raise ValueError('报告里找不到内嵌数据段')
    try:
        data = json.loads(match.group(1))
    except json.JSONDecodeError as error:
        raise ValueError(f'报告数据解析失败：{error}') from error

    def compact(items: Any, keys: tuple[str, ...]) -> list[dict[str, Any]]:
        if not isinstance(items, list):
            return []
        result = []
        for item in items:
            if not isinstance(item, dict):
                continue
            row = {key: item.get(key) for key in keys if key in item}
            if row:
                result.append(row)
        return result

    folder = run.report.parent
    formal = _rows(folder / 'reviewed_events.csv')
    formal_ids = {row.get('candidate_id') for row in formal}
    auxiliary = [row for row in _rows(folder / 'reviewed_waveforms.csv')
                 if row.get('candidate_id') not in formal_ids]
    decisions = _rows(folder / 'review_decisions.csv')
    result = {
        'run_id': run.id,
        'source_sha256': run.source_sha256,
        'reviewed_events': formal,
        'auxiliary_events': auxiliary,
        'review_decisions': decisions,
        'start': data.get('start'),
        'end': data.get('end'),
        'duration': data.get('duration'),
        'cutoff': data.get('cutoff'),
        'kind': data.get('kind'),
        'flow': data.get('flow'),
        'rules': data.get('detection_rules'),
        'review_rules': data.get('review_detection_rules'),
        'features': compact(data.get('features'), (
            'cycle_id', 'segment', 'start_s', 'end_s', 'inspiration_peak_s', 'expiration_start_s',
            'inspiration_peak_value', 'expiration_peak_s', 'expiration_peak_value',
            'T_s', 'Ti_s', 'Te_s', 'RR_estimate_per_min', 'quality_flags',
            'feature_valid', 'inspired_volume_estimate_mL',
        )),
        'markers': compact(data.get('markers'), (
            'cycle_id', 'segment', 'type', 'time_s', 'value', 'confirmed_s', 'boundary_method', 'quality_flags',
        )),
        'pulses': compact(data.get('pulses'), (
            'pulse_id', 'segment', 'peak_s', 'peak_value', 'left_valley_s', 'right_valley_s', 'prominence', 'quality_flags',
        )),
        'envelope': compact(data.get('envelope'), (
            'time_s', 'segment', 'amplitude', 'reference', 'ratio', 'status',
            'reference_state', 'reference_source_start_s', 'reference_source_end_s',
        )),
        'candidates': compact(data.get('candidates'), (
            'candidate_id', 'type', 'start_s', 'end_s', 'duration_s',
            'duration_class', 'cause', 'status', 'flow_excursion_remaining_fraction',
            'max_leak', 'reason', 'decision_source',
        )),
        'funnel': data.get('admission_funnel'),
        'expert': data.get('expert_review'),
        'missing': data.get('missing_spans_s') or [],
        'plots_meta': [
            {'name': str(plot.get('name')), 'y_bounds': plot.get('y_bounds'),
             'count': len(plot.get('points') or [])}
            for plot in (data.get('plots') or []) if isinstance(plot, dict)
        ],
    }
    # Preserve absence for old reports: the client must label its legacy phase-cycle fallback.
    if isinstance(data.get('peak_cycles'), list):
        result['peak_cycles'] = compact(data['peak_cycles'], (
            'candidate_cycle_id', 'segment', 'start_s', 'end_s', 'interval_s',
            'candidate_valid',
        ))
    from server.decision_evidence import project as project_decision_evidence
    result.update(project_decision_evidence(folder, run.source_sha256))
    result['counts'] = {key: len(result[key]) for key in (
        'features', 'markers', 'pulses', 'envelope', 'candidates', 'reviewed_events',
        'auxiliary_events', 'review_decisions', 'missing',
    )}
    return result
