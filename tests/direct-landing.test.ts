import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { PromptOrigin } from 'claude-code'

import { AGENT_MERGE_REFUSAL, MERGE_ASK_REFUSAL, MERGE_TARGET_REFUSAL } from '../hooks/mods/commit-approval'
import { FORCE_REFUSAL, MERGE_REFUSAL, PLAIN_REFUSAL, SCHEDULED_MERGE_REFUSAL, TURN_MERGE_REFUSAL } from '../hooks/mods/commit-guard'
import { PULL_REQUEST_ROUTE_REFUSAL, classicRulesOf, combinedRulesOf, rulesBeforeClassicOf } from '../hooks/mods/branch-rules'
import type { Bench } from './bench'
import { ASKS, HOME, PERSON, bench, start } from './bench'

const DIRECT_URL = 'git@github.com:o/direct.git'
const GATED_URL = 'git@github.com:o/gated.git'
const ALLOW = { behavior: 'allow' }
const PEER: PromptOrigin = { kind: 'peer' }
const REPORT: PromptOrigin = { kind: 'task-notification' }

type Branch = { protected: boolean; rules: string[]; classic?: 'none' | 'reviews' | 'checks' | 'unreadable' }
type Hub = { repos: Record<string, { default: string; branches: Record<string, Branch> }>; isOffline: boolean; failing: Set<string>; asked: string[] }

const read = (exitCode: number, body: unknown) => ({ exitCode, stdout: typeof body === 'string' ? body : JSON.stringify(body) })

const DIRECT: Branch = { protected: true, rules: ['deletion', 'non_fast_forward'] }
const RULESET_PR: Branch = { protected: true, rules: ['deletion', 'pull_request'] }
const CLASSIC_PR: Branch = { protected: true, rules: [], classic: 'reviews' }

function hub(b: Bench): Hub {
  const h: Hub = {
    repos: { 'o/direct': { default: 'main', branches: { main: DIRECT } }, 'o/gated': { default: 'main', branches: { main: RULESET_PR } } },
    isOffline: false,
    failing: new Set(),
    asked: [],
  }
  const beneath = b.run
  b.run = (argv, init) => {
    if (argv[0] !== 'gh') return beneath?.(argv, init)
    const path = argv[2] ?? ''
    h.asked.push(argv.join(' '))
    if (h.isOffline) throw new Error('offline')
    if (argv[1] !== 'api' || argv[3] !== '--hostname' || argv[4] !== 'github.com' || h.failing.has(path)) return read(1, { message: 'Server Error', status: '500' })
    const match = /^repos\/([^/]+\/[^/]+)(?:\/(branches|rules\/branches)\/(.+?))?(\/protection)?$/.exec(path)
    const repo = match === null ? undefined : h.repos[match[1] as string]
    if (match === null || repo === undefined) return read(1, { message: 'Not Found', status: '404' })
    if (match[2] === undefined) return argv[5] === '--jq' && argv[6] === '.default_branch' ? read(0, `${repo.default}\n`) : read(1, { message: 'Not Found', status: '404' })
    const branch = repo.branches[match[3] as string]
    if (branch === undefined) return read(1, { message: 'Branch not found', status: '404' })
    if (match[4] !== undefined) {
      if (branch.classic === 'unreadable') return read(1, { message: 'Not Found', status: '404' })
      if (branch.classic === undefined || branch.classic === 'none') return read(1, { message: 'Branch not protected', status: '404' })
      const url = `https://api.github.com/${path}`
      return read(0, branch.classic === 'reviews' ? { url, required_pull_request_reviews: { required_approving_review_count: 1 } } : { url, required_status_checks: { contexts: [] } })
    }
    if (match[2] === 'branches') return read(0, { name: match[3], protected: branch.protected })
    return read(0, branch.rules.map(type => ({ type, ruleset_id: 1 })))
  }
  return h
}

