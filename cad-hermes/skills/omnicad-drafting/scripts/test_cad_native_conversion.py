"""Check native conversion command generation and failure handling."""

import os
from pathlib import Path
from subprocess import CompletedProcess
import tempfile
import unittest
from unittest.mock import MagicMock, call, patch

from cad_native_conversion import autocad_console, convert_native


@unittest.skipUnless(os.name == 'nt', 'AutoCAD discovery uses the Windows registry')
class ConsoleDiscoveryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.console = Path(temp.name).resolve() / 'accoreconsole.exe'
        self.console.touch()
        self.enterContext(patch.dict(os.environ, HALV_CAD_ACCORECONSOLE=''))

    def test_explicit_console_takes_precedence_over_registry(self):
        os.environ['HALV_CAD_ACCORECONSOLE'] = str(self.console)
        with patch('cad_native_conversion._file_release', return_value='R23.0'), \
                patch('winreg.OpenKey') as registry:
            self.assertEqual(autocad_console(), self.console)
            registry.assert_not_called()

    def test_invalid_override_cannot_select_another_executable_or_directory(self):
        for path in ('accoreconsole.exe', r'C:accoreconsole.exe', r'\\host\share\accoreconsole.exe',
                     str(self.console.parent / '..' / 'accoreconsole.exe'), str(self.console.with_name('acad.exe'))):
            with self.subTest(path=path), patch.object(Path, 'is_file') as stat:
                os.environ['HALV_CAD_ACCORECONSOLE'] = path
                with self.assertRaisesRegex(ValueError, 'HALV_CAD_ACCORECONSOLE'):
                    autocad_console()
                stat.assert_not_called()

    def test_empty_executable_has_no_version_resource(self):
        os.environ['HALV_CAD_ACCORECONSOLE'] = str(self.console)
        with self.assertRaisesRegex(ValueError, 'HALV_CAD_ACCORECONSOLE'):
            autocad_console()

    def test_registered_2027_precedes_2019_and_skips_unreadable_products(self):
        import winreg

        access = winreg.KEY_READ | winreg.KEY_WOW64_64KEY
        key, product = MagicMock(), MagicMock()
        with patch('winreg.OpenKey', side_effect=[key, PermissionError(), product]) as opened, \
                patch('winreg.QueryInfoKey', return_value=(3, 0, 0)), \
                patch('winreg.EnumKey', side_effect=['InstalledProducts', 'ACAD-OLD', 'ACAD-A101:804']), \
                patch('winreg.QueryValueEx', return_value=(str(self.console.parent), winreg.REG_SZ)), \
                patch('cad_native_conversion._file_release', return_value='R26.0'):
            self.assertEqual(autocad_console(), self.console)
        self.assertEqual(opened.call_args_list, [
            call(winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Autodesk\AutoCAD\R26.0', access=access),
            call(key, 'ACAD-OLD', access=access),
            call(key, 'ACAD-A101:804', access=access),
        ])

    def test_missing_2027_uses_registered_2019_install_location(self):
        with patch('winreg.OpenKey', side_effect=[FileNotFoundError(), MagicMock(), MagicMock()]) as opened, \
                patch('winreg.QueryInfoKey', return_value=(1, 0, 0)), \
                patch('winreg.EnumKey', return_value='ACAD-2001:804'), \
                patch('winreg.QueryValueEx', side_effect=[FileNotFoundError(), (str(self.console.parent), 1)]), \
                patch('cad_native_conversion._file_release', return_value='R23.0'):
            self.assertEqual(autocad_console(), self.console)
        self.assertEqual(opened.call_args_list[1].args[1], r'SOFTWARE\Autodesk\AutoCAD\R23.0')

    def test_mismatched_release_and_missing_install_keep_converter_fallback(self):
        with patch('winreg.OpenKey', side_effect=[MagicMock(), MagicMock(), FileNotFoundError()]), \
                patch('winreg.QueryInfoKey', return_value=(1, 0, 0)), \
                patch('winreg.EnumKey', return_value='ACAD-A101:804'), \
                patch('winreg.QueryValueEx', return_value=(str(self.console.parent), 1)), \
                patch('cad_native_conversion._file_release', return_value='R23.0'):
            self.assertIsNone(autocad_console())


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
