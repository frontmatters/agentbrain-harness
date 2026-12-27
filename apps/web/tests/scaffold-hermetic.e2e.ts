import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {} from '@agentbrain-harness/skill'
import { SessionId } from '@agentbrain-harness/session'
import type {} from '@agentbrain-harness/agent-presets'
import { launchWebScaffold, type WebScaffold } from './scaffold.ts'

async function writeSkill(root: string, name: string): Promise<void> {
  const bundle = join(root, name)
  await mkdir(bundle, { recursive: true })
  await writeFile(join(bundle, 'SKILL.md'), `---
name: ${name}
description: Must not enter the Web replay scaffold
---

Ambient host state.
`)
}

it('isolates replay skill discovery from every ambient host root', async () => {
  const ambient = await mkdtemp(join(tmpdir(), 'abh-web-ambient-skills-'))
  const abhHome = join(ambient, 'abh-home')
  const agentsHome = join(ambient, 'agents-home')
  const bundled = join(ambient, 'bundled')
  // An AgentBrain checkout: its system and local skill roots are default
  // discovery roots, found through $AGENTBRAIN_DIR or ~/agentBrain.
  const agentBrain = join(ambient, 'agentbrain')
  await Promise.all([
    writeSkill(join(abhHome, 'skills'), 'ambient-abh'),
    writeSkill(join(agentsHome, 'skills'), 'ambient-agents'),
    writeSkill(bundled, 'ambient-bundled'),
    writeSkill(join(agentBrain, 'system', 'skills'), 'ambient-agentbrain-system'),
    writeSkill(join(agentBrain, 'local', 'skills'), 'ambient-agentbrain-local'),
  ])

  const originalAbhHome = process.env.ABH_HOME
  const originalAgentsHome = process.env.ABH_AGENTS_HOME
  const originalBundled = process.env.ABH_BUNDLED_SKILL_DIR
  const originalAgentBrain = process.env.AGENTBRAIN_DIR
  process.env.ABH_HOME = abhHome
  process.env.ABH_AGENTS_HOME = agentsHome
  process.env.ABH_BUNDLED_SKILL_DIR = bundled
  process.env.AGENTBRAIN_DIR = agentBrain
  let scaffold: WebScaffold | undefined
  try {
    scaffold = await launchWebScaffold()
    const ctx = scaffold.ctx
    // Local skill discovery belongs to the agent's preset LAYER of the host
    // registry, so the roots under test are only reachable through a composed
    // agent's view — the same scope the gateway's `skill.list` resolves for a
    // browser request about a session.
    const handle = await ctx.agents.create({
      sessionId: SessionId('hermetic-skills'),
      setup: agentCtx => ctx.agentPresets.mount(agentCtx).then(() => undefined),
    })
    try {
      const skills = ctx.get('skills')
      if (skills === undefined) throw new Error('the composition mounts no skill registry')
      const names = (await skills.list({ cwd: scaffold.workspaceCwd, scope: handle.agent })).map(skill => skill.name)
      expect(names).not.toContain('ambient-abh')
      expect(names).not.toContain('ambient-agents')
      expect(names).not.toContain('ambient-bundled')
      expect(names).not.toContain('ambient-agentbrain-system')
      expect(names).not.toContain('ambient-agentbrain-local')
    } finally {
      await handle.dispose()
    }
  } finally {
    try {
      await scaffold?.close()
    } finally {
      if (originalAbhHome === undefined) delete process.env.ABH_HOME
      else process.env.ABH_HOME = originalAbhHome
      if (originalAgentsHome === undefined) delete process.env.ABH_AGENTS_HOME
      else process.env.ABH_AGENTS_HOME = originalAgentsHome
      if (originalBundled === undefined) delete process.env.ABH_BUNDLED_SKILL_DIR
      else process.env.ABH_BUNDLED_SKILL_DIR = originalBundled
      if (originalAgentBrain === undefined) delete process.env.AGENTBRAIN_DIR
      else process.env.AGENTBRAIN_DIR = originalAgentBrain
      await rm(ambient, { recursive: true, force: true })
    }
  }
})