const onMain = (url: string) => ({ head: 'c1', pushed: 'c1', branch: 'main', originHead: 'main', originUrl: url })
const onFeature = (url: string) => ({ head: 'c1', pushed: 'c1', branch: 'feat', originHead: 'main', originUrl: url })

async function bash($: Engine, b: Bench, command: string, agentId?: string): Promise<string | undefined> {
  const before = b.calls.filter(call => call.tool === 'Bash').length
  const result = await $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) } as never)
  expect([command, b.calls.filter(call => call.tool === 'Bash').length > before]).toEqual([command, result.deny === undefined])
  return result.deny
}

async function asked($: Engine, command: string): Promise<unknown> {
  const result = await $.classic.PermissionRequest({ hook_event_name: 'PermissionRequest', session_id: 's', transcript_path: '/t.jsonl', cwd: '/repo', tool_name: 'Bash', tool_input: { command } } as never)
  return (result as { decision?: unknown }).decision
}

const dialogs = (b: Bench): number => b.inputs.filter(input => input.tool === 'AskUserQuestion').length

async function session($: Engine, on: Parameters<typeof bench>[0], url: string, origin: PromptOrigin = PERSON, options: Parameters<typeof bench>[1] = {}, isInteractive = true): Promise<{ b: Bench; h: Hub }> {
  const b = bench(on, options)
  b.repos['/repo'] = onMain(url)
  b.trees['/repo'] = ''
  const h = hub(b)
  await $.session.start(start(isInteractive))
  await $.prompt.submit({ text: 'look this over', wait: false, origin })
  return { b, h }
}

const question = (text: string, labels: string[]) => ({ question: text, header: 'Q', options: labels.map(label => ({ label, description: label })), multiSelect: false })
const PR_QUESTION = question('Merge pull request #12 (fix/x) into main?', ['Merge it', 'Open a PR'])

const FREE_LINES = ['gh pr merge 12', 'gh pr merge 12 --squash --delete-branch', 'gh pr merge', 'git merge feat', 'git merge --no-ff feat', 'git pull', 'git pull origin feat']

describe('the branch rules GitHub reports decide direct, pull request or unknown', () => {
  const branch = (protectedValue: unknown) => read(0, { name: 'main', protected: protectedValue })
  const rules = (types: string[]) => read(0, types.map(type => ({ type })))

  test('a pull_request rule from a ruleset requires a pull request, whatever else applies', () => {
    expect(rulesBeforeClassicOf(branch(true), rules(['deletion', 'pull_request']))).toBe('pull-request')
    expect(rulesBeforeClassicOf(branch(false), rules(['pull_request']))).toBe('pull-request')
  })

  test('an unprotected branch with no pull_request rule is direct, and a protected one needs the classic read', () => {
    expect(rulesBeforeClassicOf(branch(false), rules([]))).toBe('direct')
    expect(rulesBeforeClassicOf(branch(true), rules(['deletion', 'non_fast_forward']))).toBe('classic')
  })

  test('a failed or unclear read of either endpoint is unknown', () => {
    expect(rulesBeforeClassicOf(undefined, rules([]))).toBe('unknown')
    expect(rulesBeforeClassicOf(branch(false), undefined)).toBe('unknown')
    expect(rulesBeforeClassicOf(read(1, { message: 'Not Found' }), rules([]))).toBe('unknown')
    expect(rulesBeforeClassicOf(branch(false), read(1, []))).toBe('unknown')
    expect(rulesBeforeClassicOf(branch('yes'), rules([]))).toBe('unknown')
    expect(rulesBeforeClassicOf(read(0, 'not json'), rules([]))).toBe('unknown')
    expect(rulesBeforeClassicOf(branch(false), read(0, { type: 'pull_request' }))).toBe('unknown')
    expect(rulesBeforeClassicOf(branch(false), read(0, [{ kind: 'pull_request' }]))).toBe('unknown')
  })

  test('classic protection requires a pull request only with required reviews, and an unreadable one is unknown', () => {
    expect(classicRulesOf(read(1, { message: 'Branch not protected', status: '404' }))).toBe('direct')
    expect(classicRulesOf(read(0, { url: 'u', required_pull_request_reviews: { required_approving_review_count: 0 } }))).toBe('pull-request')
    expect(classicRulesOf(read(0, { url: 'u', required_status_checks: {} }))).toBe('direct')
    expect(classicRulesOf(read(0, { url: 'u', required_pull_request_reviews: null }))).toBe('direct')
    expect(classicRulesOf(read(0, { required_status_checks: {} }))).toBe('unknown')
    expect(classicRulesOf(read(1, { message: 'Not Found', status: '404' }))).toBe('unknown')
    expect(classicRulesOf(read(1, { message: 'Must have admin rights to Repository.', status: '403' }))).toBe('unknown')
    expect(classicRulesOf(read(1, 'gh: error'))).toBe('unknown')
    expect(classicRulesOf(undefined)).toBe('unknown')
  })

  test('several branches combine: a pull request anywhere wins, then any unknown', () => {
    expect(combinedRulesOf(['direct', 'pull-request', 'unknown'])).toBe('pull-request')
    expect(combinedRulesOf(['direct', 'unknown'])).toBe('unknown')
    expect(combinedRulesOf(['direct', 'direct'])).toBe('direct')
    expect(combinedRulesOf([])).toBe('unknown')
  })
})

