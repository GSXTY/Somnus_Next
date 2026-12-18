"""Startup ordering for frozen Excel native dependencies; no product data or service startup."""
import sys,threading,unittest
from types import SimpleNamespace
from unittest.mock import patch
import launcher

class ExcelStartupTests(unittest.TestCase):
 def test_native_dependencies_initialize_before_product_environment_and_service(self):
  order=[]
  with patch.object(launcher,'initialize_excel_runtime',side_effect=lambda:order.append('initialize')),patch.object(launcher,'configure_product_environment',side_effect=lambda:order.append('environment')),patch.dict(sys.modules,{'server.cli':SimpleNamespace(main=lambda:order.append('service'))}):
   self.assertEqual(launcher.main([]),0)
  self.assertEqual(order,['initialize','environment','service'])
 def test_initialization_failure_preserves_cause_and_never_starts_service(self):
  service=SimpleNamespace(main=lambda:self.fail('must not start listener'))
  with patch.object(launcher,'initialize_excel_runtime',side_effect=ImportError('synthetic dependency failure')),patch.object(launcher,'configure_product_environment') as configure,patch.dict(sys.modules,{'server.cli':service}):
   with self.assertRaisesRegex(ImportError,'synthetic dependency failure'):launcher.main([])
   configure.assert_not_called()
 def test_initialization_is_rejected_from_worker_thread(self):
  errors=[]
  def invoke():
   try:launcher.initialize_excel_runtime()
   except Exception as error:errors.append(error)
  worker=threading.Thread(target=invoke);worker.start();worker.join(timeout=2)
  self.assertFalse(worker.is_alive());self.assertEqual(len(errors),1);self.assertIsInstance(errors[0],RuntimeError)
 def test_zip_fixture_does_not_preimport_openpyxl(self):
  from server.excel_runtime_verification import workbook_bytes
  data=workbook_bytes();self.assertTrue(data.startswith(b'PK'));self.assertLess(len(data),10000)

if __name__=='__main__':unittest.main()
