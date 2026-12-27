import { describe, expect, it } from 'vitest'
import { AGENT_A, CLIENT_CODE, requestFor, runApproved, setup } from './helpers.ts'

const HOST = 'return { apply() {} }'

describe('dynamic Plugin versions', () => {
  it('keeps currentPackageId when an update fails and clears nextPackageId after rollback', async () => {
    const harness = await setup()
    const { runner } = harness
    const first = runner.define({
      sessionId: AGENT_A.id,
      plugin: { kind: 'new', idPrefix: 'clock' },
      name: 'clock v1',
      purpose: 'show time',
      code: { host: HOST },
    })
    await expect(runApproved(harness, first.pluginId, first.packageId)).resolves.toMatchObject({ ok: true })

    const second = runner.define({
      sessionId: AGENT_A.id,
      plugin: { kind: 'existing', pluginId: first.pluginId },
      name: 'clock v2',
      purpose: 'show time',
      code: { host: 'throw new Error("broken update")' },
    })
    await expect(runApproved(harness, first.pluginId, second.packageId, 'update'))
      .resolves.toMatchObject({ ok: false, reason: 'host-half-failed' })
    expect(runner.inventory()[0]).toMatchObject({
      currentPackageId: first.packageId,
      nextPackageId: second.packageId,
    })
    expect(runner.inventory()[0]?.activeRun).toBeUndefined()

    await expect(runApproved(harness, first.pluginId, first.packageId)).resolves.toMatchObject({ ok: true })
    expect(runner.inventory()[0]).toMatchObject({
      currentPackageId: first.packageId,
      activeRun: { packageId: first.packageId },
    })
    expect(runner.inventory()[0]?.nextPackageId).toBeUndefined()
  })

  it('cancels and retracts a Host activation owned by the pending approval', async () => {
    const { runner, gateway } = await setup()
    const defined = runner.define({
      sessionId: AGENT_A.id,
      plugin: { kind: 'new', idPrefix: 'panel' },
      name: 'panel',
      purpose: 'render a panel',
      code: { host: HOST, client: CLIENT_CODE },
    })
    const controller = new AbortController()
    const pending = runner.run(AGENT_A, defined.pluginId, defined.packageId, 'run', controller.signal)
    await Promise.resolve()
    const request = gateway.events.find(([event]) => event === 'cordis/request-run')?.[1]
    expect(request).toBeDefined()
    const approval = request as {
      requestId: Parameters<typeof runner.runHostHalf>[4]
    }
    await expect(runner.runHostHalf(
      AGENT_A,
      defined.pluginId,
      defined.packageId,
      'run',
      approval.requestId,
    )).resolves.toMatchObject({ ok: true, startedHere: true })

    controller.abort()

    await expect(pending).resolves.toMatchObject({ ok: true, status: 'awaiting-approval' })
    expect(runner.inventory()[0]?.activeRun).toBeDefined()
    await runner.stop(AGENT_A, defined.pluginId)
    expect(runner.inventory()[0]?.activeRun).toBeUndefined()
  })

  it('does not stop an existing Host run when an attaching page fails to load Client code', async () => {
    const { runner } = await setup()
    const defined = runner.define({
      sessionId: AGENT_A.id,
      plugin: { kind: 'new', idPrefix: 'panel' },
      name: 'panel',
      purpose: 'render a panel',
      code: { host: HOST, client: CLIENT_CODE },
    })
    const first = await runner.runHostHalf(AGENT_A, defined.pluginId, defined.packageId, 'run', null)
    expect(first).toMatchObject({ ok: true, startedHere: true })
    if (!first.ok) throw new Error(first.message)
    await expect(runner.settleUserRun(AGENT_A, defined.pluginId, {
      ok: true,
      pluginRunId: first.pluginRunId,
    })).resolves.toMatchObject({ ok: true })

    const attached = await runner.runHostHalf(AGENT_A, defined.pluginId, defined.packageId, 'run', null)
    expect(attached).toMatchObject({ ok: true, startedHere: false })
    if (!attached.ok) throw new Error(attached.message)
    await expect(runner.settleUserRun(AGENT_A, defined.pluginId, {
      ok: false,
      reason: 'client-half-failed',
      pluginRunId: attached.pluginRunId,
      startedHere: attached.startedHere,
      message: 'this page cannot load it',
    })).resolves.toMatchObject({ ok: false, reason: 'client-half-failed' })

    expect(runner.inventory()[0]?.activeRun).toEqual({
      packageId: defined.packageId,
      pluginRunId: first.pluginRunId,
    })
  })

  it.each([
    ['host-only', { host: HOST }],
    ['with a browser half', { host: HOST, client: CLIENT_CODE }],
  ] as const)('asks again for every new Package of an approved Plugin (%s)', async (_shape, code) => {
    const harness = await setup()
    const { runner, gateway } = harness
    const first = runner.define({
      sessionId: AGENT_A.id,
      plugin: { kind: 'new', idPrefix: 'clock' },
      name: 'clock v1',
      purpose: 'show time',
      code,
    })
    await runner.run(AGENT_A, first.pluginId, first.packageId, 'run')
    const firstRequest = requestFor(gateway, first.pluginId)
    expect(firstRequest.requiresApproval).toBe(true)
    // A page that still sends the retired "approve future versions" flag gets
    // no wider grant than this one Package.
    // Simulates an old page sending the removed flag; the Remote layer ignores extra arguments.
    const approveWithStaleFlag = runner.runHostHalf.bind(runner) as (...args: unknown[]) => ReturnType<typeof runner.runHostHalf>
    const half = await approveWithStaleFlag(AGENT_A, first.pluginId, first.packageId, 'run', firstRequest.requestId, true)
    if (!half.ok) throw new Error(half.message)
    await runner.resolveRequestRun(firstRequest.requestId, { ok: true, pluginRunId: half.pluginRunId })
    expect(runner.inventory()[0]?.currentPackageId).toBe(first.packageId)

    const second = runner.define({
      sessionId: AGENT_A.id,
      plugin: { kind: 'existing', pluginId: first.pluginId },
      name: 'clock v2',
      purpose: 'show time',
      code,
    })
    const receipt = await runner.run(AGENT_A, first.pluginId, second.packageId, 'update')

    // The model wrote v2 after the user looked at v1, so v2 is a new decision.
    expect(receipt).toMatchObject({ ok: true, status: 'awaiting-approval', packageId: second.packageId })
    expect(requestFor(gateway, first.pluginId)).toMatchObject({
      packageId: second.packageId,
      requiresApproval: true,
    })
    expect(runner.inventory()[0]).toMatchObject({
      currentPackageId: first.packageId,
      activeRun: { packageId: first.packageId },
      latestRun: { packageId: second.packageId, status: 'awaiting-approval' },
    })
  })

  it('does not ask again to rerun the exact Package the user already approved', async () => {
    const harness = await setup()
    const { runner, gateway } = harness
    const defined = runner.define({
      sessionId: AGENT_A.id,
      plugin: { kind: 'new', idPrefix: 'clock' },
      name: 'clock',
      purpose: 'show time',
      code: { host: HOST },
    })
    await expect(runApproved(harness, defined.pluginId, defined.packageId)).resolves.toMatchObject({ ok: true })
    await runner.stop(AGENT_A, defined.pluginId)

    await expect(runner.run(AGENT_A, defined.pluginId, defined.packageId, 'run'))
      .resolves.toMatchObject({ ok: true, status: 'starting' })
    expect(requestFor(gateway, defined.pluginId)).toMatchObject({ requiresApproval: false, hasClientHalf: false })
  })
})