describe('AC1: in a direct repository, Mike\'s session merges, pulls and lands with no question', () => {
  for (const line of FREE_LINES) {
    test(`${JSON.stringify(line)} runs with no pick, no request and no dialog`, async ($, on) => {
      const { b, h } = await session($, on, DIRECT_URL)
      expect(await bash($, b, line)).toBeUndefined()
      expect(dialogs(b)).toBe(0)
      expect(h.asked.length).toBeGreaterThan(0)
      expect(h.asked.every(call => call.includes('repos/o/direct') && call.includes('--hostname github.com'))).toBe(true)
    })
  }

  test('a plain gh pr merge opens no permission prompt, and a merge pick stays unused', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL)
    for (const line of ['gh pr merge 12', 'gh pr merge 12 --squash', 'git commit -m "fix: 🐛 X." && gh pr merge 12']) expect([line, await asked($, line)]).toEqual([line, ALLOW])
    b.pick = 'Merge it'
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [PR_QUESTION] } as never)).deny).toBeUndefined()
    expect(await bash($, b, 'gh pr merge 77')).toBeUndefined()
    expect(await bash($, b, 'gh pr merge 12')).toBeUndefined()
  })

  test('a repository with no remote at all counts as direct', async ($, on) => {
    const { b, h } = await session($, on, DIRECT_URL)
    b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'main' }
    expect(await bash($, b, 'git merge feat')).toBeUndefined()
    expect(h.asked).toEqual([])
  })

  test('a classic protection with no required reviews is direct', async ($, on) => {
    const { b, h } = await session($, on, DIRECT_URL)
    h.repos['o/direct'] = { default: 'main', branches: { main: { protected: true, rules: [], classic: 'checks' } } }
    expect(await bash($, b, 'git merge feat')).toBeUndefined()
  })

  test('a line that lands nothing on the default branch asks GitHub nothing', async ($, on) => {
    const { b, h } = await session($, on, DIRECT_URL)
    for (const line of ['git status', 'git commit -m "fix: 🐛 X."', 'git log --oneline -3']) expect(await bash($, b, line)).toBeUndefined()
    b.repos['/repo'] = onFeature(DIRECT_URL)
    expect(await bash($, b, 'git merge origin/main')).toBeUndefined()
    expect(h.asked).toEqual([])
  })

  test('a merge on a line that also switches the branch is not freed', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL)
    expect(await bash($, b, 'git switch main && git merge feat')).toMatch(ASKS.merge)
    expect(await bash($, b, 'git merge feat && git branch -d feat')).toBeUndefined()
  })
})

