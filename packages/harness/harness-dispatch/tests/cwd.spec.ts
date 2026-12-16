import { describe, expect, it } from 'vitest'
import { pickDispatchDirectory, readSessionDirectoryFacts } from '../src/cwd.ts'

describe('dispatch working directory resolution', () => {
  it('follows the session working directory after a local worktree move', () => {
    const resolved = pickDispatchDirectory(
      { headerCwd: '/project', localCwd: '/project/.worktrees/fix-login' },
      '/host',
    )
    expect(resolved).toMatchObject({ cwd: '/project/.worktrees/fix-login', source: 'session' })
  })

  it('prefers a selected non-local environment directory for SSH worktrees', () => {
    const resolved = pickDispatchDirectory(
      {
        headerCwd: '/project',
        localCwd: '/project',
        environment: { id: 'ssh:devbox', cwd: '/srv/worktrees/fix-login' },
      },
      '/host',
    )
    expect(resolved.cwd).toBe('/srv/worktrees/fix-login')
    expect(resolved.source).toBe('environment')
    expect(resolved.environment).toEqual({ id: 'ssh:devbox', cwd: '/srv/worktrees/fix-login' })
  })

  it('falls back to the header directory and then the host directory', () => {
    expect(pickDispatchDirectory({ headerCwd: '/project' }, '/host')).toMatchObject({
      cwd: '/project',
      source: 'header',
    })
    expect(pickDispatchDirectory({}, '/host')).toMatchObject({ cwd: '/host', source: 'fallback' })
  })

  it('reads the working directory projection from the live session services', () => {
    const session = { header: { cwd: '/project' } }
    const ctx = {
      get(name: string): unknown {
        if (name === 'sessions') return { get: () => session }
        if (name === 'workingDirectory') {
          return { environment: () => undefined, get: () => '/project/.worktrees/topic' }
        }
        return undefined
      },
    }
    expect(readSessionDirectoryFacts(ctx, 's-1')).toEqual({
      headerCwd: '/project',
      localCwd: '/project/.worktrees/topic',
    })
  })

  it('reports a remote environment when the session selected one', () => {
    const session = { header: { cwd: '/project' } }
    const ctx = {
      get(name: string): unknown {
        if (name === 'sessions') return { get: () => session }
        if (name === 'workingDirectory') {
          return {
            environment: () => ({ id: 'ssh:devbox', cwd: '/srv/worktrees/topic' }),
            get: () => '/project',
          }
        }
        return undefined
      },
    }
    expect(pickDispatchDirectory(readSessionDirectoryFacts(ctx, 's-1'), '/host')).toMatchObject({
      cwd: '/srv/worktrees/topic',
      source: 'environment',
    })
  })

  it('returns no facts when the session is not live', () => {
    expect(readSessionDirectoryFacts({ get: () => undefined }, 'missing')).toEqual({})
  })
})
