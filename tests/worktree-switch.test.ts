import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { SUBAGENT_REFUSAL } from '../hooks/mods/commit-guard'
import { ENTER_WORKTREE_REFUSAL, EXIT_WORKTREE_REFUSAL } from '../hooks/mods/guards'
import type { LedgerEntry } from '../hooks/mods/ledger'
import { LEDGER_RULES } from '../hooks/mods/ledger'
import type { Bench } from './bench'
import { HOME, PERSON, SID, bench, start } from './bench'
import { install, model, rootsOf } from './world'

type Run = NonNullable<Bench['run']>

const UNITS = `${HOME}/Developer/worktrees/repo`
const TREE = `${UNITS}/unit-a`
const TREE_B = `${UNITS}/unit-b`
const TREE_C = `${UNITS}/unit-c`
const LINKED = `${UNITS}/unit-l`
const ALIEN = `${UNITS}/unit-x`
const GONE = `${UNITS}/unit-gone`
const HAND = '/wt'
const CLONE = '/other'
const OUT_TREE = `${HOME}/Developer/worktrees/other/pr-1`
const PAD = `${HOME}/Developer/scratchpad`
const LEDGER = `${HOME}/.claude-workbench/provisioning/ledger.json`
const SUB = 'a5a2f4470341f9233'
const GUARD = 'Provisioning guard (workbench-core)'
const EXIT_KEEP = 'Call ExitWorktree with action "keep" first'

const COMMONS: Record<string, readonly [string, string]> = {
  '/repo': ['/repo', '/repo/.git'],
  [TREE]: [TREE, '/repo/.git'],
  [TREE_B]: [TREE_B, '/repo/.git'],
  [HAND]: [HAND, '/repo/.git'],
  [ALIEN]: [ALIEN, '/other/.git'],
  [CLONE]: [CLONE, '/other/.git'],
  [OUT_TREE]: [OUT_TREE, '/other/.git'],
}

const WORLD = model({
  dirs: [
    '/repo', '/repo/.git', '/repo/build', HAND, CLONE, '/other/.git', '/elsewhere', '/Users', HOME, `${HOME}/Developer`, PAD, `${HOME}/Developer/worktrees`, UNITS, TREE, TREE_B, ALIEN,
    `${HOME}/Developer/worktrees/other`, OUT_TREE,
  ],
  files: ['/repo/build/probe'],
  links: { [LINKED]: '/elsewhere', '/short': UNITS },
  repos: { '/repo': { branches: ['main'], worktrees: [TREE, TREE_B, HAND] } },
})

function world(on: Parameters<typeof bench>[0], extra: Run = () => undefined): Bench {
  const b = bench(on, { env: { HOME } })
  for (const name of ['false-bare.sh', 'session-warmup.sh', 'scratch-roots.sh', 'memory-status.sh']) b.scripts[name] = () => ''
  install(b, WORLD, { roots: rootsOf([PAD]), vault: null })
  const inner = b.run
  const held = new Set<string>()
  b.run = (argv, init) => {
    const lock = argv.at(-1) ?? ''
    if (argv[0] === 'bash' && argv[1] === '-c' && (argv[2] ?? '').includes('dir_lock_take')) {
      if (held.has(lock)) return { exitCode: 1, stdout: '' }
      held.add(lock)
      return { exitCode: 0, stdout: '' }
    }
    if (argv[0] === 'rmdir') return { exitCode: held.delete(lock) ? 0 : 1, stdout: '' }
    const own = extra(argv, init)
    if (own !== undefined) return own
    if (argv[0] === 'git' && argv[1] === '-C' && argv.includes('--show-toplevel') && argv.at(-1) === '--git-common-dir') {
      const repo = COMMONS[argv[2] ?? '']
      return repo === undefined ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: `${repo.join('\n')}\n` }
    }
    return inner?.(argv, init)
  }
  b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'feat/x', originHead: 'main', originUrl: 'git@github.com:o/r.git' }
  b.trees['/repo'] = ''
  return b
}

async function attended($: Engine, on: Parameters<typeof bench>[0], list: readonly LedgerEntry[], root = '/repo', extra?: Run): Promise<Bench> {
  const b = world(on, extra)
  seed(b, list)
  b.root = root
  b.cwd = root
  await $.session.start(start())
  await $.prompt.submit({ text: 'work on the feature', wait: false, origin: PERSON })
  return b
}