describe('AC2: the same holds in a turn a sub-agent\'s report or a peer session opened', () => {
  for (const [name, origin] of [['report', REPORT], ['peer', PEER]] as const) {
    for (const line of FREE_LINES) {
      test(`a ${name} turn: ${JSON.stringify(line)} runs with no question`, async ($, on) => {
        const { b } = await session($, on, DIRECT_URL, origin)
        expect(await bash($, b, line)).toBeUndefined()
        expect(dialogs(b)).toBe(0)
      })
    }

    test(`a ${name} turn: a plain gh pr merge opens no permission prompt`, async ($, on) => {
      await session($, on, DIRECT_URL, origin)
      expect(await asked($, 'gh pr merge 12')).toEqual(ALLOW)
    })
  }

  test('a peer turn: a merge onto a feature branch of a direct repository runs too', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL, PEER)
    b.repos['/repo'] = onFeature(DIRECT_URL)
    expect(await bash($, b, 'git merge origin/main')).toBeUndefined()
  })
})

describe('AC3: where GitHub requires a pull request, work lands only through one, and its merge needs Mike', () => {
  for (const [name, rules] of [['a ruleset', RULESET_PR], ['classic protection', CLASSIC_PR]] as const) {
    for (const origin of [PERSON, PEER]) {
      test(`${name}, ${origin.kind}: a local merge and a pull into the default branch are refused with the pull request route`, async ($, on) => {
        const { b, h } = await session($, on, GATED_URL, origin)
        h.repos['o/gated'] = { default: 'main', branches: { main: rules } }
        for (const line of ['git merge feat', 'git merge --squash feat', 'git pull origin feat']) expect([line, await bash($, b, line)]).toEqual([line, PULL_REQUEST_ROUTE_REFUSAL])
      })
    }

    test(`${name}: a local merge pick or a typed request does not let a local merge run`, async ($, on) => {
      const { b, h } = await session($, on, GATED_URL)
      h.repos['o/gated'] = { default: 'main', branches: { main: rules } }
      b.pick = 'Merge it into main locally'
      expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [question('How should feat land on main?', ['Open a pull request', 'Merge it into main locally'])] } as never)).deny).toBeUndefined()
      expect(await bash($, b, 'git merge feat')).toBe(PULL_REQUEST_ROUTE_REFUSAL)
      await $.prompt.submit({ text: 'merge feat into main', wait: false, origin: PERSON })
      expect(await bash($, b, 'git merge feat')).toBe(PULL_REQUEST_ROUTE_REFUSAL)
    })
  }

  test('a pull request merge without approval asks, a matching pick runs it once, and the prompt stays', async ($, on) => {
    const { b } = await session($, on, GATED_URL)
    expect(await bash($, b, 'gh pr merge 12')).toMatch(ASKS.merge)
    expect(await asked($, 'gh pr merge 12')).toBeUndefined()
    b.pick = 'Merge it'
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [PR_QUESTION] } as never)).deny).toBeUndefined()
    expect(await bash($, b, 'gh pr merge 99')).toBe(MERGE_TARGET_REFUSAL)
    expect(await asked($, 'gh pr merge 12')).toEqual(ALLOW)
    expect(await bash($, b, 'gh pr merge 12')).toBeUndefined()
    expect(await bash($, b, 'gh pr merge 12')).toMatch(ASKS.merge)
  })

  test('a peer turn: a pull request merge is refused without a pick and runs with one', async ($, on) => {
    const { b } = await session($, on, GATED_URL, PEER)
    expect(await bash($, b, 'gh pr merge 12')).toBe(TURN_MERGE_REFUSAL.deny)
    b.pick = 'Merge it'
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [PR_QUESTION] } as never)).deny).toBeUndefined()
    expect(await bash($, b, 'gh pr merge 12')).toBeUndefined()
  })

  test('a catch-up of the default branch from its own upstream still runs', async ($, on) => {
    const { b } = await session($, on, GATED_URL)
    b.repos['/repo'] = { ...onMain(GATED_URL), remote: 'origin', upstream: 'refs/remotes/origin/main', fetchSpec: '+refs/heads/*:refs/remotes/origin/*', pullRebase: 'false' }
    expect(await bash($, b, 'git pull')).toBeUndefined()
    expect(await bash($, b, 'git pull origin main')).toBeUndefined()
    expect(await bash($, b, 'git merge feat')).toBe(PULL_REQUEST_ROUTE_REFUSAL)
  })
})

