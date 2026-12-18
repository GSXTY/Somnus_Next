"""Bounded XLSX inspection. Callers must authorize bytes; this module never opens paths."""
from __future__ import annotations

from datetime import date, datetime, time
import hashlib
import io
import math
from pathlib import PurePosixPath
import re
from zipfile import BadZipFile, ZipFile

MAX_BYTES = 10 * 1024**2
MAX_EXPANDED = 64 * 1024**2
MAX_MEMBERS = 1024
MAX_SHEETS = 20
MAX_ROWS = 10001  # includes header
MAX_COLUMNS = 100
MAX_CELLS = 100000


class ExcelImportError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _reject(code, message):
    raise ExcelImportError(code, message)


def _validate_archive(raw):
    from defusedxml.ElementTree import fromstring
    try:
        with ZipFile(io.BytesIO(raw)) as archive:
            members = archive.infolist()
            if len(members) > MAX_MEMBERS or sum(m.file_size for m in members) > MAX_EXPANDED:
                _reject('workbook_too_large', 'Excel 解压后内容过大。')
            seen = set()
            for member in members:
                name = member.filename
                path = PurePosixPath(name)
                if (name in seen or '\\' in name or path.is_absolute() or '..' in path.parts
                        or ':' in name or member.flag_bits & 1):
                    _reject('unsafe_workbook', 'Excel 包含不安全或重复的文件成员。')
                seen.add(name)
                if 'vbaproject' in name.lower() or name.startswith('xl/externalLinks/'):
                    _reject('unsafe_workbook', '不支持宏或外部工作簿引用。')
                if member.file_size > 1024**2 and member.file_size > max(1, member.compress_size) * 200:
                    _reject('workbook_too_large', 'Excel 压缩比例过高。')
                if name.endswith(('.xml', '.rels')):
                    root = fromstring(archive.read(member))
                    if name.endswith('.rels') and any(el.attrib.get('TargetMode') == 'External' for el in root):
                        _reject('unsafe_workbook', '请移除 Excel 外部链接后重试。')
            if not {'[Content_Types].xml', 'xl/workbook.xml'} <= seen:
                _reject('invalid_xlsx', '文件不是有效的 XLSX 工作簿。')
    except ExcelImportError:
        raise
    except Exception as exc:
        raise ExcelImportError('invalid_xlsx', '无法安全解析 XLSX 文件。') from exc


def _cell_value(cell):
    value = cell.value
    if value is None:
        return ''
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, bool):
        return 'TRUE' if value else 'FALSE'
    if isinstance(value, float):
        if not math.isfinite(value):
            return str(value)
        return str(int(value)) if value.is_integer() else str(value)
    return str(value)


def preview_workbook(raw: bytes, filename: str, *, source_id: str,
                     sheet: str | None = None, header_row: int = 1,
                     mapping: dict[str, str] | None = None):
    """Inspect one selected sheet, preserving raw cell types and 1-based provenance.

    mapping is business field -> Excel column letter. No rows are written remotely.
    Numeric UIDs and formulas require manual confirmation and are never silently fixed.
    source_id is opaque caller-authorized metadata, not a filesystem path.
    """
    if not isinstance(raw, bytes) or not raw:
        _reject('empty_file', 'Excel 文件为空。')
    if len(raw) > MAX_BYTES:
        _reject('file_too_large', '文件超过 10MB 限制。')
    if not isinstance(filename, str) or not filename.lower().endswith('.xlsx'):
        _reject('unsupported_format', '反馈导入目前仅支持 .xlsx，请另存为 XLSX。')
    if not isinstance(source_id, str) or not source_id or len(source_id) > 200:
        _reject('invalid_source', '缺少有效的已授权文件引用。')
    if type(header_row) is not int or not 1 <= header_row <= MAX_ROWS:
        _reject('invalid_mapping', '表头行号无效。')
    mapping = {} if mapping is None else mapping
    if (not isinstance(mapping, dict) or len(mapping) > MAX_COLUMNS
            or any(not isinstance(k, str) or not k or len(k) > 80
                   or not isinstance(v, str) or not re.fullmatch('[A-Z]{1,2}', v)
                   for k, v in mapping.items()) or len(set(mapping.values())) != len(mapping)):
        _reject('invalid_mapping', '字段映射必须是「业务字段 -> Excel 列字母」，例如 {"raw_text":"K","product":"F"}；值不能是表头文字、中文列名或字段名。')
    _validate_archive(raw)
    from openpyxl import load_workbook
    from openpyxl.utils.cell import column_index_from_string, get_column_letter
    if any(column_index_from_string(v) > MAX_COLUMNS for v in mapping.values()):
        _reject('invalid_mapping', '映射列超出支持范围。')
    workbook = None
    try:
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=False, keep_links=False)
        if len(workbook.sheetnames) > MAX_SHEETS:
            _reject('workbook_too_large', '工作表数量超过限制。')
        summaries = []
        for ws in workbook.worksheets:
            if (ws.max_row or 0) > MAX_ROWS or (ws.max_column or 0) > MAX_COLUMNS:
                _reject('workbook_too_large', '工作表行列数量超过限制。')
            summaries.append(dict(name=ws.title, rows=ws.max_row or 0, columns=ws.max_column or 0,
                                  hidden=ws.sheet_state != 'visible'))
        selected = sheet if sheet is not None else workbook.sheetnames[0]
        if selected not in workbook.sheetnames:
            _reject('invalid_sheet', '所选工作表不存在。')
        ws = workbook[selected]
        headers, rows, cells_seen = [], [], 0
        for number, cells in enumerate(ws.iter_rows(), 1):
            cells_seen += len(cells)
            if number > MAX_ROWS or len(cells) > MAX_COLUMNS or cells_seen > MAX_CELLS:
                _reject('workbook_too_large', '工作表数据量超过限制。')
            if number == header_row:
                headers = [dict(column=get_column_letter(i), label=_cell_value(c), type=c.data_type)
                           for i, c in enumerate(cells, 1)]
            if number <= header_row or not any(c.value is not None for c in cells):
                continue
            raw_cells = {get_column_letter(i): dict(value=_cell_value(c), type=c.data_type,
                         number_format=c.number_format) for i, c in enumerate(cells, 1) if c.value is not None}
            values, issues, sources = {}, [], {}
            for field, column in mapping.items():
                cell = raw_cells.get(column, dict(value='', type='n'))
                values[field] = cell['value']
                sources[field] = f'{column}{number}'
                if cell['type'] == 'f':
                    issues.append(dict(field=field, code='formula_requires_confirmation', cell=sources[field]))
                if field in ('user_uid', 'uid', 'app_userid') and cell['value'] and cell['type'] == 'n':
                    issues.append(dict(field=field, code='numeric_uid_requires_confirmation', cell=sources[field]))
                if cell['type'] == 'e':
                    issues.append(dict(field=field, code='excel_cell_error', cell=sources[field]))
            rows.append(dict(source=dict(sheet=selected, row=number, cells=sources),
                             values=values, raw_cells=raw_cells, issues=issues))
        return dict(source_id=source_id, sha256=hashlib.sha256(raw).hexdigest(), sheets=summaries,
                    selected_sheet=selected, header_row=header_row, headers=headers, rows=rows)
    except ExcelImportError:
        raise
    except Exception as exc:
        raise ExcelImportError('invalid_xlsx', '无法读取 XLSX 工作簿。') from exc
    finally:
        if workbook is not None:
            workbook.close()
