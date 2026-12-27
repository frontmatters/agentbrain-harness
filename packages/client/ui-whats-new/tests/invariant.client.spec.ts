import { Context } from '@agentbrain-harness/cordis'
import InvariantRegistry from '@agentbrain-harness/invariants'
import { describe, expect, it } from 'vitest'
import * as WhatsNewInvariant from '../src/invariant.ts'

describe('ui-whats-new invariant companion', () => {
  it('reserves package ownership with an empty installer', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry, { enabled: true })

    await expect(ctx.plugin(WhatsNewInvariant).await()).resolves.toBeDefined()
  })
})