describe('AC4: when the rules are unknown, the gate asks as in 0.75.1', () => {
  const UNKNOWN: readonly [string, (h: Hub, b: Bench) => void][] = [
    ['offline', h => { h.isOffline = true }],
    ['a failing rules read', h => h.failing.add('repos/o/direct/rules/branches/main')],
    ['a failing branch read', h => h.failing.add('repos/o/direct/branches/main')],
    ['a repository with no access', h => { delete h.repos['o/direct'] }],
    ['classic protection that cannot be read', h => { h.repos['o/direct'] = { default: 'main', branches: { main: { protected: true, rules: [], classic: 'unreadable' } } } }],
    ['an origin whose URL changed since the session saw it', (_h, b) => { b.repos['/repo'] = onMain(GATED_URL) }],
  ]
  for (const [name, make] of UNKNOWN) {
    test(`${name}: a local merge and a pull request merge ask, and a pick still lets the merge run`, async ($, on) => {
      const { b, h } = await session($, on, DIRECT_URL)
      await bash($, b, 'git status')
      make(h, b)
      expect(await bash($, b, 'git merge feat')).toMatch(ASKS.merge)
      expect(await bash($, b, 'gh pr merge 12')).toMatch(ASKS.merge)
      b.pick = 'Merge it'
      expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [PR_QUESTION] } as never)).deny).toBeUndefined()
      expect(await bash($, b, 'gh pr merge 12')).toBeUndefined()
    })
  }

  test('a failing read of the default branch name makes a pull request merge ask', async ($, on) => {
    const { b, h } = await session($, on, DIRECT_URL)
    h.failing.add('repos/o/direct')
    expect(await bash($, b, 'gh pr merge 12')).toMatch(ASKS.merge)
  })

  test('an origin that is no GitHub repository makes a local merge and a pull request merge ask, and asks GitHub nothing', async ($, on) => {
    const { b, h } = await session($, on, '/srv/git/r.git')
    expect(await bash($, b, 'git merge feat')).toMatch(ASKS.merge)
    expect(await bash($, b, 'gh pr merge 12')).toMatch(ASKS.merge)
    expect(h.asked).toEqual([])
  })

  test('a peer turn: an unknown repository refuses the merge as before', async ($, on) => {
    const { b, h } = await session($, on, DIRECT_URL, PEER)
    h.isOffline = true
    expect(await bash($, b, 'gh pr merge 12')).toBe(TURN_MERGE_REFUSAL.deny)
    expect(await bash($, b, 'git merge feat')).toBe(MERGE_ASK_REFUSAL)
  })

  test('a failed read is not remembered: the next line reads again and runs once GitHub answers', async ($, on) => {
    const { b, h } = await session($, on, DIRECT_URL)
    h.isOffline = true
    expect(await bash($, b, 'git merge feat')).toMatch(ASKS.merge)
    h.isOffline = false
    expect(await bash($, b, 'git merge feat')).toBeUndefined()
  })

  test('a GitHub merge the gate cannot place in a repository asks', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL)
    expect(await bash($, b, 'gh pr merge https://example.com/o/direct/pull/12')).toMatch(ASKS.merge)
    expect(await bash($, b, 'git -C rel merge feat')).toMatch(ASKS.merge)
  })
})

