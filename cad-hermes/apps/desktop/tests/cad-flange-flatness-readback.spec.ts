import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assert, expect, it } from 'vitest'
import { configureCadRuntimeEnvironment } from '../src/cad-runtime-environment.ts'

const environment = { ...process.env }
configureCadRuntimeEnvironment(environment)
const python = environment.HALV_CAD_PYTHON
const scripts = fileURLToPath(new URL('../../../skills/omnicad-drafting/scripts/', import.meta.url))

it.runIf(python)('checks the complete reopened flange flatness callout before publishing its text reading', async () => {
  assert.isDefined(python)
  const { stderr } = await promisify(execFile)(python, ['-B', '-m', 'unittest', 'test_cad_flange_flatness_readback'],
    { cwd: scripts, windowsHide: true })
  expect(stderr).toContain('OK')
}, 30_000)
