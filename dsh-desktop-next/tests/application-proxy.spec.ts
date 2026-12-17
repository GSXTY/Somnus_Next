import { describe, expect, it } from 'vitest'
import { configureApplicationProxy } from '../src/application-proxy.ts'

describe('owned application proxy', () => {
  it('explicitly disables Chromium system proxy in default direct mode', async () => {
    const calls: unknown[] = []
    expect(await configureApplicationProxy({ setProxy: async value => { calls.push(value) } }, false)).toBe('direct')
    expect(calls).toEqual([{ mode: 'direct' }])
  })
  it('retains system proxy opt-in and awaits configuration before returning', async () => {
    let complete!: () => void
    let returned = false
    const operation = configureApplicationProxy({ setProxy: () => new Promise(resolve => { complete = resolve }) }, true)
      .then(value => { returned = true; return value })
    await Promise.resolve()
    expect(returned).toBe(false)
    complete()
    expect(await operation).toBe('system')
  })
  it('does not silently claim direct mode when Chromium rejects configuration', async () => {
    await expect(configureApplicationProxy({ setProxy: async () => { throw new Error('configuration failed') } }, false))
      .rejects.toThrow('configuration failed')
  })
})