describe('AC5: sub-agents, unattended runs, the pipeline and scheduled turns gain nothing, in a direct repository too', () => {
  test('a sub-agent is refused a merge into the default branch and a pull request merge', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL)
    expect(await bash($, b, 'git merge feat', 'a1')).toBe(AGENT_MERGE_REFUSAL)
    expect(await bash($, b, 'git pull', 'a1')).toBe(AGENT_MERGE_REFUSAL)
    expect(await bash($, b, 'gh pr merge 12', 'a1')).toBe(MERGE_REFUSAL.deny)
  })

  test('a scheduled turn is refused both', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL, { kind: 'scheduled-trigger' })
    expect(await bash($, b, 'git merge feat')).toBe(AGENT_MERGE_REFUSAL)
    expect(await bash($, b, 'gh pr merge 12')).toBe(SCHEDULED_MERGE_REFUSAL.deny)
  })

  for (const [name, options] of [
    ['the pipeline', { env: { HOME, WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
    ['an --agent run', { env: { HOME, CLAUDE_CODE_AGENT: 'watson' } }],
  ] as const) {
    test(`${name} is refused both`, async ($, on) => {
      const { b } = await session($, on, DIRECT_URL, { kind: 'sdk' }, options)
      expect(await bash($, b, 'git merge feat')).toBe(AGENT_MERGE_REFUSAL)
      expect(await bash($, b, 'gh pr merge 12')).toBe(MERGE_REFUSAL.deny)
    })
  }

  test('a -p run is refused both', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL, { kind: 'sdk' }, {}, false)
    expect(await bash($, b, 'git merge feat')).toBe(AGENT_MERGE_REFUSAL)
    expect(await bash($, b, 'gh pr merge 12')).toBe(MERGE_REFUSAL.deny)
  })
})

describe('AC6: the repository merged into decides, through -R, a URL, -C or a moved shell', () => {
  test('-R and a pull request URL name the repository whose rules apply', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL)
    expect(await bash($, b, 'gh pr merge 12 -R o/gated')).toMatch(ASKS.merge)
    expect(await bash($, b, 'gh pr merge https://github.com/o/gated/pull/12')).toMatch(ASKS.merge)
    expect(await bash($, b, 'gh pr merge 12 -R o/direct')).toBeUndefined()
  })

  test('from a gated repository, -R and a URL into a direct one run free', async ($, on) => {
    const { b } = await session($, on, GATED_URL)
    expect(await bash($, b, 'gh pr merge 12')).toMatch(ASKS.merge)
    expect(await bash($, b, 'gh pr merge 12 -R o/direct')).toBeUndefined()
    expect(await bash($, b, 'gh pr merge https://github.com/o/direct/pull/12')).toBeUndefined()
  })

  test('git -C names the repository a local merge lands in', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL)
    b.repos['/other'] = onMain(GATED_URL)
    expect(await bash($, b, 'git -C /other merge feat')).toBe(PULL_REQUEST_ROUTE_REFUSAL)
    expect(await bash($, b, 'git -C /repo merge feat')).toBeUndefined()
  })

  test('a shell that moved to another repository merges by that repository\'s rules', async ($, on) => {
    const { b } = await session($, on, GATED_URL)
    b.repos['/other'] = onMain(DIRECT_URL)
    b.cwd = '/other'
    expect(await bash($, b, 'git merge feat')).toBeUndefined()
    expect(await bash($, b, 'gh pr merge 12')).toBeUndefined()
    b.cwd = '/repo'
    expect(await bash($, b, 'git merge feat')).toBe(PULL_REQUEST_ROUTE_REFUSAL)
  })
})

describe('AC7: the actions Mike left out keep their rules in a direct repository', () => {
  test('a force push, a rebase, a reset, a release, an API write, a GraphQL merge and a gh alias are refused or ask as before', async ($, on) => {
    const { b } = await session($, on, DIRECT_URL)
    expect(await bash($, b, 'git push --force origin main')).toBe(FORCE_REFUSAL.deny)
    expect(await bash($, b, 'git rebase feat')).toMatch(ASKS.rewrite)
    expect(await bash($, b, 'git branch -f main feat')).toMatch(ASKS.reset)
    expect(await bash($, b, 'git pull --rebase')).toMatch(ASKS.rewrite)
    expect(await bash($, b, 'gh release create v1.0.0')).toMatch(ASKS.release)
    expect(await bash($, b, 'gh api -X PUT repos/o/direct/contents/f -f message=x -f branch=main')).toMatch(ASKS.api)
    expect(await bash($, b, 'gh alias set co "pr checkout"')).toMatch(ASKS.alias)
    expect(await bash($, b, "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'")).toBe(PLAIN_REFUSAL.deny)
    expect(await bash($, b, 'git fetch origin main:main')).toMatch(ASKS.reset)
  })
})

