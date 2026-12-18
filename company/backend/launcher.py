"""Start SomnusNext's local workspace with an independent product profile."""
import os
from pathlib import Path
import sys


def configure_product_environment(environment=None):
    environment = os.environ if environment is None else environment
    if sys.platform == 'darwin':
        app_data = Path.home() / 'Library/Application Support'
    else:
        app_data = Path(environment.get('APPDATA') or environment.get('LOCALAPPDATA') or Path.home())
    environment.setdefault('AI_AGENT_DATA_DIR', str(app_data / 'VVFLY/SomnusNext/data'))
    environment.setdefault('SOMNUS_PROFILE_CONFIG_ONLY', '1')
    environment.setdefault('SOMNUS_DSH_CONFIGURED_PROVIDERS', '1')
    return environment


def initialize_excel_runtime():
    """Initialize optional native numeric/XML dependencies before worker threads start.

    In frozen Windows builds a first openpyxl -> NumPy extension import in an
    AnyIO worker can deadlock against another worker's synchronous Thread.start,
    which also stops the event loop. Parsing itself stays in the worker pool.
    """
    import threading
    if threading.current_thread() is not threading.main_thread():
        raise RuntimeError('Excel runtime initialization must precede worker startup')
    import time
    started=time.perf_counter()
    import openpyxl
    print('Somnus Excel dependency initialization elapsed_ms='+str(round((time.perf_counter()-started)*1000)),file=sys.stderr,flush=True)
    return openpyxl


def self_test_excel_feedback():
    import io
    from openpyxl import Workbook
    from ai_assistant.feedback_excel_import import preview_workbook
    from server.feedback_excel_batches import ExcelFeedbackBatches
    workbook = Workbook()
    workbook.active.append(['description'])
    workbook.active.append(['synthetic frozen import probe'])
    data = io.BytesIO()
    workbook.save(data)
    preview = preview_workbook(data.getvalue(), 'synthetic.xlsx', source_id='synthetic-probe', mapping={'description': 'A'})
    if len(preview['rows']) != 1 or not callable(ExcelFeedbackBatches):
        raise RuntimeError('Excel feedback runtime verification failed')
    return {'excel_parser': True, 'batch_store': True, 'rows': 1}


def main(arguments=None):
    arguments=sys.argv[1:] if arguments is None else arguments
    if arguments==['--self-test-excel-feedback']:
        import json
        print(json.dumps(self_test_excel_feedback(),sort_keys=True))
        return 0
    if arguments in (['--self-test-excel-concurrency'],['--self-test-excel-concurrency-cold']):
        import json
        if arguments==['--self-test-excel-concurrency']:
            initialize_excel_runtime()
        # The cold variant is diagnostic only, never a production startup option.
        from server.excel_runtime_verification import run_concurrency_probe
        print(json.dumps(run_concurrency_probe(),sort_keys=True))
        return 0
    initialize_excel_runtime()
    configure_product_environment()
    from server.cli import main as run_service
    return run_service() or 0


if __name__ == '__main__':
    sys.exit(main())
