import { expect, it } from 'vitest'
import { backgroundNetworkFailure } from '../src/background-network-diagnostic.ts'
it('identifies source and nested transport code without logging sensitive messages', () => {
 const error = new TypeError('fetch failed https://private:password@example.test?token=secret', { cause: Object.assign(new Error('private body'), {code:'ECONNRESET'}) })
 expect(backgroundNetworkFailure('updates', error)).toBe('updates: background request failed (TypeError, Error, ECONNRESET)')
})
it('handles malformed or circular causes without exposing arbitrary code strings', () => {
 const error: any = { name:'Error', code:'https://secret', cause:null }; error.cause=error
 expect(backgroundNetworkFailure('cloud-experiments', error)).toBe('cloud-experiments: background request failed (Error)')
})