describe('AC9: a free merge that names its repository opens no permission prompt', () => {
  const NAMED = ['gh pr merge 12 -R o/direct', 'gh pr merge 12 --repo o/direct', 'gh pr merge 12 --repo=o/direct --squash', 'gh pr merge https://github.com/o/direct/pull/12', 'gh pr merge -R o/direct -d 12']
  for (const [name, origin] of [['Mike', PERSON], ['report', REPORT], ['peer', PEER]] as const) {
    for (const url of [DIRECT_URL, GATED_URL]) {
      test(`a ${name} turn in ${url}: each named form runs and its prompt is answered`, async ($, on) => {
        const { b } = await session($, on, url, origin)
        for (const line of NAMED) {
          expect([line, await asked($, line)]).toEqual([line, ALLOW])
          expect([line, await bash($, b, line)]).toEqual([line, undefined])
        }
        expect(dialogs(b)).toBe(0)
      })
    }
  }
})

describe('AC10: the prompt stays where the merge is not judged direct, or goes beyond an ordinary merge', () => {
  test('pull-request, unknown and mixed lines get no automatic allow', async ($, on) => {
    await session($, on, DIRECT_URL)
    for (const line of [
      'gh pr merge 12 -R o/gated',
      'gh pr merge https://github.com/o/gated/pull/12',
      'gh pr merge 12 -R o/missing',
      'gh pr merge 12 -R o/direct && gh pr merge 13 -R o/gated',
      'gh pr merge 12 && gh pr merge 13 -R o/gated',
      'gh pr merge 12 -R o/direct -R o/gated',
      'gh pr merge 12 -R "$REPO"',
      'GH_REPO=o/direct gh pr merge 12',
    ]) expect([line, await asked($, line)]).toEqual([line, undefined])
  })

  test('--admin and --auto keep their prompt, in the plain form and the named one', async ($, on) => {
    await session($, on, DIRECT_URL)
    for (const line of ['gh pr merge 12 --admin', 'gh pr merge 12 --auto', 'gh pr merge 12 -R o/direct --admin', 'gh pr merge https://github.com/o/direct/pull/12 --auto']) {
      expect([line, await asked($, line)]).toEqual([line, undefined])
    }
  })

  test('offline, a named merge into a direct repository keeps its prompt', async ($, on) => {
    const { h } = await session($, on, DIRECT_URL)
    h.isOffline = true
    expect(await asked($, 'gh pr merge 12 -R o/direct')).toBeUndefined()
  })

  test('an approved named merge into a pull-request repository keeps its prompt, as in 0.75.1', async ($, on) => {
    const { b } = await session($, on, GATED_URL)
    b.pick = 'Merge it'
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [question('Merge pull request o/gated#12 into main?', ['Merge it', 'Open a PR'])] } as never)).deny).toBeUndefined()
    expect(await asked($, 'gh pr merge 12 -R o/gated')).toBeUndefined()
  })

  test('an unattended run\'s or a sub-agent\'s named merge gets no automatic allow', async ($, on) => {
    await session($, on, DIRECT_URL, { kind: 'sdk' }, {}, false)
    expect(await asked($, 'gh pr merge 12 -R o/direct')).toBeUndefined()
    const agent = await $.classic.PermissionRequest({ agent_id: 'a1', hook_event_name: 'PermissionRequest', session_id: 's', transcript_path: '/t.jsonl', cwd: '/repo', tool_name: 'Bash', tool_input: { command: 'gh pr merge 12 -R o/direct' } } as never)
    expect((agent as { decision?: unknown }).decision).toBeUndefined()
  })
})
