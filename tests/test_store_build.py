import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

from scripts.build_release import checked_extension, extension_id, zip_bytes, ROOT, EXTENSION_FILES


class StoreBuildTests(unittest.TestCase):
    def test_allowlisted_zip_contains_runtime_assets_but_no_extra_private_files(self):
        with TemporaryDirectory() as temp:
            root=Path(temp)
            shutil.copytree(ROOT/'browser_extension', root/'browser_extension')
            (root/'browser_extension/.env').write_text('not-for-distribution')
            version, blobs=checked_extension(root)
            output=root/'test.zip'
            zip_bytes(output,blobs)
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(set(archive.namelist()),set(EXTENSION_FILES))
                self.assertNotIn('.env',archive.namelist())
                self.assertEqual(json.loads(archive.read('manifest.json'))['version'],version)
                self.assertIn('demo.html',archive.namelist())

    def test_identity_drift_fails_closed(self):
        with patch('scripts.build_release.EXTENSION_ORIGIN','chrome-extension://wrong'):
            with self.assertRaisesRegex(ValueError,'identity mismatch'):
                checked_extension(ROOT)

    def test_release_archive_metadata_is_stable(self):
        with TemporaryDirectory() as temp:
            a,b=Path(temp)/'a.zip',Path(temp)/'b.zip'
            zip_bytes(a,{'b.txt':b'b','a.txt':b'a'})
            zip_bytes(b,{'a.txt':b'a','b.txt':b'b'})
            self.assertEqual(a.read_bytes(),b.read_bytes())
