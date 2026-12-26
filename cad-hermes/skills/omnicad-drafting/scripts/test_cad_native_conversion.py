"""Check native conversion command generation and failure handling."""

import os
from pathlib import Path
from subprocess import CompletedProcess
import tempfile
import unittest
from unittest.mock import patch

from cad_native_conversion import convert_native


@unittest.skipUnless(os.name == 'nt', 'AutoCAD core conversion is Windows-only')
class NativeConversionTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        self.target = self.root / '安装板.dwg'
        self.console = Path('C:/AutoCAD 2019/accoreconsole.exe')
        self.source = self.root / 'source.dxf'

    def test_imports_source_dxf_and_saves_without_repairing_geometry(self):
        (self.root / 'native-output.dwg').write_bytes(b'AC1032test')
        result = CompletedProcess([], 0, 'audit complete'.encode('utf-16le'), b'')
        with patch('cad_native_conversion.subprocess.run', return_value=result) as run:
            convert_native(self.console, self.source, self.target)
        script = (self.root / 'convert-native.scr').read_text(encoding='utf-8-sig')
        self.assertIn(f'_DXFIN\n"{self.source.as_posix()}"', script)
        self.assertIn('_AUDIT\n_N', script)
        self.assertIn('_SAVEAS\n_2018', script)
        self.assertTrue(self.target.is_file())
        self.assertEqual(run.call_args.args[0][0], str(self.console))
        self.assertEqual((self.root / 'native-conversion.log').read_text(), 'audit complete')

    def test_missing_output_fails_even_when_process_exits_successfully(self):
        with patch('cad_native_conversion.subprocess.run', return_value=CompletedProcess([], 0, b'', b'')):
            with self.assertRaisesRegex(RuntimeError, 'native conversion failed'):
                convert_native(self.console, self.source, self.target)

    def test_process_failure_preserves_diagnostic_log(self):
        result = CompletedProcess([], 1, 'conversion failed'.encode('utf-16le'), b'')
        with patch('cad_native_conversion.subprocess.run', return_value=result):
            with self.assertRaisesRegex(RuntimeError, 'conversion failed'):
                convert_native(self.console, self.source, self.target)
        self.assertEqual((self.root / 'native-conversion.log').read_text(), 'conversion failed')

    def test_rejects_native_audit_errors_even_when_a_dwg_was_written(self):
        (self.root / 'native-output.dwg').write_bytes(b'AC1032test')
        for message in ['共发现 2 个错误，已修复 0 个', 'Total errors found 2 fixed 0']:
            with self.subTest(message=message):
                result = CompletedProcess([], 0, message.encode('utf-16le'), b'')
                with patch('cad_native_conversion.subprocess.run', return_value=result):
                    with self.assertRaisesRegex(RuntimeError, 'native conversion failed'):
                        convert_native(self.console, self.source, self.target)
                self.assertFalse(self.target.exists())


if __name__ == '__main__':
    unittest.main()
