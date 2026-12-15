"""Account isolation checks without running the external Detector."""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from server import expert_runs
from ai_assistant.dsh_next_runtime import DshNextRuntime
from ai_assistant.detection_mcp import DetectionError

class AccountIsolation(unittest.TestCase):
    def test_task_registry_and_expert_cache_are_partitioned_without_touching_history(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            runtime=DshNextRuntime(SimpleNamespace(path=root/'assistant.sqlite3'))
            old=runtime.detection_gateway
            a=runtime.gateway_for_account('a'*64)
            b=runtime.gateway_for_account('b'*64)
            with old.db() as db:
                db.execute("INSERT INTO resources VALUES(?,?,?,?,?,?)",('old','sha256:'+'1'*64,'old.csv','old.csv','1'*64,2048))
            with a.db() as db:
                db.execute("INSERT INTO resources VALUES(?,?,?,?,?,?)",('session','sha256:'+'2'*64,'a.csv','a.csv','2'*64,2048))
                db.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?,?)",('job_'+'3'*64,'session','sha256:'+'2'*64,'run','2'*64,2048,'light'))
            ref=a.workspace_tasks()['items'][0]['report_ref']
            self.assertEqual(b.workspace_tasks()['items'],[])
            with self.assertRaises(DetectionError): b.workspace_job(ref)
            self.assertTrue((old.root/'capabilities.sqlite3').exists())
            with patch.object(expert_runs.paths,'default_data_dir',return_value=root):
                directory=root/'expert-runs'/'accounts'/('a'*64)/'20261214-010203-aabbcc'
                directory.mkdir(parents=True)
                csv=directory/'a.csv';csv.write_text('time,flow\n0,1')
                run=expert_runs.Run(directory.name,directory,'light',csv)
                with patch.dict(expert_runs._runs,{run.id:run},clear=True):
                    self.assertIs(expert_runs.for_account('a'*64).get(run.id),run)
                    with self.assertRaises(KeyError): expert_runs.for_account('b'*64).get(run.id)
                    with self.assertRaises(KeyError): expert_runs.get(run.id)
                self.assertTrue(csv.exists())

if __name__=='__main__':unittest.main()