const mine = (overrides: Partial<LedgerEntry> = {}): LedgerEntry => ({
  project: '/repo',
  session: SID,
  createdAt: 1,
  unit: 'unit-a',
  worktree: TREE,
  branch: 'unit/a',
  database: 'wt_repo_unit_a_testing',
  connection: '',
  isDatabaseCreated: false,
  start: 'c0',
  ...overrides,
})

const unit = (name: string, path: string, overrides: Partial<LedgerEntry> = {}): LedgerEntry =>
  mine({ unit: name, worktree: path, branch: `unit/${name.slice(5)}`, database: `wt_repo_${name.replace('-', '_')}_testing`, ...overrides })

const review = (): LedgerEntry => mine({ project: CLONE, unit: 'pr-1', worktree: OUT_TREE, branch: 'review/1', database: '' })

const seed = (b: Bench, list: readonly LedgerEntry[]): void => void b.files.set(LEDGER, JSON.stringify({ version: 1, entries: list }))

const entries = (b: Bench): LedgerEntry[] => (JSON.parse(b.files.get(LEDGER) as string) as { entries: LedgerEntry[] }).entries

const switchTo = (b: Bench, path: string): void => {
  b.root = path
  b.cwd = path
}

type Answer = { deny: string | undefined; reached: boolean; context: readonly string[] }

async function call($: Engine, b: Bench, input: Record<string, unknown>): Promise<Answer> {
  const before = b.inputs.length
  const result = await $.tool.call(input as never)
  return { deny: result.deny, reached: b.inputs.length > before, context: result.context ?? [] }
}

const enter = (path?: unknown, extra: Record<string, unknown> = {}) => ({ tool: 'EnterWorktree', ...(path === undefined ? {} : { path }), ...extra })
const bash = (command: string, agentId?: string) => ({ tool: 'Bash', command, ...(agentId === undefined ? {} : { agentId }) })

function expectRefused(answer: Answer, why: string, instruction: string): void {
  expect(answer.reached).toBe(false)
  expect(answer.deny).toContain(GUARD)
  expect(answer.deny).toContain(why)
  expect(answer.deny).toContain(instruction)
}

