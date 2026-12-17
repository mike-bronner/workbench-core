// An SDK host a person types into, such as Herdr's agent-chat, declares itself
// with WORKBENCH_ATTENDED_HOST. The engine sees such a chat only as a
// non-interactive SDK session whose turns have the `sdk` origin, so without the
// marker a release Mike asks for there is refused as if a script ran it. With a
// listed name, the session and its own turns are attended, so his request
// approves the release. Every other SDK session keeps its verdict.

import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, PromptOrigin } from 'claude-code'

import { AGENT_RELEASE_REFUSAL } from '../hooks/mods/commit-approval'
import { isAttendedHost, isAttendedPrompt } from '../hooks/mods/lane'
import type { Bench } from './bench'
import { ASKS, HOME, bench, caller, start } from './bench'

const SDK: PromptOrigin = { kind: 'sdk' }
const HERDR = { HOME, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_CODE_CHILD_SESSION: '1', WORKBENCH_ATTENDED_HOST: 'herdr-agent-chat' }

const DEPENDENT = caller((on: On) => {
  on('prompt.submit', async ($, e, next) => {
    await $.fs.write('/answers/unattended', JSON.stringify(await $.workbench.isUnattended().catch(() => 'rejected')))
    return next(e)
  })
})

async function bash($: Engine, b: Bench, command: string, agentId?: string): Promise<string | undefined> {
  const before = b.calls.filter(call => call.tool === 'Bash').length
  const result = await $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) } as never)
  expect([command, b.calls.filter(call => call.tool === 'Bash').length > before]).toEqual([command, result.deny === undefined])
  return result.deny
}

async function chat($: Engine, on: On, env: Record<string, string>, text = 'look this over', origin: PromptOrigin = SDK): Promise<Bench> {
  const b = bench(on, { env })
  b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'main', originHead: 'main', originUrl: 'git@github.com:o/r.git' }
  b.trees['/repo'] = ''
  await $.session.start(start(false))
  await $.prompt.submit({ text, wait: false, origin })
  return b
}

const unattended = (b: Bench): unknown => JSON.parse(b.files.get('/answers/unattended') ?? 'null')

describe('isAttendedHost and isAttendedPrompt: only a listed host name counts', () => {
  test('herdr-agent-chat is a listed host, and no other value is', () => {
    expect(isAttendedHost('herdr-agent-chat')).toBe(true)
    for (const host of [undefined, '', '1', 'true', 'Herdr-Agent-Chat', 'herdr']) expect([host, isAttendedHost(host)]).toEqual([host, false])
  })

  test('an sdk turn is attended only in a listed host, and a scheduled fire never is', () => {
    expect(isAttendedPrompt(SDK, 'go')).toBe(false)
    expect(isAttendedPrompt(SDK, 'go', true)).toBe(true)
    expect(isAttendedPrompt(SDK, '<scheduled-task name="nightly">go', true)).toBe(false)
    expect(isAttendedPrompt({ kind: 'peer' }, 'go', true)).toBe(false)
  })
})

describe('a Herdr agent-chat session is attended, so Mike can ask it to release', () => {
  test('isUnattended answers false for his sdk turn', { plugins: [DEPENDENT] }, async ($, on) => {
    const b = await chat($, on, HERDR)
    expect(unattended(b)).toBe(false)
  })

  test('"commit push and release" approves the bump commit, the push and gh release create', async ($, on) => {
    const b = await chat($, on, HERDR, 'commit push and release')
    expect(await bash($, b, 'git commit -m "chore: 🔖 Bump version to 0.49.0."')).toBeUndefined()
    expect(await bash($, b, 'git push')).toBeUndefined()
    expect(await bash($, b, 'gh release create 0.49.0 --target main --notes x')).toBeUndefined()
  })

  test('with no request, a release line reaches the ask path, and a read-only one runs', async ($, on) => {
    const b = await chat($, on, HERDR)
    expect(await bash($, b, 'gh release create 1.0.0 --notes x')).toMatch(ASKS.release)
    expect(await bash($, b, 'gh release list')).toBeUndefined()
  })

  test('a sub-agent of the chat still cannot release', async ($, on) => {
    const b = await chat($, on, HERDR, 'commit push and release')
    expect(await bash($, b, 'gh release list', 'a1')).toBe(AGENT_RELEASE_REFUSAL)
  })
})

describe('every other SDK session keeps its verdict', () => {
  const LANES: readonly [string, Record<string, string>][] = [
    ['an SDK host with no marker', { HOME, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_CODE_CHILD_SESSION: '1' }],
    ['an SDK host with an unlisted marker', { ...HERDR, WORKBENCH_ATTENDED_HOST: 'other' }],
    ['a top-level --agent run in the chat host', { ...HERDR, CLAUDE_CODE_AGENT: 'workbench-dev-team:watson' }],
    ['a pipeline run in the chat host', { ...HERDR, WORKBENCH_DEV_TEAM_PIPELINE: '1' }],
  ]
  for (const [name, env] of LANES) {
    test(`${name}: unattended, and a requested release is refused`, { plugins: [DEPENDENT] }, async ($, on) => {
      const b = await chat($, on, env, 'commit push and release')
      expect(unattended(b)).toBe(true)
      expect(await bash($, b, 'gh release create 1.0.0 --notes x')).toBe(AGENT_RELEASE_REFUSAL)
    })
  }

  test('a scheduled fire in the chat host is unattended', { plugins: [DEPENDENT] }, async ($, on) => {
    const b = await chat($, on, HERDR, '<scheduled-task name="nightly">go')
    expect(unattended(b)).toBe(true)
  })
})
