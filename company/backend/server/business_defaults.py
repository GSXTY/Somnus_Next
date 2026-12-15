"""Public, versioned desktop deployment; never an account or machine trust store."""
import hashlib
import json
from pathlib import Path
import ssl

VERSION = 'somnus-business-v1'
ORIGIN = 'https://47.107.87.88'
CERTIFICATE = 'business-server-v1.pem'
SHA256 = 'b89a8405fee9311b7482999979fca676660ad29ce059e8ab3edf26414efd0db1'
RESOURCE_NAMES = ('business-server.json', CERTIFICATE)
RESOURCE_ROOT = Path(__file__).with_name('deployment')
BUILD_INPUTS = ('server/business_defaults.py', 'server/business_connection.py', 'server/app.py',
                'server/remote_data.py', 'server/team_feedback.py', 'desktop/electron_backend.spec',
                *('server/deployment/' + name for name in RESOURCE_NAMES))


def input_hashes(root):
    return {name: hashlib.sha256((Path(root) / name).read_bytes()).hexdigest() for name in BUILD_INPUTS}


class BusinessDefaults:
    """Resolve beside the Python module in source and PyInstaller's _internal tree."""
    version = VERSION
    origin = ORIGIN
    certificate_name = 'Somnus business server (built in v1)'
    certificate_sha256 = SHA256

    def __init__(self, root=RESOURCE_ROOT):
        self.root = Path(root)

    def certificate_pem(self):
        try:
            manifest = json.loads((self.root / RESOURCE_NAMES[0]).read_text(encoding='utf-8'))
            expected = dict(schema_version=1, version=VERSION, origin=ORIGIN,
                            certificate=CERTIFICATE, certificate_sha256=SHA256)
            if manifest != expected:
                raise ValueError
            pem = (self.root / CERTIFICATE).read_text(encoding='ascii')
            # Accept one public certificate only; no private-key material or bundles.
            if pem.count('-----BEGIN CERTIFICATE-----') != 1 or 'PRIVATE KEY' in pem:
                raise ValueError
            der = ssl.PEM_cert_to_DER_cert(pem)
            if hashlib.sha256(der).hexdigest() != SHA256:
                raise ValueError
            ssl.create_default_context().load_verify_locations(cadata=pem)
            return pem
        except (OSError, ValueError, ssl.SSLError):
            raise ValueError('default_certificate_unavailable') from None

    def metadata(self):
        self.certificate_pem()  # Damaged or missing deployment data is never hidden.
        return dict(certificate_name=self.certificate_name, certificate_sha256=SHA256)
