// Run: node --test tests/runtime-settings.test.mjs
// DSH_INSTALL_DIR: installed @deepseek-ai/dsh directory (must be 0.2.2-rc.5).
// DSH_NODE_EXECUTABLE: the Desktop Electron executable for app.asar, or Node for an unpacked install.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const fixture = fileURLToPath(new URL('./fixtures/settings-host.cjs', import.meta.url))

test('rc.5 profile settings persist, reject stale saves, and drive the next request and projection', () => {
  assert.ok(process.env.DSH_INSTALL_DIR, 'Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh directory')
  const anchor = resolve(process.env.DSH_INSTALL_DIR, 'package.json')
  const executable = process.env.DSH_NODE_EXECUTABLE || process.execPath
  const temp = mkdtempSync(join(tmpdir(), 'dsh-handoff-settings-'))
  try {
    const home = join(temp, 'home')
    const profile = join(home, 'profiles', 'integration')
    const cwd = join(temp, 'work')
    for (const path of [profile, cwd, join(temp, 'tmp')]) mkdirSync(path, { recursive: true })
    // Do not inherit the launcher profile, credentials, Node preloads, or provider URLs.
    const osEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SystemRoot|SystemDrive|windir|ComSpec|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH)$/i.test(key)))
    const env = {
      ...osEnv, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, DSH_PROFILE: 'integration',
      DSH_PROFILE_DIR: profile, DSH_INSTALL_DIR: dirname(anchor), DSH_TELEMETRY_DISABLED: '1',
      HOME: temp, USERPROFILE: temp, APPDATA: temp, LOCALAPPDATA: temp,
      TMPDIR: join(temp, 'tmp'), TMP: join(temp, 'tmp'), TEMP: join(temp, 'tmp'),
    }
    for (const phase of ['save', 'restart']) {
      const run = spawnSync(executable, ['--expose-internals', fixture, phase], {
        cwd, env, encoding: 'utf8', timeout: 90_000, windowsHide: true,
      })
      assert.ifError(run.error)
      assert.equal(run.status, 0, `${phase}: ${run.stderr}\n${run.stdout}`)
      assert.match(run.stdout, new RegExp(`verified ${phase} on 0\\.2\\.2-rc\\.5`), 'child did not reach its final assertion')
    }
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
})
