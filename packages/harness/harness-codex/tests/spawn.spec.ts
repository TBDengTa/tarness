import { describe, expect, it } from 'vitest'
import { resolveCodexSpawn } from '../src/index.ts'

describe('resolveCodexSpawn', () => {
  it('runs a bare command through cmd.exe on Windows so npm .cmd shims resolve', () => {
    expect(resolveCodexSpawn('codex', ['app-server', '--stdio'], 'win32', 'C:\\Windows\\System32\\cmd.exe')).toEqual({
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', 'codex', 'app-server', '--stdio'],
      viaShell: true,
    })
  })

  it('spawns absolute paths directly on Windows', () => {
    const invocation = resolveCodexSpawn('C:\\tools\\codex.exe', ['app-server'], 'win32')
    expect(invocation).toEqual({
      command: 'C:\\tools\\codex.exe',
      args: ['app-server'],
      viaShell: false,
    })
  })

  it('leaves non-Windows hosts untouched', () => {
    expect(resolveCodexSpawn('codex', ['app-server', '--stdio'], 'linux')).toEqual({
      command: 'codex',
      args: ['app-server', '--stdio'],
      viaShell: false,
    })
  })
})
