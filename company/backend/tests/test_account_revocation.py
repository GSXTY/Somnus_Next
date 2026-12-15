import threading
import unittest
from types import SimpleNamespace
from server.desktop_login import DesktopLogin
from ai_assistant.dsh_next_runtime import HostLease

class Connection:
    revision = 0
    def __init__(self): self.lock = threading.RLock()
    def status(self):
        return dict(url='https://test.example',auth_mode='account',account=dict(authenticated=True,expires_at=9999999999,user=dict(id='a',username='a',active=True)))
    def account_me(self): return self.status()

class Runtime:
    def __init__(self): self.host = HostLease('fixture',threading.Event(),{},threading.Event(),None)

class RevocationTests(unittest.TestCase):
    def test_parallel_restore_reports_verifying_without_a_second_remote_request(self):
        connection=Connection();gate=DesktopLogin(connection)
        entered=threading.Event();release=threading.Event();calls=[]
        original=connection.account_me
        def blocked():
            calls.append(True);entered.set();release.wait(2);return original()
        connection.account_me=blocked
        worker=threading.Thread(target=gate.verify);worker.start()
        self.assertTrue(entered.wait(1))
        self.assertTrue(gate.status()['verifying'])
        parallel=gate.verify()
        self.assertFalse(parallel['authenticated']);self.assertTrue(parallel['verifying'])
        release.set();worker.join(2)
        self.assertEqual(len(calls),1);self.assertTrue(gate.status()['authenticated'])

    def test_mutation_immediately_cancels_old_mcp_and_model_and_advances_generation(self):
        gate=DesktopLogin(Connection()); runtime=Runtime();gate.register_runtime(runtime)
        before=gate.verify();self.assertTrue(before['authenticated']);self.assertEqual(len(before['account_scope']),64)
        gate.begin_mutation()
        self.assertTrue(runtime.host.cancel.is_set());self.assertTrue(runtime.host.model_cancel.is_set())
        self.assertFalse(gate.status()['authenticated']);self.assertGreater(gate.status()['generation'],before['generation'])
        gate.end_mutation();after=gate.verify()
        self.assertTrue(after['authenticated']);self.assertEqual(after['account_scope'],before['account_scope'])
        self.assertNotEqual(after['generation'],before['generation'])

if __name__=='__main__': unittest.main()
