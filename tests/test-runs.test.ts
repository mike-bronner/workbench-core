import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { HOME, bench, start } from './bench'

const FILES: Record<string, string> = {
  '/repo/scripts/check.sh': 'set -u\nclaude plugin test .\nfor t in hooks/test-*.sh; do bash "$t"; done\n',
  '/repo/run.sh': '#!/bin/bash\nvendor/bin/pest --parallel\n',
  '/repo/run.py': 'import subprocess\nsubprocess.run(["pytest"])\n',
}

const WHOLE_SUITE = [
  'scripts/check.sh',
  'bash scripts/check.sh',
  'claude plugin test .',
  'vendor/bin/pest',
  'php artisan test',
  'npm test',
  'pytest',
  'for t in hooks/test-*.sh; do bash "$t"; done',
  'bash run.sh',
  'python3 run.py',
  'bash missing.sh',
]

const brief = (goal: string): string =>
  `Workdir: /repo\nGoal: ${goal}\nContext: The tree holds the change.\nConstraints:\n- Run no mutation testing of any kind.\nAcceptance:\n- AC1: it holds.\nDone when: it holds.`

async function attended($: Engine, on: Parameters<typeof bench>[0]): Promise<void> {
  const b = bench(on, { env: { HOME }, files: FILES })
  b.scripts['scratch-roots.sh'] = () => '/scratch\n'
  on('agent.spawn', async (_$, e) => ({ model: 'opus', agentId: (e as { description: string }).description }))
  await $.session.start(start())
}

async function refusal($: Engine, command: string, agentId?: string): Promise<string | undefined> {
  return (await $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) } as never)).deny
}

describe('no hook refuses a test run, in a session Mike sits at', () => {
  for (const type of ['workbench-dev-team:watson', 'workbench-dev-team:holmes', 'general-purpose']) {
    test(`a ${type} sub-agent runs the whole suite, the project's check script included`, async ($, on) => {
      await attended($, on)
      expect((await $.agent.spawn({ prompt: brief('Fix the bug.'), subagentType: type, description: 'agent' } as never)).agentId).toBe('agent')
      for (const line of WHOLE_SUITE) expect([line, await refusal($, line, 'agent')]).toEqual([line, undefined])
    })
  }

  test('the main agent runs the whole suite', async ($, on) => {
    await attended($, on)
    for (const line of WHOLE_SUITE) expect([line, await refusal($, line)]).toEqual([line, undefined])
  })
})
