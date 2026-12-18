import io
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZIP_DEFLATED
from openpyxl import Workbook
from ai_assistant.feedback_excel_import import preview_workbook, ExcelImportError


def xlsx():
    book = Workbook()
    book.active.title = '说明'
    book.active.append(['说明'])
    sheet = book.create_sheet('反馈')
    sheet.append(['用户UID', '说明', '重复', '重复'])
    sheet.append(['00001234567890123456', '=1+1', '甲', '乙'])
    sheet.append([1234567890123456, '内容', None, None])
    out = io.BytesIO()
    book.save(out)
    book.close()
    return out.getvalue()


class ExcelTests(unittest.TestCase):
    def parse(self, raw=None, **kwargs):
        return preview_workbook(xlsx() if raw is None else raw, '合成.xlsx', source_id='synthetic:1', **kwargs)

    def test_sheets_headers_uid_and_source(self):
        result = self.parse(sheet='反馈', mapping={'user_uid':'A', 'description':'D'})
        self.assertEqual([s['name'] for s in result['sheets']], ['说明', '反馈'])
        self.assertEqual(result['rows'][0]['values']['user_uid'], '00001234567890123456')
        self.assertEqual(result['rows'][0]['source'], {'sheet':'反馈','row':2,'cells':{'user_uid':'A2','description':'D2'}})
        self.assertEqual(result['rows'][0]['values']['description'], '乙')
        self.assertEqual(result['rows'][1]['issues'][0]['code'], 'numeric_uid_requires_confirmation')
        self.assertTrue(result['rows'][1]['raw_cells']['A']['value'])

    def test_formula_not_cached_or_executed(self):
        result = self.parse(sheet='反馈', mapping={'description':'B'})
        self.assertEqual(result['rows'][0]['values']['description'], '=1+1')
        self.assertEqual(result['rows'][0]['issues'][0]['code'], 'formula_requires_confirmation')

    def test_bad_sheet_mapping_and_format(self):
        for args in ({'sheet':'不存在'}, {'mapping':{'a':'A','b':'A'}}, {'header_row':True}):
            with self.assertRaises(ExcelImportError): self.parse(**args)
        for name in ('file.xls','file.csv','file.xlsm'):
            with self.assertRaises(ExcelImportError): preview_workbook(xlsx(), name, source_id='s')
        with self.assertRaises(ExcelImportError): self.parse(b'C:\\arbitrary.xlsx')

    def test_zip_and_xml_attacks(self):
        for member, body in (('../escape.xml',b'<a/>'), ('xl/vbaProject.bin',b'bad'),
                             ('xl/externalLinks/link.xml',b'<a/>'),
                             ('bad.xml',b'<!DOCTYPE x [<!ENTITY a "boom">]><x>&a;</x>'),
                             ('bad.rels',b'<Relationships><Relationship TargetMode="External" Target="https://invalid"/></Relationships>')):
            out = io.BytesIO()
            with ZipFile(out,'w',ZIP_DEFLATED) as archive:
                with ZipFile(io.BytesIO(xlsx())) as source:
                    for m in source.infolist(): archive.writestr(m.filename,source.read(m))
                archive.writestr(member,body)
            with self.assertRaises(ExcelImportError): self.parse(out.getvalue())

    def test_limits(self):
        for limit in ('MAX_BYTES','MAX_EXPANDED','MAX_MEMBERS','MAX_SHEETS','MAX_ROWS','MAX_COLUMNS','MAX_CELLS'):
            with self.subTest(limit=limit), patch('ai_assistant.feedback_excel_import.'+limit,1):
                with self.assertRaises(ExcelImportError): self.parse(sheet='反馈')

if __name__ == '__main__': unittest.main()