describe('AC1: EnterWorktree with a path', () => {
  test('runs for the main session into a live unit worktree of this project that its own entry records, and says how to leave', async ($, on) => {
    const b = await attended($, on, [mine()])
    const answer = await call($, b, enter(TREE))
    expect([answer.deny, answer.reached]).toEqual([undefined, true])
    const note = answer.context.join('\n')
    expect(note).toContain(`this session switched into ${TREE}, the unit unit-a of /repo. The guards still treat /repo as this session's project.`)
    expect(note).toContain(`${EXIT_KEEP}, before you switch into another worktree or remove this one, then remove it with git -C /repo worktree remove ${TREE}.`)
  })

  test('without a path, with a name, or with an empty path it is refused as before, with how to make the worktree instead', async ($, on) => {
    const b = await attended($, on, [mine()])
    for (const input of [enter(), enter(undefined, { name: 'feat' }), enter(''), enter(TREE, { name: 'feat' }), enter(42)]) {
      const answer = await call($, b, input)
      expect([input, answer.reached, answer.deny]).toEqual([input, false, ENTER_WORKTREE_REFUSAL])
    }
    expect(ENTER_WORKTREE_REFUSAL).toContain('Make it with git worktree add as below, then call EnterWorktree with path set to the absolute path the add recorded.')
  })

  for (const [name, list, path, why, instruction] of [
    ['a relative path', [mine()], '.claude/worktrees/x', 'which is not an absolute path', 'Call it again with the exact absolute path the worktree add recorded.'],
    ['a path spelled with ..', [mine()], `${UNITS}/x/../unit-a`, 'which is not an absolute path', 'Call it again with the exact absolute path'],
    ['a path the ledger does not hold', [mine()], TREE_B, `the provisioning ledger holds no unit worktree ${TREE_B} for this project`, 'Make the worktree with git -C /repo worktree add -b <branch> <path> as below'],
    ['a hand-made worktree', [mine()], HAND, `the provisioning ledger holds no unit worktree ${HAND} for this project`, 'Work in a worktree made by hand with absolute paths, without switching into it.'],
    ['another session\'s unit', [mine({ session: 'old-session' })], TREE, `${TREE} belongs to a unit that session old-session recorded`, 'Stay where you are.'],
    ['a review worktree of another clone', [review()], OUT_TREE, `${OUT_TREE} is a worktree of ${CLONE}, not a unit of this project /repo`, `dispatch an agent with ${OUT_TREE} as the brief's Workdir`],
    ['a unit folder that is a link', [unit('unit-l', LINKED)], LINKED, `${LINKED} is not a live worktree of /repo`, 'Stay in /repo.'],
    ['a unit folder that is gone', [unit('unit-gone', GONE)], GONE, `${GONE} is not a live worktree of /repo`, 'Stay in /repo.'],
    ['a unit folder git reads as another repository', [unit('unit-x', ALIEN)], ALIEN, `${ALIEN} is not a live worktree of /repo`, 'Stay in /repo.'],
  ] as const) {
    test(`${name} is refused, and the refusal says how to proceed`, async ($, on) => {
      const b = await attended($, on, list)
      expectRefused(await call($, b, enter(path)), why, instruction)
    })
  }

  test('a path that reaches the recorded tree through a link is not the recorded path', async ($, on) => {
    const b = await attended($, on, [mine()])
    expectRefused(await call($, b, enter('/short/unit-a')), 'the provisioning ledger holds no unit worktree /short/unit-a for this project', 'then call EnterWorktree with that path')
  })

  test('an unreadable ledger grants nothing', async ($, on) => {
    const b = await attended($, on, [mine()])
    b.files.set(LEDGER, '{')
    expectRefused(await call($, b, enter(TREE)), `the provisioning ledger at ${LEDGER} cannot be read (the file is not valid JSON)`, 'Report the ledger to Mike')
  })

  test('a sub-agent is refused, with a path, with a name and with neither', async ($, on) => {
    const b = await attended($, on, [mine()])
    for (const input of [enter(TREE, { agentId: SUB }), enter(undefined, { name: 'feat', agentId: SUB }), enter(undefined, { agentId: SUB })]) {
      expectRefused(await call($, b, input), 'a sub-agent may not switch into a worktree', 'report a need to switch to your orchestrator')
    }
  })

  test('a session already switched into one worktree exits with keep before it enters another', async ($, on) => {
    const b = await attended($, on, [mine(), unit('unit-b', TREE_B)], TREE)
    expectRefused(await call($, b, enter(TREE_B)), `this session is already switched into ${TREE}`, `${EXIT_KEEP}, which returns the session to /repo, then call EnterWorktree again.`)
    expect((await call($, b, { tool: 'ExitWorktree', action: 'keep' })).reached).toBe(true)
    expect((await call($, b, { tool: 'ExitWorktree', action: 'remove' })).deny).toBe(EXIT_WORKTREE_REFUSAL)
    switchTo(b, '/repo')
    expect((await call($, b, enter(TREE_B))).reached).toBe(true)
  })

  test('the rules every provisioning refusal carries say when the switch is meant and how to leave', () => {
    expect(LEDGER_RULES).toContain('The main session may switch into a unit worktree of its own project that it recorded itself, with EnterWorktree and the exact absolute path the add recorded.')
    expect(LEDGER_RULES).toContain('That switch is for a feature or a pull request the session works on itself, not for a parallel unit or a review worktree of another clone.')
    expect(LEDGER_RULES).toContain('Before the session removes that worktree or switches into another, it calls ExitWorktree with action "keep".')
  })
})

