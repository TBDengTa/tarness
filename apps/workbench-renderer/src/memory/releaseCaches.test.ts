import { afterEach, describe, expect, it, vi } from 'vitest'

import { registerMemoryRelease, releaseMemoryCaches, startMemoryReleaseBridge } from './releaseCaches'

afterEach(() => {
  delete (globalThis as { ompStudioStorage?: unknown }).ompStudioStorage
  vi.restoreAllMocks()
})

describe('releaseMemoryCaches', () => {
  it('runs every registered release callback even when one fails, and supports unregister', () => {
    const first = vi.fn()
    const broken = vi.fn(() => { throw new Error('broken cache') })
    const third = vi.fn()
    const offFirst = registerMemoryRelease(first)
    const offBroken = registerMemoryRelease(broken)
    const offThird = registerMemoryRelease(third)
    expect(releaseMemoryCaches()).toBe(2)
    expect(first).toHaveBeenCalledTimes(1)
    expect(third).toHaveBeenCalledTimes(1)
    offFirst()
    offBroken()
    offThird()
    expect(releaseMemoryCaches()).toBe(0)
  })

  it('bridges the preload memory-release event and unsubscribes cleanly', () => {
    let listener: (() => void) | undefined
    const unsubscribe = vi.fn(() => { listener = undefined })
    ;(globalThis as { ompStudioStorage?: unknown }).ompStudioStorage = {
      onMemoryRelease: vi.fn((next: () => void) => {
        listener = next
        return unsubscribe
      }),
    }
    const released = vi.fn()
    const off = registerMemoryRelease(released)
    const stop = startMemoryReleaseBridge()
    expect(listener).toBeTypeOf('function')
    listener?.()
    expect(released).toHaveBeenCalledTimes(1)
    stop()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    off()
  })

  it('is a no-op when the desktop bridge is absent', () => {
    const stop = startMemoryReleaseBridge()
    expect(stop).toBeTypeOf('function')
    expect(() => stop()).not.toThrow()
  })
})