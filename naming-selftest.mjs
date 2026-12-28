import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import {
  handoffTitleStem,
  resolveHandoffDirectory,
  trimTrailingSeparators,
  uniqueHandoffStem,
  workspaceFolderName,
} from './index.js'

const temp = await mkdtemp(join(tmpdir(), 'handoff-naming-test-'))

try {
  // Literal path segments keep their casing instead of using the lowercased
  // comparison key from workspaceRoot().
  const workspacePath = join(tmpdir(), 'Projects', 'MyApp')
  const workspace = { path: workspacePath }
  const ctx = {
    workspaceRegistry: {
      list: () => [workspace],
    },
  }
  assert.equal(workspaceFolderName(ctx, workspace.path), 'MyApp')
  assert.equal(trimTrailingSeparators(workspacePath + sep), workspacePath)
  assert.equal(
    resolveHandoffDirectory(ctx, workspace.path, join(tmpdir(), 'Handoff', '{workspace}')),
    join(tmpdir(), 'Handoff', 'MyApp'),
  )

  // The environment directory wins over a stale workspace.path.
  const envWorkspacePath = join(tmpdir(), 'Projects', 'RealName')
  const envWorkspace = { path: join(tmpdir(), 'Old'), defaultEnvironmentId: 'main' }
  const envCtx = {
    workspaceRegistry: {
      list: () => [envWorkspace],
      environments: { mainDirectory: () => envWorkspacePath },
    },
  }
  assert.equal(workspaceFolderName(envCtx, envWorkspacePath), 'RealName')

  // A cwd that no workspace owns still gets a usable, casing-preserving name.
  const unowned = join(tmpdir(), 'Work', 'TempProject')
  assert.equal(workspaceFolderName({ workspaceRegistry: { list: () => [] } }, unowned + sep), 'TempProject')
  assert.equal(
    resolveHandoffDirectory({}, temp, join(temp, 'handoffs', '{workspace}')),
    join(temp, 'handoffs', workspaceFolderName({}, temp)),
  )

  // Title cleaning, generic titles, reserved names, and length limits.
  assert.equal(handoffTitleStem('培训、干部模块开发'), '培训、干部模块开发')
  assert.equal(handoffTitleStem('a<b>c:d"e/f\\g|h?i*j.md'), 'a-b-c-d-e-f-g-h-i-j')
  assert.equal(handoffTitleStem('   ...   '), undefined)
  assert.equal(handoffTitleStem(''), undefined)
  assert.equal(handoffTitleStem('你正在接手一个已经交接的会话'), undefined)
  assert.equal(handoffTitleStem('You are taking over a session through a handoff'), undefined)
  assert.equal(handoffTitleStem('CON'), '对话-CON')
  assert.equal(handoffTitleStem('lpt1.txt'), '对话-lpt1.txt')
  assert.equal(handoffTitleStem('x'.repeat(200)).length, 80)

  // Conflicts do not overwrite an existing handoff or transcript.
  const existing = join(temp, '重复标题.md')
  await writeFile(existing, 'keep me')
  assert.equal(await uniqueHandoffStem(temp, '重复标题', 'handoff-2026-01-01-old'), 'handoff-2026-01-01-old')
  await writeFile(join(temp, 'handoff-2026-01-01-old.md'), 'keep me too')
  assert.equal(await uniqueHandoffStem(temp, '重复标题', 'handoff-2026-01-01-old'), '重复标题-2')
  assert.equal(await readFile(existing, 'utf8'), 'keep me')

  // A free title is used as-is.
  assert.equal(await uniqueHandoffStem(temp, '新标题', 'handoff-x'), '新标题')
} finally {
  await rm(temp, { recursive: true, force: true })
}

console.log('naming-selftest: ok')