describe('AC2: after a switch the guards judge by the project the session started in', () => {
  test('the provisioning guard records a new unit under the project, with its database name', async ($, on) => {
    const b = await attended($, on, [mine()], TREE)
    const answer = await call($, b, bash(`git -C /repo worktree add -b unit/c ${TREE_C}`))
    expect([answer.deny, answer.reached]).toEqual([undefined, true])
    expect(entries(b).at(-1)).toMatchObject({ project: '/repo', unit: 'unit-c', worktree: TREE_C, database: 'wt_repo_unit_c_testing' })
    expect(answer.context.join('\n')).toContain(`git -C /repo worktree remove ${TREE_C}`)
  })

  test('a worktree line run from inside the switched worktree is sent back to the project folder', async ($, on) => {
    const b = await attended($, on, [mine()], TREE)
    expectRefused(await call($, b, bash(`git worktree add -b unit/c ${TREE_C}`)), `runs in ${TREE}, not in the session's project folder /repo`, 'Run it as git -C /repo worktree add ...')
  })

  test('the ledger removes another unit of this session while the session sits in one', async ($, on) => {
    const b = await attended($, on, [mine(), unit('unit-b', TREE_B)], TREE)
    const answer = await call($, b, bash(`git -C /repo worktree remove ${TREE_B}`))
    expect([answer.deny, answer.reached]).toEqual([undefined, true])
    expect(entries(b).find(entry => entry.unit === 'unit-b')?.worktree).toBeNull()
  })

  test('the destructive scope guard counts the project and its unit worktrees as roots', async ($, on) => {
    const b = await attended($, on, [mine()], TREE)
    expect((await call($, b, bash('rm -f /repo/build/probe'))).deny).toBeUndefined()
    b.decision = 'ask'
    expect((await $.tool.check({ tool: 'Bash', input: { command: 'rm -f /repo/build/probe' } })).decision).toBe('allow')
  })

  test('the project scope guard names the project, not the worktree, in a refusal', async ($, on) => {
    const b = await attended($, on, [mine()], TREE)
    const prompt = ['Workdir: /elsewhere', 'Goal: g.', 'Context: c.', 'Constraints: none', 'Acceptance:', '- a', 'Done when: d.'].join('\n')
    const answer = await call($, b, { tool: 'Agent', description: 'd', prompt, subagent_type: 'general-purpose' })
    expect(answer.reached).toBe(false)
    expect(answer.deny).toContain('This session works only for its own project, /repo,')
  })

  test("the commit gate reads the project's unit branches, so a sub-agent's unit landing is refused", async ($, on) => {
    const b = await attended($, on, [mine(), unit('unit-b', TREE_B)], TREE)
    b.repos[TREE] = { head: 'c2', pushed: 'c2', branch: 'unit/a', originHead: 'main', originUrl: 'git@github.com:o/r.git' }
    const answer = await call($, b, bash('git merge --squash unit/b', SUB))
    expect([answer.reached, answer.deny]).toEqual([false, SUBAGENT_REFUSAL.deny])
  })

  test('the same holds after a reload, and in a session resumed inside the worktree', async ($, on) => {
    const b = await attended($, on, [mine()])
    expect((await call($, b, enter(TREE))).reached).toBe(true)
    switchTo(b, TREE)
    await $.session.start(start())
    const answer = await call($, b, bash(`git -C /repo worktree add -b unit/c ${TREE_C}`))
    expect([answer.deny, answer.reached]).toEqual([undefined, true])
    expect(entries(b).at(-1)).toMatchObject({ project: '/repo', database: 'wt_repo_unit_c_testing' })
  })
})

describe('the commit gate and the branch delete place git -C by the project while the session is switched', () => {
  const QUIET = 'core.hooksPath=/dev/null'
  const tagged: Run = argv => {
    if (argv[0] !== 'git' || argv[1] !== '-C' || !['/repo', TREE, CLONE].includes(argv[2] ?? '')) return undefined
    const verb = argv.slice(3).join(' ')
    if (verb === 'symbolic-ref --short -q HEAD') return { exitCode: 0, stdout: 'feat\n' }
    if (verb === 'config --get branch.feat.remote') return { exitCode: 0, stdout: 'origin\n' }
    if (verb === 'rev-parse --verify -q refs/tags/v1^{commit}' || verb === 'rev-parse --verify -q HEAD') return { exitCode: 0, stdout: 'c9\n' }
    return undefined
  }
  const asked = async ($: Engine, command: string): Promise<unknown> =>
    (
      (await $.classic.PermissionRequest({
        hook_event_name: 'PermissionRequest',
        session_id: 's',
        transcript_path: '/t.jsonl',
        cwd: '/repo',
        tool_name: 'Bash',
        tool_input: { command },
      } as never)) as { decision?: unknown }
    ).decision

  for (const root of ['/repo', TREE]) {
    test(`from ${root}, a requested tag push is placed in the project's repository by git -C, and one into another clone is not`, async ($, on) => {
      await attended($, on, [mine()], root, tagged)
      await $.prompt.submit({ text: 'commit, push, and release', wait: false, origin: PERSON })
      for (const [line, decision] of [
        ['git -C /repo push origin v1', { behavior: 'allow' }],
        [`git -C ${TREE} push origin v1`, { behavior: 'allow' }],
        [`git -C ${CLONE} push origin v1`, undefined],
      ] as const) {
        expect([line, await asked($, line)]).toEqual([line, decision])
      }
    })
  }

  const cloned =
    (tip: string): Run =>
    argv => {
      if (argv[0] !== 'git' || argv[1] !== '-C' || argv[3] !== '-c' || argv[4] !== QUIET) return undefined
      const verb = argv.slice(5).join(' ')
      if (argv[2] === CLONE && verb === 'rev-parse --verify -q refs/heads/review/1') return { exitCode: 0, stdout: `${tip}\n` }
      if (argv[2] === OUT_TREE && verb === 'status --porcelain') return { exitCode: 0, stdout: '' }
      return undefined
    }

  for (const root of ['/repo', TREE]) {
    test(`from ${root}, a branch delete in another clone is refused while its branch holds commits of its own`, async ($, on) => {
      const b = await attended($, on, [mine(), review()], root, cloned('c5'))
      for (const line of [`git -C ${CLONE} branch -D review/1`, `cd ${CLONE} && git branch -D review/1`]) {
        const answer = await call($, b, bash(line))
        expect([line, answer.reached]).toEqual([line, false])
        expect(answer.deny).toContain('holds commits of its own')
      }
      for (const line of ['git -C /repo branch -D review/1', `git -C ${TREE} branch -D review/1`, 'git branch -D review/1']) {
        expect([line, (await call($, b, bash(line))).reached]).toEqual([line, true])
      }
    })

    test(`from ${root}, a branch delete in another clone runs once its branch holds no commit of its own`, async ($, on) => {
      const b = await attended($, on, [mine(), review()], root, cloned('c0'))
      expect((await call($, b, bash(`git -C ${CLONE} branch -D review/1`))).reached).toBe(true)
    })
  }
})

describe('AC3: removing the worktree the session sits in', () => {
  test('is refused with the exit step, and runs once the session has exited with keep', async ($, on) => {
    const b = await attended($, on, [mine()], TREE)
    const line = `git -C /repo worktree remove ${TREE}`
    expectRefused(await call($, b, bash(line)), `this session is switched into ${TREE}, so removing it would leave the session in a folder that is gone`, `${EXIT_KEEP}, which returns the session to /repo, then run this line again.`)
    expect(entries(b)[0]?.worktree).toBe(TREE)
    expect((await call($, b, { tool: 'ExitWorktree', action: 'keep' })).reached).toBe(true)
    switchTo(b, '/repo')
    const answer = await call($, b, bash(line))
    expect([answer.deny, answer.reached]).toEqual([undefined, true])
    expect(entries(b)[0]?.worktree).toBeNull()
  })

  const landed: Run = argv => {
    const verb = argv.slice(3).join(' ')
    if (verb === 'rev-parse --verify -q refs/heads/unit/a') return { exitCode: 0, stdout: 'c2\n' }
    if (verb === 'rev-parse --verify -q unit/a@{upstream}') return { exitCode: 128, stdout: '' }
    if (verb === 'merge-base --is-ancestor c2 HEAD') return { exitCode: 0, stdout: '' }
    if (argv[2] === '/repo' && verb === 'worktree list --porcelain') return { exitCode: 0, stdout: `worktree /repo\nHEAD c1\nbranch refs/heads/feat/x\n\nworktree ${TREE}\nHEAD c2\nbranch refs/heads/unit/a\n` }
    return undefined
  }

  const stopped = ($: Engine) => $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Merged unit/a.' } as never)

  for (const [name, root, hasExit] of [
    ['a session switched into the landed unit is told to exit first', TREE, true],
    ['a session in the project gets the lines it gets today', '/repo', false],
  ] as const) {
    test(`the teardown check: ${name}`, async ($, on) => {
      on('classic.Stop', () => ({}))
      const b = await attended($, on, [mine()], root, landed)
      b.files.set(TREE, '')
      b.trees[TREE] = ''
      const block = (await stopped($)).block ?? ''
      expect(block).toContain(`- worktree ${TREE}, branch unit/a (unit unit-a).`)
      expect(block).toContain(`  - \`git -C /repo worktree remove ${TREE}\``)
      expect(block.includes(`This session is switched into that worktree: ${EXIT_KEEP}, which returns it to /repo. Run:`)).toBe(hasExit)
      expect(block.includes('ExitWorktree')).toBe(hasExit)
    })
  }
})

describe('AC4: a session that never switches keeps its verdicts', () => {
  test('a session started inside a hand-made linked worktree keeps that worktree as its project', async ($, on) => {
    const b = await attended($, on, [mine()], HAND)
    b.decision = 'ask'
    expect((await call($, b, bash('rm -f /repo/build/probe'))).deny).toBeUndefined()
    expect((await $.tool.check({ tool: 'Bash', input: { command: 'rm -f /repo/build/probe' } })).decision).toBe('ask')
    expectRefused(await call($, b, bash(`git -C /repo worktree add -b unit/c ${TREE_C}`)), "which is in the session's own repository", `git -C ${HAND} worktree add`)
  })

  test("a session started in another session's recorded unit keeps that unit as its project", async ($, on) => {
    const b = await attended($, on, [mine({ session: 'old-session' })], TREE)
    expectRefused(await call($, b, bash(`git -C /repo worktree add -b unit/c ${TREE_C}`)), "which is in the session's own repository", `git -C ${TREE} worktree add`)
  })
})
