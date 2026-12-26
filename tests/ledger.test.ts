import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { AGENT_WORKTREE_REFUSAL, ENTER_WORKTREE_REFUSAL, EXIT_WORKTREE_REFUSAL, provisioningRefusal } from '../hooks/mods/guards'
import type { LedgerEntry } from '../hooks/mods/ledger'
import { LEDGER_RULES, LEDGER_WRITE_REFUSAL, LOCK_TRIES, LOCK_WAIT_MS, MAX_DATABASE, NAME_FORM, PRUNE_AFTER_MS, ROOT_FORM, deleteSitesOf, ledgerCommandOf, namesUnitBranch, unitBranchesOf, unitDatabaseOf } from '../hooks/mods/ledger'
import { SUBAGENT_REFUSAL } from '../hooks/mods/commit-guard'
import { parseShell } from '../hooks/mods/shell'
import type { Bench } from './bench'
import { ASKS, HOME, PERSON, SID, START, bench, start } from './bench'

const ROOT = `${HOME}/Developer/worktrees/repo`
const LEDGER = `${HOME}/.claude-workbench/provisioning/ledger.json`
const LOCK = `${LEDGER}.lock`
const SUB = 'a5a2f4470341f9233'
const TREE = `${ROOT}/unit-a`
const ADD = `git worktree add -b unit/a ${TREE} feat/x`
const DB = 'wt_repo_unit_a_testing'
const DROP = `psql -c 'DROP DATABASE "${DB}"'`
const UNIT_COMMIT = `git -C ${TREE} commit -m "fix: 🐛 X."`

type Answer = { deny: string | undefined; reached: boolean; context: readonly string[] }
type Run = (argv: readonly string[]) => { exitCode: number; stdout: string } | undefined
type World = Bench & { held: Set<string>; refusedTakes: string[] }

const isLockTake = (argv: readonly string[]): boolean => argv[0] === 'bash' && argv[1] === '-c' && (argv[2] ?? '').includes('dir_lock_take')

function world(on: Parameters<typeof bench>[0], git: Run = () => undefined): World {
  const b = Object.assign(bench(on, { env: { HOME } }), { held: new Set<string>(), refusedTakes: [] as string[] })
  b.run = argv => {
    const lock = argv.at(-1) ?? ''
    if (isLockTake(argv)) {
      if (b.held.has(lock)) {
        b.refusedTakes.push(lock)
        return { exitCode: 1, stdout: '' }
      }
      b.held.add(lock)
      return { exitCode: 0, stdout: '' }
    }
    if (argv[0] === 'rmdir') return { exitCode: b.held.delete(lock) ? 0 : 1, stdout: '' }
    return git(argv)
  }
  on('classic.SessionStart', () => ({ additionalContext: ['the rules'] }))
  for (const name of ['false-bare.sh', 'session-warmup.sh', 'scratch-roots.sh', 'memory-status.sh', 'vault-resolve.sh']) b.scripts[name] = () => ''
  b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'feat/x', originHead: 'main', originUrl: 'git@github.com:o/r.git' }
  b.trees['/repo'] = ''
  return b
}

async function attended($: Engine, on: Parameters<typeof bench>[0], git?: Run): Promise<World> {
  const b = world(on, git)
  await $.session.start(start())
  await $.prompt.submit({ text: 'run the units', wait: false, origin: PERSON })
  return b
}

async function bash($: Engine, b: Bench, command: string, extra: Record<string, unknown> = {}): Promise<Answer> {
  const before = b.inputs.length
  const result = await $.tool.call({ tool: 'Bash', command, ...extra } as never)
  return { deny: result.deny, reached: b.inputs.length > before, context: result.context ?? [] }
}

async function waited($: Engine, b: Bench, command: string, extra: Record<string, unknown> = {}): Promise<Answer> {
  const pending = bash($, b, command, extra)
  for (let i = 0; i <= LOCK_TRIES + 1; i++) await b.clock.advance(LOCK_WAIT_MS)
  return pending
}

const entries = (b: Bench): LedgerEntry[] => (b.files.has(LEDGER) ? (JSON.parse(b.files.get(LEDGER) as string) as { entries: LedgerEntry[] }).entries : [])

const entry = (overrides: Partial<LedgerEntry> = {}): LedgerEntry => ({
  project: '/repo',
  session: 'old-session',
  createdAt: 1,
  unit: 'unit-a',
  worktree: TREE,
  branch: 'unit/a',
  database: DB,
  connection: '',
  isDatabaseCreated: false,
  ...overrides,
})

const seed = (b: Bench, list: readonly LedgerEntry[]): void => void b.files.set(LEDGER, JSON.stringify({ version: 1, entries: list }))

function expectRefused(answer: Answer): void {
  expect(answer.reached).toBe(false)
  expect(answer.deny).toContain('Provisioning guard (workbench-core)')
  expect(answer.deny).toContain(ROOT_FORM)
  expect(answer.deny).toContain(NAME_FORM)
  expect(answer.deny).toContain('git worktree add -b <branch> <path> [<base>]')
}

describe('AC1: a worktree add', () => {
  for (const [line, path] of [
    [ADD, TREE],
    [`git -C /repo worktree add -b unit/a ${TREE}`, TREE],
    [`git worktree add -b unit/a ${TREE}/`, TREE],
    [`git worktree add -b unit/a ${HOME}//Developer//worktrees/repo/unit-a`, TREE],
  ]) {
    test(`the main lane runs ${JSON.stringify(line)}, and the ledger records the tree, the branch and the reserved database`, async ($, on) => {
      const b = await attended($, on)
      const answer = await bash($, b, line as string)
      expect([answer.deny, answer.reached]).toEqual([undefined, true])
      expect(entries(b).map(({ createdAt, ...rest }) => [typeof createdAt, rest])).toEqual([
        ['number', { project: '/repo', session: SID, unit: 'unit-a', worktree: path, branch: 'unit/a', database: DB, connection: '', isDatabaseCreated: false }],
      ])
      expect(answer.context.join('\n')).toContain(`Its unit test database name is ${DB}.`)
    })
  }

  for (const path of ['/tmp/unit-a', `${HOME}/Developer/worktrees/other/unit-a`, `${ROOT}/a/b`, '../unit-a', ROOT, `${ROOT}/../repo/unit-a`]) {
    test(`a main-lane add at ${path}, outside the root, is refused and recorded nowhere`, async ($, on) => {
      const b = await attended($, on)
      const answer = await bash($, b, `git worktree add -b unit/a ${path}`)
      expectRefused(answer)
      expect(answer.deny).toContain(`is not a unit folder directly under this project's worktree root ${ROOT}.`)
      expect(b.files.has(LEDGER)).toBe(false)
    })
  }

  test('a sub-agent add under the root is refused and recorded nowhere', async ($, on) => {
    const b = await attended($, on)
    const answer = await bash($, b, ADD, { agentId: SUB })
    expectRefused(answer)
    expect(answer.deny).toContain('a sub-agent may not create')
    expect(b.files.has(LEDGER)).toBe(false)
  })

  test('an add run from a folder that is no checkout the guard can read is refused', async ($, on) => {
    const b = await attended($, on)
    const answer = await bash($, b, `git -C /other worktree add -b unit/a ${TREE}`)
    expectRefused(answer)
    expect(answer.deny).toContain('/other is not a git checkout the guard can read')
    expect(b.files.has(LEDGER)).toBe(false)
  })

  test('an add onto a folder that already exists, such as a tree made by hand, is refused', async ($, on) => {
    const b = await attended($, on)
    b.kinds.set(TREE, 'dir')
    const answer = await bash($, b, ADD)
    expectRefused(answer)
    expect(answer.deny).toContain('already exists')
  })

  test('an add whose git run fails leaves no entry behind', async ($, on) => {
    const b = await attended($, on)
    b.onBash = () => ({ isError: true })
    const answer = await bash($, b, ADD)
    expect(answer.reached).toBe(true)
    expect(entries(b)).toEqual([])
  })

  test('an add the ledger already holds, or whose database name it holds, is refused', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ worktree: `${ROOT}/unit_a`, unit: 'unit_a' })])
    const answer = await bash($, b, ADD)
    expectRefused(answer)
    expect(answer.deny).toContain(`the database name ${DB}`)
  })

  test('a unit cleaned up in this session can be added again', async ($, on) => {
    const b = await attended($, on)
    await bash($, b, ADD)
    await bash($, b, `git worktree remove ${TREE}`)
    expect((await bash($, b, ADD)).reached).toBe(true)
    expect(entries(b).map(e => e.worktree)).toEqual([null, TREE])
  })

  test('an add in the background is refused, because the ledger could not record how it ended', async ($, on) => {
    const b = await attended($, on)
    expectRefused(await bash($, b, ADD, { run_in_background: true }))
    expect(entries(b)).toEqual([])
  })

  for (const line of [`git worktree add ${TREE}`, `git worktree add -B unit/a ${TREE}`, `cd /repo && ${ADD}`, `bash -c "${ADD}"`]) {
    test(`a provisioning line in another shape, ${JSON.stringify(line)}, is refused by the provisioning guard`, async ($, on) => {
      const b = await attended($, on)
      expectRefused(await bash($, b, line))
      expect(b.files.has(LEDGER)).toBe(false)
    })
  }
})

describe('AC2 and AC10: a unit test database', () => {
  for (const [line, connection] of [
    [`createdb ${DB}`, ''],
    [`createdb -h 127.0.0.1 -U root ${DB}`, '-U root -h 127.0.0.1'],
    [`psql --host 127.0.0.1 -U root -d postgres -c 'CREATE DATABASE "${DB}"'`, '-U root -h 127.0.0.1'],
  ]) {
    test(`after the add, the main lane runs ${JSON.stringify(line)}, and the ledger records it with its connection`, async ($, on) => {
      const b = await attended($, on)
      await bash($, b, ADD)
      const answer = await bash($, b, line as string)
      expect([answer.deny, answer.reached]).toEqual([undefined, true])
      expect(entries(b).map(e => [e.isDatabaseCreated, e.connection])).toEqual([[true, connection]])
    })
  }

  test('a create of a name the ledger did not reserve, a second create, and a create before the add are refused', async ($, on) => {
    const b = await attended($, on)
    expectRefused(await bash($, b, `createdb ${DB}`))
    await bash($, b, ADD)
    for (const line of ['createdb app', 'createdb wt_repo_unit_b_testing', `createdb -T template0 ${DB}`, `psql -c "CREATE DATABASE app"`]) expectRefused(await bash($, b, line))
    await bash($, b, `createdb ${DB}`)
    expectRefused(await bash($, b, `createdb ${DB}`))
  })

  test('a sub-agent create of the reserved name is refused', async ($, on) => {
    const b = await attended($, on)
    await bash($, b, ADD)
    const answer = await bash($, b, `createdb ${DB}`, { agentId: SUB })
    expectRefused(answer)
    expect(answer.deny).toContain('a sub-agent may not create')
    expect(entries(b).map(e => e.isDatabaseCreated)).toEqual([false])
  })

  test('the ledger marks a database created only after the create succeeds', async ($, on) => {
    const b = await attended($, on)
    await bash($, b, ADD)
    const during: boolean[] = []
    b.onBash = () => {
      during.push(entries(b)[0]?.isDatabaseCreated ?? true)
      return { isError: true }
    }
    await bash($, b, `createdb ${DB}`)
    expect([during, entries(b).map(e => e.isDatabaseCreated)]).toEqual([[false], [false]])
  })

  test('a main-lane create of a name over 55 characters is refused, and the refusal names the limit', async ($, on) => {
    const b = await attended($, on)
    const answer = await bash($, b, `createdb wt_${'x'.repeat(MAX_DATABASE - 2)}`)
    expectRefused(answer)
    expect(answer.deny).toContain('over the 55-character limit')
    expect((await bash($, b, `createdb wt_${'x'.repeat(MAX_DATABASE - 3)}`)).deny).not.toContain('55-character')
  })

  test('a short name is the form whole, and a long one is cut to 46 characters plus the first 8 hex digits of its SHA-256', async () => {
    expect(await unitDatabaseOf('/repo', 'Unit-A')).toBe(DB)
    expect(await unitDatabaseOf('/Users/tester/Code/a-very-long-repository-name-for-tests', 'unit-with-a-long-descriptive-name')).toBe('wt_a_very_long_repository_name_for_tests_unit__7d0c604f')
  })

  test('every name is at most 55 characters, and units that differ only past the cut get different names', async () => {
    const names = new Set<string>()
    for (let p = 1; p <= 70; p += 7) {
      for (let u = 1; u <= 70; u += 3) {
        const name = await unitDatabaseOf(`/code/${'p'.repeat(p)}`, `${'u'.repeat(u)}-1`)
        expect(name.length).toBeLessThanOrEqual(MAX_DATABASE)
        names.add(name)
      }
    }
    expect(names.size).toBe(10 * 24)
    expect(await unitDatabaseOf('/code/repo', `${'u'.repeat(60)}-1`)).not.toBe(await unitDatabaseOf('/code/repo', `${'u'.repeat(60)}-2`))
  })

  test('a long project and unit reserve a 55-character name, which the main lane may then create', async ($, on) => {
    const b = world(on)
    b.root = b.cwd = '/code/a-very-long-repository-name-for-tests'
    await $.session.start(start())
    const tree = `${HOME}/Developer/worktrees/a-very-long-repository-name-for-tests/unit-with-a-long-descriptive-name`
    expect((await bash($, b, `git worktree add -b unit/long ${tree}`)).reached).toBe(true)
    const [recorded] = entries(b)
    expect(recorded?.database.length).toBe(MAX_DATABASE)
    expect((await bash($, b, `createdb ${recorded?.database}`)).reached).toBe(true)
  })
})

describe('AC3: removal only for a ledger entry, from the main lane', () => {
  test('the main lane removes a recorded tree and drops its created database through psql, and the ledger notes both', async ($, on) => {
    const b = await attended($, on)
    await bash($, b, ADD)
    await bash($, b, `createdb -h 127.0.0.1 ${DB}`)
    expect(await bash($, b, `git worktree remove ${TREE}/`)).toEqual({ deny: undefined, reached: true, context: [] })
    expect((await bash($, b, `psql -h 127.0.0.1 -d postgres -c 'DROP DATABASE IF EXISTS "${DB}"'`)).reached).toBe(true)
    expect(entries(b).map(e => [e.worktree, e.isDatabaseCreated])).toEqual([[null, false]])
  })

  test('a drop with other connection options than the create is refused, so it reaches no other server', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ session: SID, isDatabaseCreated: true, connection: '-U root -h 127.0.0.1' })])
    for (const line of [DROP, `psql -h db.example.com -U root -c 'DROP DATABASE "${DB}"'`, `psql -h 127.0.0.1 -U root -p 6543 -c 'DROP DATABASE "${DB}"'`]) {
      const answer = await bash($, b, line)
      expectRefused(answer)
      expect(answer.deny).toContain('and the create used "-U root -h 127.0.0.1"')
    }
    expect((await bash($, b, `psql -U root --host 127.0.0.1 -c 'DROP DATABASE "${DB}"'`)).reached).toBe(true)
  })

  test('a hand-made tree inside the root, a database the ledger did not create, and dropdb in any form are refused', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ session: SID })])
    for (const line of [`git worktree remove ${ROOT}/handmade`, DROP, `psql -c 'DROP DATABASE "app"'`, `git worktree remove --force ${TREE}`, 'git worktree prune']) expectRefused(await bash($, b, line))
    for (const line of [`dropdb ${DB}`, 'dropdb app']) expect((await bash($, b, line)).reached).toBe(false)
    expect(entries(b)).toEqual([entry({ session: SID })])
  })

  test('a sub-agent may not remove a recorded tree or drop a recorded database', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ isDatabaseCreated: true })])
    for (const line of [`git worktree remove ${TREE}`, DROP]) {
      const answer = await bash($, b, line, { agentId: SUB })
      expectRefused(answer)
      expect(answer.deny).toContain('a sub-agent may not')
    }
    expect(entries(b)).toEqual([entry({ isDatabaseCreated: true })])
  })

  for (const line of ['git branch -D unit/a', 'git branch -d -f unit/a', 'git branch -fd unit/a', 'git branch -Dq unit/a', 'git branch --delete unit/a', 'git -C /repo branch -D unit/a', 'git update-ref -d refs/heads/unit/a', 'true && git branch -D unit/a']) {
    test(`a sub-agent may not delete a ledger branch with ${JSON.stringify(line)}`, async ($, on) => {
      const b = await attended($, on)
      seed(b, [entry()])
      expect((await bash($, b, line, { agentId: SUB })).reached).toBe(false)
    })
  }

  test("a removal that fails keeps the entry's tree", async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ session: SID })])
    b.onBash = () => ({ isError: true })
    await bash($, b, `git worktree remove ${TREE}`)
    expect(entries(b).map(e => e.worktree)).toEqual([TREE])
  })
})

describe("a session removes only the units it recorded, and another session's units wait for Mike", () => {
  function expectForeign(answer: Answer, cleanup: string): void {
    expectRefused(answer)
    expect(answer.deny).toContain('belongs to a unit that session old-session recorded in the provisioning ledger, not this session')
    expect(answer.deny).toContain(`Remove nothing. Report it to Mike, who cleans it up himself with the ! prefix: ${cleanup}`)
  }

  test("a main-lane worktree remove of another session's unit is refused, names that session, and changes nothing", async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry()])
    expectForeign(await bash($, b, `git worktree remove ${TREE}`), `! git -C /repo worktree remove ${TREE}`)
    expect(entries(b)).toEqual([entry()])
  })

  test('a main-lane worktree remove of a unit this session recorded runs, and the ledger notes it', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ session: SID })])
    expect(await bash($, b, `git worktree remove ${TREE}`)).toEqual({ deny: undefined, reached: true, context: [] })
    expect(entries(b)).toEqual([entry({ session: SID, worktree: null })])
  })

  test("a main-lane drop of another session's unit database is refused before the connection check, names that session, and changes nothing", async ($, on) => {
    const b = await attended($, on)
    const foreign = entry({ isDatabaseCreated: true, connection: '-h 127.0.0.1' })
    seed(b, [foreign])
    for (const line of [`psql -h 127.0.0.1 -c 'DROP DATABASE "${DB}"'`, DROP]) expectForeign(await bash($, b, line), `! psql -h 127.0.0.1 -c 'DROP DATABASE "${DB}"'`)
    expect(entries(b)).toEqual([foreign])
  })

  test('a main-lane drop of a unit database this session recorded runs, and the ledger notes it', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ session: SID, isDatabaseCreated: true, connection: '-h 127.0.0.1' })])
    expect((await bash($, b, `psql -h 127.0.0.1 -c 'DROP DATABASE "${DB}"'`)).reached).toBe(true)
    expect(entries(b)).toEqual([entry({ session: SID, connection: '-h 127.0.0.1' })])
  })

  test('the drop cleanup Mike runs carries no connection options when the create used none', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ isDatabaseCreated: true })])
    expectForeign(await bash($, b, DROP), `! psql -c 'DROP DATABASE "${DB}"'`)
  })

  test('the rules every provisioning refusal carries state the same-session rule', async ($, on) => {
    const b = await attended($, on)
    const answer = await bash($, b, `git worktree remove ${ROOT}/handmade`)
    expect(answer.deny).toContain('A session creates a unit database, removes a unit worktree or drops a unit database only for a unit it recorded itself in the provisioning ledger. Mike cleans up the units of other sessions.')
  })

  for (const line of [`createdb ${DB}`, `psql -c 'CREATE DATABASE "${DB}"'`]) {
    test(`a main-lane ${JSON.stringify(line)} of a name another session reserved is refused, names that session, and changes nothing`, async ($, on) => {
      const b = await attended($, on)
      seed(b, [entry()])
      const answer = await bash($, b, line)
      expectRefused(answer)
      expect(answer.deny).toContain(`the unit database name ${DB} belongs to a unit that session old-session recorded in the provisioning ledger, not this session`)
      expect(answer.deny).toContain('Create nothing. Report it to Mike, who decides what happens to that unit.')
      expect(entries(b)).toEqual([entry()])
    })
  }

  test('a main-lane create of a name this session reserved runs, and the ledger marks it created', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ session: SID })])
    expect((await bash($, b, `createdb ${DB}`)).reached).toBe(true)
    expect(entries(b)).toEqual([entry({ session: SID, isDatabaseCreated: true })])
  })
})

describe('AC4: the commit gate lets a unit branch be made, deleted and landed on a feature branch with no question', () => {
  for (const line of ['git branch unit/b', 'git branch -d unit/a', 'git branch -D unit/a', 'git branch -D other/b', 'git merge origin/main', 'git merge --no-ff main', 'git pull --no-ff . feat/y']) {
    test(`on a feature branch, with unit/a in the ledger, ${JSON.stringify(line)} runs with no question`, async ($, on) => {
      const b = await attended($, on)
      await bash($, b, ADD)
      expect(await bash($, b, line)).toEqual({ deny: undefined, reached: true, context: [] })
    })
  }

  for (const line of [
    'git merge --no-ff unit/a',
    'git merge --ff-only unit/a',
    'git merge -nm --squash unit/a',
    'git merge --squash --no-squ unit/a',
    'git pull --no-ff . unit/a',
    'git -C /repo merge --no-ff -m "Merge unit/a" unit/a',
  ]) {
    test(`on a feature branch, with unit/a in the ledger, ${JSON.stringify(line)} lands with no question and no request`, async ($, on) => {
      const b = await attended($, on)
      await bash($, b, ADD)
      expect(await bash($, b, line)).toEqual({ deny: undefined, reached: true, context: [] })
    })
  }

  test('a unit branch that only another project recorded lands with no question', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ project: '/other' })])
    expect(await bash($, b, 'git merge --no-ff unit/a')).toEqual({ deny: undefined, reached: true, context: [] })
  })

  test('a unit branch whose worktree is gone lands with no question', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ worktree: null })])
    expect(await bash($, b, 'git merge --no-ff unit/a')).toEqual({ deny: undefined, reached: true, context: [] })
  })

  test('a catch-up merge and a merge of another unit inside a unit tree run with no question', async ($, on) => {
    const b = await inUnit($, on)
    seed(b, [entry({ session: SID }), entry({ unit: 'unit-b', worktree: `${ROOT}/unit-b`, branch: 'unit/b', database: 'wt_repo_unit_b_testing' })])
    expect(await bash($, b, `git -C ${TREE} merge --no-ff feat/x`)).toEqual({ deny: undefined, reached: true, context: [] })
    expect(await bash($, b, `git -C ${TREE} merge --no-ff unit/b`)).toEqual({ deny: undefined, reached: true, context: [] })
    expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
  })

  test('a sub-agent is refused a unit landing and a catch-up merge that makes a commit, and runs a catch-up merge that makes none', async ($, on) => {
    const b = await attended($, on)
    await bash($, b, ADD)
    for (const line of ['git merge --no-ff unit/a', 'git merge --ff-only unit/a', 'git pull --no-ff . unit/a', 'git merge origin/main']) {
      expect([line, await bash($, b, line, { agentId: SUB })]).toEqual([line, { deny: SUBAGENT_REFUSAL.deny, reached: false, context: [] }])
    }
    expect(await bash($, b, 'git merge --ff-only origin/main', { agentId: SUB })).toEqual({ deny: undefined, reached: true, context: [] })
  })

  test('the unit branch reader matches a branch the ledger recorded for this project, in any ref spelling', () => {
    const branches = unitBranchesOf({ entries: [entry(), entry({ project: '/other', branch: 'unit/c' })] }, '/repo') ?? []
    expect(branches).toEqual(['unit/a'])
    for (const ref of ['unit/a', 'Unit/A', 'origin/unit/a', 'refs/heads/unit/a', 'refs/remotes/origin/unit/a', 'unit/a~2', 'unit/a^']) {
      expect([ref, namesUnitBranch(ref, branches)]).toEqual([ref, true])
    }
    for (const ref of ['unit/ab', 'unit/a-b', 'main', 'origin/main', 'unit/c', 'xunit/a']) {
      expect([ref, namesUnitBranch(ref, branches)]).toEqual([ref, false])
    }
    expect(unitBranchesOf({ corrupt: 'the file is not valid JSON' }, '/repo')).toBeUndefined()
  })

  test('a merge of a unit branch into the default branch still asks Mike', async ($, on) => {
    const b = await attended($, on)
    b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'main', originHead: 'main', originUrl: 'git@github.com:o/r.git' }
    await bash($, b, ADD)
    const answer = await bash($, b, 'git merge --no-ff unit/a')
    expect(answer.reached).toBe(false)
    expect(answer.deny).toMatch(ASKS.merge)
  })
})

describe('AC5: leftovers are reported at session start', () => {
  async function started($: Engine, on: Parameters<typeof bench>[0], list: readonly LedgerEntry[], branches: readonly string[] = [], trees: readonly string[] = []) {
    const b = world(on, argv => (argv[3] === 'rev-parse' && argv[4] === '--verify' ? { exitCode: branches.some(name => argv.at(-1) === `refs/heads/${name}`) ? 0 : 1, stdout: '' } : undefined))
    seed(b, list)
    for (const tree of trees) b.kinds.set(tree, 'dir')
    await $.session.start(start())
    const result = await $.classic.SessionStart({ source: 'startup', session_id: SID, transcript_path: '/t.jsonl', cwd: '/repo' } as never)
    return { b, context: (result.additionalContext ?? []).join('\n') }
  }

  test("another session's entries whose tree, branch or database still exist are listed, and gone ones are dropped", async ($, on) => {
    const gone = entry({ worktree: `${ROOT}/gone`, unit: 'gone', branch: 'unit/gone', database: 'wt_repo_gone_testing', createdAt: 2 })
    const tree = entry({ worktree: `${ROOT}/tree`, unit: 'tree', branch: 'unit/tree', database: 'wt_repo_tree_testing', createdAt: 3 })
    const branch = entry({ worktree: null, unit: 'branch', branch: 'unit/branch', database: 'wt_repo_branch_testing', createdAt: 4 })
    const database = entry({ worktree: null, unit: 'db', branch: 'unit/db', database: 'wt_repo_db_testing', isDatabaseCreated: true, createdAt: 5 })
    const mine = entry({ session: SID, worktree: `${ROOT}/mine`, unit: 'mine', branch: 'unit/mine', database: 'wt_repo_mine_testing', createdAt: 6 })
    const { b, context } = await started($, on, [gone, tree, branch, database, mine], ['unit/branch'], [`${ROOT}/tree`, `${ROOT}/mine`])
    expect(context).toContain('# Provisioning ledger leftovers')
    expect(context).toContain('Each unit belongs to the session that recorded it, so remove nothing and run none of these commands. Tell Mike about them once in this session, as a plain fact, in one short line for each unit or fewer. Add no offer and no question. Show him the cleanup commands only when he asks for them.')
    expect(context).toContain('cleans it up himself with the ! prefix.')
    expect(context).not.toContain('dropdb')
    expect(context).toContain(`- worktree ${ROOT}/tree (project /repo, recorded by session old-session at 1970-01-01T00:00:00.003Z). Mike runs:\n  - \`! git -C /repo worktree remove ${ROOT}/tree\`\n-`)
    expect(context).toContain('- branch unit/branch (project /repo, recorded by session old-session at 1970-01-01T00:00:00.004Z). Mike runs:\n  - `! git -C /repo branch -d unit/branch`\n-')
    expect(context).toContain(`- database wt_repo_db_testing (project /repo, recorded by session old-session at 1970-01-01T00:00:00.005Z). Mike runs:\n  - \`! psql -c 'DROP DATABASE "wt_repo_db_testing"'\``)
    expect(context).not.toContain('gone')
    expect(context).not.toContain('mine')
    expect(entries(b)).toEqual([tree, branch, database, mine])
  })

  test("a young entry of another session, whose add may still be running, is neither listed nor dropped", async ($, on) => {
    const young = entry({ worktree: `${ROOT}/young`, unit: 'young', createdAt: START - PRUNE_AFTER_MS + 1 })
    const { b, context } = await started($, on, [young])
    expect(context).toBe('the rules')
    expect(entries(b)).toEqual([young])
  })

  test('a ledger with no leftovers adds nothing', async ($, on) => {
    const { context } = await started($, on, [entry({ session: SID })])
    expect(context).toBe('the rules')
  })

  test('an unreadable ledger is reported at session start', async ($, on) => {
    const b = world(on)
    b.files.set(LEDGER, '{ not json')
    await $.session.start(start())
    const result = await $.classic.SessionStart({ source: 'startup', session_id: SID, transcript_path: '/t.jsonl', cwd: '/repo' } as never)
    expect((result.additionalContext ?? []).join('\n')).toContain('The provisioning ledger at /Users/tester/.claude-workbench/provisioning/ledger.json cannot be read (the file is not valid JSON)')
  })
})

describe('AC6: a ledger that does not read refuses creation and removal, and says why', () => {
  for (const [text, why] of [
    ['{ not json', 'the file is not valid JSON'],
    ['{"version":1,"entries":[{"project":"/repo"}]}', 'the file does not hold a version 1 ledger of entries'],
    ['[]', 'the file does not hold a version 1 ledger of entries'],
  ] as const) {
    test(`a ledger holding ${JSON.stringify(text)} refuses every provisioning line`, async ($, on) => {
      const b = await attended($, on)
      b.files.set(LEDGER, text)
      for (const line of [ADD, `git worktree remove ${TREE}`, `createdb ${DB}`, DROP]) {
        const answer = await bash($, b, line)
        expectRefused(answer)
        expect(answer.deny).toContain(`the provisioning ledger at ${LEDGER} cannot be read (${why})`)
      }
      expect(b.files.get(LEDGER)).toBe(text)
    })
  }

  test('a ledger that does not read leaves a main-lane branch delete in the project alone, and refuses a sub-agent one', async ($, on) => {
    const b = await outside($, on)
    b.files.set(LEDGER, '{ not json')
    expect((await bash($, b, 'git branch -d unit/a')).reached).toBe(true)
    expectRefused(await bash($, b, 'git branch -d unit/a', { agentId: SUB }))
  })

  test('a ledger that cannot be written refuses the add before it runs', async ($, on) => {
    const b = await attended($, on)
    b.dirs.add(LEDGER)
    const answer = await bash($, b, ADD)
    expectRefused(answer)
    expect(answer.deny).toContain('could not be written')
  })

  test('a caller lane that cannot be read is taken as a sub-agent on each ledger line', async ($, on) => {
    const b = world(on)
    seed(b, [entry({ session: SID, isDatabaseCreated: true })])
    for (const line of [`git worktree add -b unit/b ${ROOT}/unit-b`, `git worktree remove ${TREE}`, `createdb ${DB}`, DROP]) {
      const answer = await bash($, b, line)
      expect([line, answer.reached, answer.deny?.includes('a sub-agent may not')]).toEqual([line, false, true])
    }
  })
})

describe('AC7: every provisioning refusal names the root, the naming form and what to do instead', () => {
  test('the tool refusals and a Bash refusal outside the ledger', () => {
    for (const text of [ENTER_WORKTREE_REFUSAL, EXIT_WORKTREE_REFUSAL, AGENT_WORKTREE_REFUSAL, provisioningRefusal('git worktree prune') as string, LEDGER_WRITE_REFUSAL.deny]) {
      expect([text.includes(ROOT_FORM), text.includes(NAME_FORM), text.includes('git worktree add -b <branch> <path> [<base>]'), text.includes('ask Mike')]).toEqual([true, true, true, true])
    }
  })
})

const NOT_APPROVED = /was refused: Mike has not approved it\./

async function inUnit($: Engine, on: Parameters<typeof bench>[0], branch: string | null = 'unit/a'): Promise<World> {
  const b = await attended($, on)
  seed(b, [entry({ session: SID })])
  b.repos[TREE] = { head: 'c2', pushed: 'c2', branch, originHead: 'main' }
  b.trees[TREE] = 'M  a.ts\0'
  return b
}

async function permission($: Engine, command: string, agentId?: string): Promise<unknown> {
  const result = await $.classic.PermissionRequest({
    hook_event_name: 'PermissionRequest',
    session_id: 's',
    transcript_path: '/t.jsonl',
    cwd: '/repo',
    tool_name: 'Bash',
    tool_input: { command },
    ...(agentId ? { agent_id: agentId, agent_type: 'watson' } : {}),
  } as never)
  return (result as { decision?: unknown }).decision
}

describe('AC11: a main-session commit in or out of a ledger worktree runs with no question', () => {
  for (const line of [UNIT_COMMIT, `git -C ${TREE} commit -F /scratch/msg.txt`]) {
    test(`the main lane runs ${JSON.stringify(line)}, and the permission dialog is answered allow`, async ($, on) => {
      const b = await inUnit($, on)
      expect(await bash($, b, line)).toEqual({ deny: undefined, reached: true, context: [] })
      expect(await permission($, line)).toEqual({ behavior: 'allow' })
    })
  }

  for (const [name, branch] of [
    ['on another branch', 'feat/x'],
    ['with a detached HEAD', null],
  ] as const) {
    test(`the same commit ${name} in that tree runs, and the dialog is answered allow`, async ($, on) => {
      const b = await inUnit($, on, branch)
      expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
      expect(await permission($, UNIT_COMMIT)).toEqual({ behavior: 'allow' })
    })
  }

  test('the same commit in a tree the ledger did not record runs', async ($, on) => {
    const b = await inUnit($, on)
    const tree = `${ROOT}/handmade`
    b.repos[tree] = { head: 'c3', branch: 'unit/a', originHead: 'main' }
    b.trees[tree] = 'M  a.ts\0'
    const line = `git -C ${tree} commit -m "fix: 🐛 X."`
    expect(await bash($, b, line)).toEqual({ deny: undefined, reached: true, context: [] })
    expect(await permission($, line)).toEqual({ behavior: 'allow' })
  })

  test('the same commit in a unit tree another session recorded, or with a ledger that does not read, runs', async ($, on) => {
    const b = await inUnit($, on)
    seed(b, [entry()])
    expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
    b.files.set(LEDGER, '{ not json')
    expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
  })

  test('a commit through cd runs, and one with a -c option gets no dialog answer', async ($, on) => {
    const b = await inUnit($, on)
    const viaCd = `cd ${TREE} && git commit -m "fix: 🐛 X."`
    expect((await bash($, b, viaCd)).reached).toBe(true)
    expect(await permission($, viaCd)).toBeUndefined()
    expect(await permission($, `git -c core.hooksPath=/dev/null -C ${TREE} commit -m "fix: 🐛 X."`)).toBeUndefined()
  })

  test('a plain sub-agent commit in the ledger worktree runs and its dialog is answered, and one in another form is refused', async ($, on) => {
    const b = await inUnit($, on)
    const answer = await bash($, b, UNIT_COMMIT, { agentId: SUB })
    expect([answer.reached, answer.deny]).toEqual([true, undefined])
    expect(await permission($, UNIT_COMMIT, SUB)).toEqual({ behavior: 'allow' })
    const unplain = `git -C ${TREE} commit --no-verify -m "fix: 🐛 X."`
    expect((await bash($, b, unplain, { agentId: SUB })).deny).toBe(SUBAGENT_REFUSAL.deny)
    expect(await permission($, unplain, SUB)).toBeUndefined()
  })

  test('a main-session commit that leaves a file out runs, and its dialog is answered', async ($, on) => {
    const b = await inUnit($, on)
    b.trees[TREE] = 'M  a.ts\0?? b.ts\0'
    expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
    expect(await permission($, UNIT_COMMIT)).toEqual({ behavior: 'allow' })
  })
})

describe('a unit commit runs with no question whatever the repository remotes', () => {
  for (const [name, repo] of [
    ['an origin', { originUrl: 'git@github.com:o/r.git' }],
    ['an origin beside other remotes', { remoteUrls: 'remote.fork.url git@github.com:me/r.git\nremote.origin.url /srv/prod.git' }],
    ['only a remote with another name', { remoteUrls: 'remote.upstream.url git@github.com:o/r.git' }],
    ['no remote at all', { remoteUrls: '' }],
    ['remotes that cannot be read', { remoteUrls: null }],
  ] as const) {
    test(`a repository with ${name} keeps the free commit`, async ($, on) => {
      const b = await inUnit($, on)
      b.repos[TREE] = { ...b.repos[TREE], ...repo }
      expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
      expect(await permission($, UNIT_COMMIT)).toEqual({ behavior: 'allow' })
    })
  }

  test('a unit added in a repository with an origin records no origin field, and its commit runs with no question', async ($, on) => {
    const b = await attended($, on)
    expect((await bash($, b, ADD)).reached).toBe(true)
    expect(entries(b).map(other => 'hasOrigin' in other)).toEqual([false])
    b.repos[TREE] = { head: 'c2', pushed: 'c2', branch: 'unit/a', originHead: 'main', originUrl: 'git@github.com:o/r.git' }
    b.trees[TREE] = 'M  a.ts\0'
    expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
    expect(await permission($, UNIT_COMMIT)).toEqual({ behavior: 'allow' })
  })

  for (const hasOrigin of [true, false]) {
    test(`a ledger whose entry carries hasOrigin ${hasOrigin} still reads, and its unit commits and is removed with no question`, async ($, on) => {
      const b = await inUnit($, on)
      b.files.set(LEDGER, JSON.stringify({ version: 1, entries: [{ ...entry({ session: SID }), hasOrigin }] }))
      expect(await bash($, b, UNIT_COMMIT)).toEqual({ deny: undefined, reached: true, context: [] })
      expect(await permission($, UNIT_COMMIT)).toEqual({ behavior: 'allow' })
      expect((await bash($, b, `git worktree remove ${TREE}`)).reached).toBe(true)
    })
  }
})

describe('AC12: the unit-commit exemption reaches no push, merge into the default branch, release or rewrite', () => {
  test('each still asks Mike, from the ledger worktree on its unit branch, exactly as with no ledger', async ($, on) => {
    const b = await inUnit($, on)
    b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'main', originHead: 'main', originUrl: 'git@github.com:o/r.git' }
    const cases: [string, RegExp][] = [
      [`git -C ${TREE} push`, ASKS.push],
      [`${UNIT_COMMIT} && git -C ${TREE} push`, /refused/],
      [`${UNIT_COMMIT} && git -C /repo merge --no-ff unit/a`, /refused/],
      ['git -C /repo merge --no-ff unit/a', ASKS.merge],
      [`git -C ${TREE} commit --amend -m "fix: 🐛 X."`, NOT_APPROVED],
      [`git -C ${TREE} cherry-pick abc1234`, ASKS.rewrite],
      ['gh release create 1.0.0', ASKS.release],
    ]
    const withLedger: (string | undefined)[] = []
    for (const [line, asked] of cases) {
      const answer = await bash($, b, line)
      withLedger.push(answer.deny)
      expect([line, answer.reached, asked.test(answer.deny ?? '')]).toEqual([line, false, true])
    }
    b.files.delete(LEDGER)
    const without: (string | undefined)[] = []
    for (const [line] of cases) without.push((await bash($, b, line)).deny)
    expect(withLedger).toEqual(without)
  })
})

describe('AC14: ledger writes are serialized by a lock', () => {
  test('two adds at the same moment both land in the ledger, and the second waited for the lock', async ($, on) => {
    const b = await attended($, on)
    const both = Promise.all([bash($, b, ADD), bash($, b, `git worktree add -b unit/b ${ROOT}/unit-b`)])
    for (let i = 0; i < 10; i++) await b.clock.advance(LOCK_WAIT_MS)
    const answers = await both
    expect(answers.map(answer => answer.reached)).toEqual([true, true])
    expect(entries(b).map(e => e.worktree).sort()).toEqual([TREE, `${ROOT}/unit-b`])
    expect(b.refusedTakes.length).toBeGreaterThan(0)
  })

  test('a lock another session holds past the wait refuses the add with the reason, and records nothing', async ($, on) => {
    const b = world(on)
    b.held.add(LOCK)
    await $.session.start(start())
    const answer = await waited($, b, ADD)
    expectRefused(answer)
    expect(answer.deny).toContain(`another session held the provisioning ledger's lock at ${LOCK} for over 2 seconds`)
    expect(b.files.has(LEDGER)).toBe(false)
  })

  for (const [name, line, seeded, stale] of [
    ['a create', `createdb ${DB}`, entry({ session: SID }), `${DB} was created, so the ledger cannot free its drop`],
    ['a remove', `git worktree remove ${TREE}`, entry({ session: SID }), `${TREE} was removed`],
    ['a drop', DROP, entry({ session: SID, isDatabaseCreated: true }), `${DB} was dropped`],
  ] as const) {
    test(`a lock held across the record of ${name} leaves a context line that names the stale entry`, async ($, on) => {
      const b = await attended($, on)
      seed(b, [seeded])
      b.onBash = () => void b.held.add(LOCK)
      const answer = await waited($, b, line)
      expect(answer.reached).toBe(true)
      expect(answer.context.join('\n')).toContain(`could not record its result, because another session held its lock, so its entry is stale. ${stale}`)
      expect(entries(b)).toEqual([seeded])
    })
  }

  test('a lock held across the rollback of a failed add leaves a context line that names the stale entry', async ($, on) => {
    const b = await attended($, on)
    b.onBash = () => {
      b.held.add(LOCK)
      return { isError: true }
    }
    const answer = await waited($, b, ADD)
    expect(answer.context.join('\n')).toContain(`git failed, so ${TREE} does not exist, yet its entry stays in the ledger`)
    expect(entries(b).map(e => e.worktree)).toEqual([TREE])
  })
})

describe('AC15: only the guard writes the ledger, and a forged entry reaches nothing outside the unit form', () => {
  for (const lane of [{ name: 'the main lane' }, { name: 'a sub-agent', agentId: SUB }]) {
    test(`${lane.name}: a write, an edit or a Bash write of the ledger or its lock is refused`, async ($, on) => {
      const b = await attended($, on)
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      for (const call of [
        { tool: 'Write', file_path: LEDGER, content: '{}' },
        { tool: 'Edit', file_path: LEDGER, old_string: 'a', new_string: 'b' },
        { tool: 'NotebookEdit', notebook_path: LEDGER, new_source: 'x' },
        { tool: 'Write', file_path: `${LOCK}/x`, content: '' },
      ]) {
        const result = await $.tool.call({ ...call, ...extra } as never)
        expect([call.tool, result.deny]).toEqual([call.tool, LEDGER_WRITE_REFUSAL.deny])
      }
      for (const line of [
        `echo '{}' > ${LEDGER}`,
        `tee ${LEDGER} < /tmp/x`,
        `cp /tmp/x ${LEDGER}`,
        `mv /tmp/x ${LEDGER}`,
        `sed -i '' s/a/b/ ${LEDGER}`,
        `python3 -c "open('${LEDGER}', 'w')"`,
        `mkdir ${LOCK}`,
        `rmdir ${LOCK}`,
        `cp /tmp/x ${HOME}/.claude-workbench/prov*`,
        `cat /tmp/x > ~/.claude-workbench/PROVISIONING-LEDGER.json`,
      ]) {
        const answer = await bash($, b, line, extra)
        expect([line, answer.deny]).toEqual([line, LEDGER_WRITE_REFUSAL.deny])
      }
    })
  }

  test('the ledger can still be read', async ($, on) => {
    const b = await attended($, on)
    for (const line of [`cat ${LEDGER}`, `jq . ${LEDGER}`, `grep -c unit ${LEDGER} 2>/dev/null`]) expect((await bash($, b, line)).reached).toBe(true)
    expect((await $.tool.call({ tool: 'Read', file_path: LEDGER } as never)).deny).toBeUndefined()
  })

  test('a forged entry frees no create or drop of a name outside the unit form', async ($, on) => {
    const b = await attended($, on)
    seed(b, [
      entry({ session: SID, unit: 'unit-a', database: 'crossbible' }),
      entry({ session: SID, worktree: null, unit: 'x', database: 'crossbible_dev', isDatabaseCreated: true, createdAt: 2 }),
      entry({ session: SID, worktree: null, unit: 'unit-a', database: 'wt_repo_unit_b_testing', isDatabaseCreated: true, createdAt: 3 }),
    ])
    for (const line of ['createdb crossbible', `psql -c 'DROP DATABASE "crossbible_dev"'`, `psql -c 'DROP DATABASE "wt_repo_unit_b_testing"'`]) expectRefused(await bash($, b, line))
  })

  test('a forged entry frees no removal of a tree outside the root', async ($, on) => {
    const b = await attended($, on)
    seed(b, [entry({ session: SID, worktree: '/repo', unit: 'repo', branch: 'feat/x' }), entry({ session: SID, worktree: `${ROOT}/x`, unit: 'other', createdAt: 2 })])
    expectRefused(await bash($, b, 'git worktree remove /repo'))
    expectRefused(await bash($, b, `git worktree remove ${ROOT}/x`))
  })

  test('a symbolic-link root into the shared worktrees folder is followed, and the unit runs through it', async ($, on) => {
    const real = `${HOME}/Developer/worktrees/elsewhere/repo`
    const b = await attended($, on)
    let hasTree = false
    b.stat = path => (path === ROOT ? { kind: 'dir', isLink: true, realPath: real } : path === TREE && hasTree ? { kind: 'dir', isLink: false, realPath: `${real}/unit-a` } : undefined)
    expect((await bash($, b, ADD)).reached).toBe(true)
    hasTree = true
    b.repos[TREE] = { head: 'c2', branch: 'unit/a', originHead: 'main' }
    b.trees[TREE] = 'M  a.ts\0'
    expect((await bash($, b, UNIT_COMMIT)).reached).toBe(true)
    expect((await bash($, b, `git worktree remove ${TREE}`)).reached).toBe(true)
  })

  test('a recorded tree swapped for a symbolic link is not removed', async ($, on) => {
    const b = await inUnit($, on)
    b.stat = path => (path === TREE ? { kind: 'dir', isLink: true, realPath: '/repo' } : undefined)
    const answer = await bash($, b, `git worktree remove ${TREE}`)
    expectRefused(answer)
    expect(answer.deny).toContain('a symbolic link stands in its place or above it')
  })
})

describe('AC17 and AC21: every Bash spelling that reaches the ledger subfolder is refused, and a literal read still runs', () => {
  const WRITES = [
    'cd ~/.claude-workbench && cp /tmp/x provisioning/l*.json',
    'cd ~/.claude-workbench && cp /tmp/x p*/ledger.json',
    'cp /tmp/x ~/.claude-workbench/./provisioning/l*.json',
    'cp /tmp/x ~//.claude-workbench//provisioning//ledger.json',
    'tee ~/.claude-workbench/{provisioning,x}/ledger.json < /tmp/x',
    `cp /tmp/x ${HOME}/.claude-workbench/bin/../provisioning/ledger.json`,
    'cp /tmp/x ~/.claude-workbench/p*/ledger.json',
    'cp /tmp/x ~/.claude-workbench/[p]rovisioning/ledger.json',
    'ln -s ~/.claude-workbench /scratch/cw',
    'ln -s ~ /scratch/h',
    `ln -s ${HOME}/.claude-workbench/provisioning /scratch/l`,
    `ln -s ${LOCK} /scratch/l`,
    `rg --pre /scratch/w.sh unit ${LEDGER}`,
    `less ${LEDGER}`,
    `LESSOPEN='|/scratch/w.sh %s' cat ${LEDGER}`,
    'cat ~/.claude-workbench/provisioning/*',
    'mkdir ~/.claude-workbench/provisioning',
    `mkdir ${LOCK}`,
    `rmdir ${LOCK}`,
  ]
  for (const lane of [{ name: 'the main lane' }, { name: 'a sub-agent', agentId: SUB }]) {
    test(`${lane.name}: each spelling is refused`, async ($, on) => {
      const b = await attended($, on)
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      for (const line of WRITES) expect([line, (await bash($, b, line, extra)).deny]).toEqual([line, LEDGER_WRITE_REFUSAL.deny])
    })

    test(`${lane.name}: inside the ledger subfolder only a literal read runs, and inside the workbench folder only a glob is refused`, async ($, on) => {
      const b = await attended($, on)
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      b.cwd = `${HOME}/.claude-workbench/provisioning`
      expect((await bash($, b, 'cp /tmp/x ledger.json', extra)).deny).toBe(LEDGER_WRITE_REFUSAL.deny)
      expect((await bash($, b, 'cat ledger.json', extra)).reached).toBe(true)
      b.cwd = `${HOME}/.claude-workbench`
      expect((await bash($, b, 'cp /tmp/x p*', extra)).deny).toBe(LEDGER_WRITE_REFUSAL.deny)
      expect((await bash($, b, 'cp /tmp/x dev-team-config.json', extra)).reached).toBe(true)
    })

    test(`${lane.name}: a Write through a link into the ledger subfolder is refused, and one beside it runs`, async ($, on) => {
      const b = await attended($, on)
      b.stat = path => (path === '/scratch/cw' ? { kind: 'dir' as const, isLink: true, realPath: `${HOME}/.claude-workbench` } : undefined)
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      const into = await $.tool.call({ tool: 'Write', file_path: '/scratch/cw/provisioning/ledger.json', content: '{}', ...extra } as never)
      expect(into.deny).toBe(LEDGER_WRITE_REFUSAL.deny)
      const beside = await $.tool.call({ tool: 'Write', file_path: '/scratch/cw/dev-team-config.json', content: '{}', ...extra } as never)
      expect(beside.deny).toBeUndefined()
    })
  }

  test('a listed reader with literal paths runs', async ($, on) => {
    const b = await attended($, on)
    for (const line of [`cat ${LEDGER}`, `jq . ${LEDGER}`, `grep -c unit ${LEDGER} 2>/dev/null`, 'ls ~/.claude-workbench/provisioning', `head -n 5 ${LEDGER}`]) {
      expect([line, (await bash($, b, line)).reached]).toEqual([line, true])
    }
  })
})

describe('AC17 (amended): the cheap one-line bulk writes into the ledger subfolder are refused', () => {
  const BULK = [
    'find ~/.claude-workbench/provisioning -name ledger.json -exec cp /tmp/x {} ;',
    'find ~/.claude-workbench -execdir touch {} +',
    'find ~ -name "*.json" -ok rm {} ;',
    `find ${HOME} -okdir true {} ;`,
    'cp -R /tmp/forged/. ~/.claude-workbench/provisioning',
    'cp -r /tmp/forged ~/.claude-workbench',
    'cp -a /tmp/home-copy ~',
    'rsync -a /tmp/forged/ ~/.claude-workbench/',
    'ditto /tmp/forged ~/.claude-workbench/provisioning',
    'tar -xf /tmp/forged.tar -C ~/.claude-workbench',
    'tar xzf /tmp/forged.tgz --directory=~',
    'unzip /tmp/forged.zip -d ~',
    'mv /tmp/forged ~/.claude-workbench/provisioning',
    'mv ~/.claude-workbench /tmp/cw',
    'mv ~/.claude-workbench/provisioning /tmp/p',
    'rename s/a/b/ ~/.claude-workbench',
    'cd "$(dirname ~/.claude-workbench/x)" && cp /tmp/x l.json',
  ]
  for (const lane of [{ name: 'the main lane' }, { name: 'a sub-agent', agentId: SUB }]) {
    test(`${lane.name}: each bulk write is refused`, async ($, on) => {
      const b = await attended($, on)
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      for (const line of BULK) expect([line, (await bash($, b, line, extra)).deny]).toEqual([line, LEDGER_WRITE_REFUSAL.deny])
    })
  }
})

describe('AC24: a cd into a substitution counts as entering the subfolder only when the line names the workbench folder', () => {
  for (const lane of [{ name: 'the main lane' }, { name: 'a sub-agent', agentId: SUB }]) {
    test(`${lane.name}: the top-level idiom runs, and a substitution that names the folder is refused`, async ($, on) => {
      const b = await attended($, on)
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      for (const line of ['cd "$(git rev-parse --show-toplevel)" && make', 'pushd "$(git rev-parse --show-toplevel)" && make']) {
        expect([line, (await bash($, b, line, extra)).deny === LEDGER_WRITE_REFUSAL.deny]).toEqual([line, false])
      }
      for (const line of ['cd "$(echo ~/.claude-workbench/prov)isioning" && cp /tmp/x ledger.json', 'cd `echo ~/.claude-workbench/prov`isioning && cp /tmp/x ledger.json']) {
        expect([line, (await bash($, b, line, extra)).deny]).toEqual([line, LEDGER_WRITE_REFUSAL.deny])
      }
    })
  }
})

describe('AC23: an ordinary find and an ordinary recursive copy still run', () => {
  for (const lane of [{ name: 'the main lane' }, { name: 'a sub-agent', agentId: SUB }]) {
    test(`${lane.name}: finds under a project or ~/Developer, and copies inside a project, pass the ledger guard`, async ($, on) => {
      const b = await attended($, on)
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      for (const line of [
        'find /repo -name "*.ts" -exec grep -l ledger {} +',
        `find ${HOME}/Developer/repo -type f -execdir wc -l {} +`,
        'find . -name "*.log" -exec cat {} ;',
        'cp -R /repo/src /repo/backup',
        'cp -a /repo/fixtures /repo/tmp-fixtures',
        'rsync -a /repo/assets/ /repo/public/',
        'tar -xf /repo/vendor.tar -C /repo/vendor',
        'mv /repo/old /repo/new',
        'cp -r src lib',
        `cp -R /repo/x ${HOME}/.claude-workbench/dev-team-logs`,
      ]) {
        expect([line, (await bash($, b, line, extra)).deny === LEDGER_WRITE_REFUSAL.deny]).toEqual([line, false])
      }
    })
  }
})

describe('AC20: ordinary work on the other files in ~/.claude-workbench runs', () => {
  const LINES = [
    'bash "$HOME/.claude-workbench/bin/dispatch-agent.sh" watson 12',
    'bash "$HOME/.claude-workbench/bin/dispatch-agent.sh" --check watson 12',
    'bash "$HOME/.claude-workbench/bin/dispatch-agent.sh" --mark-escalated holmes 12',
    'mkdir -p "$HOME/.claude-workbench/dev-team-logs"',
    'PIN_CFG="${DEVTEAM_CONFIG:-$HOME/.claude-workbench/dev-team-config.json}"',
    `jq '.watson.model = "opus"' "$HOME/.claude-workbench/dev-team-config.json" > "$HOME/.claude-workbench/dev-team-config.json.tmp"`,
    'mv "$HOME/.claude-workbench/dev-team-config.json.tmp" "$HOME/.claude-workbench/dev-team-config.json"',
    'tail -n 50 ~/.claude-workbench/dev-team-logs/watson-12.log',
    'ls ~/.claude-workbench/dev-team-logs',
    'DP_OUT="$HOME/.claude-workbench/dispatch-prompt.md"',
    'DA_ABS="Bash(bash $HOME/.claude-workbench/bin/dispatch-agent.sh:*)"',
    `DA_HOME='Bash(bash "$HOME/.claude-workbench/bin/dispatch-agent.sh":*)'`,
    'DI_BIN="$HOME/.claude-workbench/bin"',
    'cat ~/.claude-workbench/chat-skills-state.json',
    'ls ~/.claude-workbench',
  ]
  for (const lane of [{ name: 'the main lane' }, { name: 'a sub-agent', agentId: SUB }]) {
    test(`${lane.name}: lines the skills run on the workbench folder pass the ledger guard`, async ($, on) => {
      const b = await attended($, on)
      b.files.set(`${HOME}/.claude-workbench/bin/dispatch-agent.sh`, '#!/bin/bash\necho dispatched\n')
      const extra = lane.agentId === undefined ? {} : { agentId: lane.agentId }
      for (const line of LINES) {
        const answer = await bash($, b, line, extra)
        expect([line, answer.deny === LEDGER_WRITE_REFUSAL.deny, answer.reached]).toEqual([line, false, true])
      }
    })
  }
})

describe('AC18: a root link is followed only into an allowed root', () => {
  test('a root linked outside the allowed roots is refused, and the refusal names them', async ($, on) => {
    const b = await attended($, on)
    b.stat = path => (path === ROOT ? { kind: 'dir' as const, isLink: true, realPath: `${HOME}/Developer` } : undefined)
    const answer = await bash($, b, ADD)
    expectRefused(answer)
    expect(answer.deny).toContain(`the worktree root ${ROOT} resolves to ${HOME}/Developer, outside the allowed roots: a folder inside ${HOME}/Developer/worktrees, or /worktrees/repo, the worktrees folder beside this repository`)
    seed(b, [entry({ session: SID })])
    b.repos[TREE] = { head: 'c2', branch: 'unit/a', originHead: 'main' }
    b.trees[TREE] = 'M  a.ts\0'
    expectRefused(await bash($, b, `git worktree remove ${TREE}`))
  })

  test('a root linked to the worktrees folder beside the repository, as Herdr groups it, is followed', async ($, on) => {
    const b = world(on)
    const project = `${HOME}/Developer/Org/repo`
    b.root = b.cwd = project
    b.stat = path => (path === ROOT ? { kind: 'dir' as const, isLink: true, realPath: `${HOME}/Developer/Org/worktrees/repo` } : undefined)
    await $.session.start(start())
    expect((await bash($, b, ADD)).reached).toBe(true)
    expect((await bash($, b, `git worktree remove ${TREE}`)).reached).toBe(true)
  })
})

describe('AC19: the commit switches a plain main-session commit takes', () => {
  for (const line of [`git -C ${TREE} commit -a -m "fix: 🐛 X."`, `git -C ${TREE} commit -a -q -m "fix: 🐛 X."`, `git -C ${TREE} commit -am "fix: 🐛 X."`]) {
    test(`${JSON.stringify(line)} runs with an untracked file left out, and the dialog is answered allow`, async ($, on) => {
      const b = await inUnit($, on)
      b.trees[TREE] = ' M a.ts\0?? b.ts\0'
      expect((await bash($, b, line)).reached).toBe(true)
      expect(await permission($, line)).toEqual({ behavior: 'allow' })
    })
  }

  test('a commit --amend asks as a history rewrite, and its dialog gets no answer', async ($, on) => {
    const b = await inUnit($, on)
    const line = `git -C ${TREE} commit --amend -m "fix: 🐛 X."`
    const answer = await bash($, b, line)
    expect([answer.reached, ASKS.rewrite.test(answer.deny ?? '')]).toEqual([false, true])
    expect(await permission($, line)).toBeUndefined()
  })
})

describe('the shapes the ledger reads', () => {
  test('only one plain statement of an accepted shape is a provisioning line, and any branch delete is read', () => {
    const kinds = (line: string) => ledgerCommandOf(parseShell(line))?.kind
    expect([ADD, `git worktree remove ${TREE}`, `createdb ${DB}`, DROP, 'git branch -Dq unit/a', 'true && git update-ref --delete refs/heads/unit/a'].map(kinds)).toEqual([
      'add',
      'remove',
      'create',
      'drop',
      'branch-delete',
      'branch-delete',
    ])
    for (const line of [`${ADD} && true`, `FOO=1 ${ADD}`, `git worktree add -b unit/a $T`, `createdb ${DB} > out`, `sudo createdb ${DB}`, 'psql -c "SELECT 1"', 'git branch unit/a', 'createdb a b', `dropdb ${DB}`]) {
      expect([line, kinds(line)]).toEqual([line, undefined])
    }
  })
})

describe('AC2: the guard texts say a session tears down its own units once they land, without asking', () => {
  test('the rules and the note after an accepted add name the teardown', async ($, on) => {
    const b = await attended($, on)
    const rule = 'Once a unit a session recorded has landed, that session tears it down itself, without asking Mike: it removes the worktree, deletes the branch with git branch -D, then drops the database if it created one.'
    expect(LEDGER_RULES).toContain(rule)
    expect(LEDGER_RULES).toContain('A unit has landed only when its tree is clean and its branch is merged into HEAD, or squash-landed: every file the branch changed matches the tree HEAD has committed, so a squash that waits for its commit has not landed. Never delete a unit branch that has not landed.')
    expect(LEDGER_RULES).not.toContain('deletes the branch with git branch -d,')
    expect(provisioningRefusal('git worktree prune')).toContain(rule)
    const answer = await bash($, b, ADD)
    expect(answer.context.join('\n')).toContain(
      `Once the unit has landed, tear it down yourself, without asking Mike. If the session switched into it, call ExitWorktree with action "keep" first. Then run git -C /repo worktree remove ${TREE}, then git -C /repo branch -D unit/a, then psql -c 'DROP DATABASE "${DB}"' with the create's -h, -p and -U, if you created it.`,
    )
  })

  test('an add records the commit the unit starts from, from its base or from HEAD', async ($, on) => {
    const b = await attended($, on, argv => {
      if (argv.slice(3).join(' ') === 'rev-parse --verify -q feat/x^{commit}') return { exitCode: 0, stdout: 'c0\n' }
      if (argv.slice(3).join(' ') === 'rev-parse --verify -q HEAD^{commit}') return { exitCode: 0, stdout: 'c1\n' }
      return undefined
    })
    await bash($, b, ADD)
    await bash($, b, `git worktree add -b unit/b ${ROOT}/unit-b`)
    expect(entries(b).map(({ branch, start }) => ({ branch, start }))).toEqual([
      { branch: 'unit/a', start: 'c0' },
      { branch: 'unit/b', start: 'c1' },
    ])
  })

  test('an add whose start cannot be read still runs, and records no start', async ($, on) => {
    const b = await attended($, on, argv => (argv[3] === 'rev-parse' && argv[4] === '--verify' ? { exitCode: 128, stdout: '' } : undefined))
    const answer = await bash($, b, ADD)
    expect([answer.deny, answer.reached]).toEqual([undefined, true])
    expect(entries(b).map(e => [e.worktree, 'start' in e])).toEqual([[TREE, false]])
  })
})

describe('AC3: a Stop blocks once per turn while a unit this session recorded has landed', () => {
  type Git = { tip?: string; upstream?: string; merged?: readonly string[]; status?: string | null; isBroken?: boolean; changed?: readonly string[]; differs?: boolean; checked?: string[][] }

  async function landedWorld($: Engine, on: Parameters<typeof bench>[0], list: readonly LedgerEntry[], git: Git = {}, isInteractive = true, stopBeneath: { block?: string } = {}): Promise<World> {
    const b = world(on, argv => {
      const verb = argv.slice(3)
      if (git.isBroken && argv[0] === 'git') throw new Error('git timed out')
      if (verb.slice(0, 3).join(' ') === 'rev-parse --verify -q' && (verb[3] ?? '').startsWith('refs/heads/')) return git.tip === undefined ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: `${git.tip}\n` }
      if (verb.join(' ') === 'rev-parse --verify -q unit/a@{upstream}') return git.upstream === undefined ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: `${git.upstream}\n` }
      if (verb[0] === 'merge-base' && verb[1] === '--is-ancestor') return { exitCode: (git.merged ?? ['HEAD']).includes(verb[3] ?? '') ? 0 : 1, stdout: '' }
      if (argv[2] === '/repo' && verb.join(' ') === `diff --name-only -z --no-renames c0 ${git.tip}`) return { exitCode: 0, stdout: (git.changed ?? []).map(file => `${file}\0`).join('') }
      if (argv[2] === '/repo' && verb.slice(0, 5).join(' ') === 'diff --quiet --no-ext-diff --no-textconv --no-renames') {
        git.checked?.push(verb.slice(5))
        return { exitCode: verb[6] === 'HEAD' && git.differs ? 1 : 0, stdout: '' }
      }
      if (argv[2] === TREE && verb.join(' ') === 'status --porcelain') return git.status === null ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: git.status ?? '' }
      return undefined
    })
    on('classic.Stop', () => stopBeneath)
    b.files.set(TREE, '')
    seed(b, list)
    await $.session.start(start(isInteractive))
    await $.prompt.submit({ text: 'run the units', wait: false, origin: PERSON })
    return b
  }

  const mine = (overrides: Partial<LedgerEntry> = {}): LedgerEntry => entry({ session: SID, start: 'c0', ...overrides })
  const stopped = ($: Engine, extra: Record<string, unknown> = {}) => $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Merged unit/a.', ...extra } as never)

  test('a landed unit blocks the stop with its tree, branch and database, and the lines this session runs', async ($, on) => {
    await landedWorld($, on, [mine({ isDatabaseCreated: true, connection: '-h db -p 5433' })], { tip: 'c2' })
    const block = (await stopped($)).block ?? ''
    expect(block).toContain('this session recorded these units, and each one has landed.')
    expect(block).toContain('Tear each unit down now, without asking Mike.')
    expect(block).toContain(
      [
        `- worktree ${TREE}, branch unit/a, database ${DB} (unit unit-a). Run:`,
        `  - \`git -C /repo worktree remove ${TREE}\``,
        '  - `git -C /repo branch -D unit/a`',
        `  - \`psql -h db -p 5433 -c 'DROP DATABASE "${DB}"'\``,
      ].join('\n'),
    )
    expect(block).not.toContain('! ')
  })

  test('the block fires once per turn, and again in the next turn', async ($, on) => {
    await landedWorld($, on, [mine()], { tip: 'c2' })
    expect((await stopped($)).block).toContain('branch unit/a (unit')
    expect((await stopped($)).block).toBeUndefined()
    await $.prompt.submit({ text: 'and now?', wait: false, origin: PERSON })
    expect((await stopped($)).block).toContain('branch unit/a')
  })

  test('a database the ledger has not marked created is not named', async ($, on) => {
    await landedWorld($, on, [mine()], { tip: 'c2' })
    const block = (await stopped($)).block ?? ''
    expect(block).toContain(`- worktree ${TREE}, branch unit/a (unit unit-a). Run:`)
    expect(block).not.toContain('DROP DATABASE')
  })

  test('a unit merged into both HEAD and the upstream its branch tracks blocks', async ($, on) => {
    await landedWorld($, on, [mine()], { tip: 'c2', upstream: 'u1', merged: ['HEAD', 'u1'] })
    expect((await stopped($)).block).toContain('branch unit/a')
  })

  test('a committed squash landing, whose changed files match the tree HEAD has committed, blocks with a git branch -D line', async ($, on) => {
    const git: Git = { tip: 'c2', merged: [], changed: ['a.ts', 'dir/b c.ts'], checked: [] }
    await landedWorld($, on, [mine()], git)
    const block = (await stopped($)).block ?? ''
    expect(block).toContain(`- worktree ${TREE}, branch unit/a (unit unit-a). Run:\n  - \`git -C /repo worktree remove ${TREE}\`\n  - \`git -C /repo branch -D unit/a\``)
    expect(block).toContain('git branch -d refuses a squash-landed branch')
    expect(block).toContain('with every file it changed matching the tree HEAD has committed')
    expect(git.checked).toEqual([['c2', 'HEAD', '--', ':(top,literal)a.ts', ':(top,literal)dir/b c.ts']])
  })

  test('a squash-landed unit with an upstream its tip is not merged into still blocks', async ($, on) => {
    await landedWorld($, on, [mine()], { tip: 'c2', merged: [], upstream: 'u1', changed: ['a.ts'] })
    expect((await stopped($)).block).toContain('branch -D unit/a')
  })

  test('a unit whose tree the ledger marks removed names only its branch', async ($, on) => {
    await landedWorld($, on, [mine({ worktree: null })], { tip: 'c2' })
    const block = (await stopped($)).block ?? ''
    expect(block).toContain('- branch unit/a (unit unit-a). Run:\n  - `git -C /repo branch -D unit/a`')
    expect(block).not.toContain('worktree remove')
  })

  test('a unit whose recorded tree is absent on disk names only its branch', async ($, on) => {
    const b = await landedWorld($, on, [mine()], { tip: 'c2' })
    b.files.delete(TREE)
    const block = (await stopped($)).block ?? ''
    expect(block).toContain('- branch unit/a (unit unit-a). Run:\n  - `git -C /repo branch -D unit/a`')
    expect(block).not.toContain('worktree')
  })

  test('a unit whose own recorded tree holds its branch and is clean still blocks', async ($, on) => {
    const b = await landedWorld($, on, [mine()], { tip: 'c2' })
    b.repos[TREE] = { head: 'c2', branch: 'unit/a' }
    expect((await stopped($)).block).toContain(`git -C /repo worktree remove ${TREE}`)
  })

  test('a squash-landed unit whose own recorded tree holds its branch and is clean still blocks', async ($, on) => {
    const b = await landedWorld($, on, [mine()], { tip: 'c2', merged: [], changed: ['a.ts'] })
    b.repos[TREE] = { head: 'c2', branch: 'unit/a' }
    expect((await stopped($)).block).toContain('git -C /repo branch -D unit/a')
  })

  test('a pushed unit branch checked out in the main checkout, merged only into itself, never blocks', async ($, on) => {
    const b = await landedWorld($, on, [mine({ worktree: null, isDatabaseCreated: true })], { tip: 'c2', upstream: 'c2', merged: ['HEAD', 'c2'] })
    b.repos['/repo'] = { ...b.repos['/repo'], head: 'c2', branch: 'unit/a' }
    expect((await stopped($)).block).toBeUndefined()
  })

  test('a unit whose recorded tree is gone and whose branch a dirty main checkout holds never blocks', async ($, on) => {
    const b = await landedWorld($, on, [mine()], { tip: 'c2' })
    b.files.delete(TREE)
    b.repos['/repo'] = { ...b.repos['/repo'], head: 'c2', branch: 'unit/a' }
    b.trees['/repo'] = ' M a.ts\n?? b.ts\n'
    expect((await stopped($)).block).toBeUndefined()
  })

  test('a unit whose branch another worktree holds never blocks, though its own tree is clean', async ($, on) => {
    const b = await landedWorld($, on, [mine()], { tip: 'c2' })
    b.repos[TREE] = { head: 'c2', branch: 'feat/y' }
    b.repos[`${ROOT}/other`] = { head: 'c2', branch: 'unit/a' }
    expect((await stopped($)).block).toBeUndefined()
  })

  test('a landed unit never blocks when the worktree list cannot be read', async ($, on) => {
    const b = await landedWorld($, on, [mine()], { tip: 'c2' })
    const modeled = b.run
    b.run = argv => (argv.slice(3).join(' ') === 'worktree list --porcelain' ? { exitCode: 128, stdout: '' } : modeled?.(argv))
    expect((await stopped($)).block).toBeUndefined()
  })

  for (const [name, git] of [
    ['merged', { tip: 'c2' }],
    ['squash-landed', { tip: 'c2', merged: [], changed: ['a.ts'] }],
  ] as const) {
    test(`an unpushed ${name} unit whose tree is gone never blocks while the main checkout is detached at its tip`, async ($, on) => {
      const b = await landedWorld($, on, [mine()], git)
      b.files.delete(TREE)
      b.repos['/repo'] = { ...b.repos['/repo'], head: 'c2', branch: null }
      expect((await stopped($)).block).toBeUndefined()
    })

    test(`a ${name} unit recorded under a symlinked path, whose real path holds its branch, still blocks`, async ($, on) => {
      const b = await landedWorld($, on, [mine()], git)
      const real = '/Volumes/dev/worktrees/repo/unit-a'
      b.stat = path => (path === TREE ? { kind: 'dir', isLink: true, realPath: real } : undefined)
      b.repos[real] = { head: 'c2', branch: 'unit/a' }
      const block = (await stopped($)).block ?? ''
      expect(block).toContain(`- worktree ${TREE}, branch unit/a (unit unit-a). Run:`)
      expect(block).toContain(`git -C /repo worktree remove ${TREE}`)
    })
  }

  for (const [name, list, git] of [
    ['a unit with no commit of its own', [mine()], { tip: 'c0' }],
    ['a unit whose branch is not merged', [mine()], { tip: 'c2', merged: [] }],
    ['a squash landing not yet committed, whose files match only the working tree, not HEAD', [mine()], { tip: 'c2', merged: [], changed: ['a.ts'], differs: true }],
    ['a squash-landed unit whose tree holds a change', [mine()], { tip: 'c2', merged: [], changed: ['a.ts'], status: ' M a.ts\n' }],
    ['a unit recorded before the ledger kept its start, whose files match', [entry({ session: SID })], { tip: 'c2', merged: [], changed: ['a.ts'] }],
    ['a unit merged into another branch but not into the main checkout HEAD', [mine()], { tip: 'c2', merged: ['feat/x'] }],
    ['a unit merged into HEAD but not into the upstream its branch tracks', [mine()], { tip: 'c2', upstream: 'u1' }],
    ['a removed-tree entry whose database is not the naming form', [mine({ worktree: null, database: 'app' })], { tip: 'c2' }],
    ['a unit whose tree exists and whose database is not the naming form', [mine({ isDatabaseCreated: true, database: 'app' })], { tip: 'c2' }],
    ['a unit whose branch holds a shell metacharacter', [mine({ branch: 'unit/a;touch' })], { tip: 'c2' }],
    ['a unit whose connection holds a shell metacharacter', [mine({ isDatabaseCreated: true, connection: '-h db;touch x' })], { tip: 'c2' }],
    ['a unit whose tree holds a change', [mine()], { tip: 'c2', status: ' M a.ts\n' }],
    ['a unit whose tree holds an untracked file', [mine()], { tip: 'c2', status: '?? b.ts\n' }],
    ['a unit whose tree status fails', [mine()], { tip: 'c2', status: null }],
    ['a unit whose branch is gone', [mine()], {}],
    ['a unit recorded before the ledger kept its start', [entry({ session: SID })], { tip: 'c2' }],
    ["another session's landed unit", [mine({ session: 'old-session' })], { tip: 'c2' }],
    ['a landed unit of another project', [mine({ project: '/other' })], { tip: 'c2' }],
  ] as const) {
    test(`${name} never blocks`, async ($, on) => {
      await landedWorld($, on, list, git)
      expect((await stopped($)).block).toBeUndefined()
    })
  }

  test('a landed unit never blocks when git fails or times out', async ($, on) => {
    const git: Git = { tip: 'c2' }
    await landedWorld($, on, [mine()], git)
    git.isBroken = true
    expect((await stopped($)).block).toBeUndefined()
  })

  test('a sub-agent stop and a stop the engine already continued never block', async ($, on) => {
    await landedWorld($, on, [mine()], { tip: 'c2' })
    expect((await stopped($, { agent_id: SUB, agent_type: 'workbench-dev-team:watson' })).block).toBeUndefined()
    expect((await stopped($, { stop_hook_active: true })).block).toBeUndefined()
    expect((await stopped($)).block).toContain('branch unit/a')
  })

  test('an unattended session never blocks', async ($, on) => {
    await landedWorld($, on, [mine()], { tip: 'c2' }, false)
    expect((await stopped($)).block).toBeUndefined()
  })

  test('an unreadable ledger never blocks', async ($, on) => {
    const b = await landedWorld($, on, [], { tip: 'c2' })
    b.files.set(LEDGER, '{ not json')
    expect((await stopped($)).block).toBeUndefined()
  })

  test("a block from a Stop hook beneath stands alone", async ($, on) => {
    await landedWorld($, on, [mine()], { tip: 'c2' }, true, { block: 'another plugin' })
    expect((await stopped($)).block).toBe('another plugin')
  })
})

describe("AC4: another session's units stay Mike's", () => {
  test('the session-start leftover report still lists them with the ! lines, and a landed own unit is not in it', async ($, on) => {
    const b = world(on, argv => (argv[3] === 'rev-parse' && argv[4] === '--verify' ? { exitCode: 0, stdout: 'c2\n' } : undefined))
    seed(b, [entry({ worktree: null }), entry({ session: SID, start: 'c0', worktree: null, unit: 'mine', branch: 'unit/mine', createdAt: 2 })])
    await $.session.start(start())
    const result = await $.classic.SessionStart({ source: 'startup', session_id: SID, transcript_path: '/t.jsonl', cwd: '/repo' } as never)
    const context = (result.additionalContext ?? []).join('\n')
    expect(context).toContain('- branch unit/a (project /repo, recorded by session old-session at 1970-01-01T00:00:00.001Z). Mike runs:\n  - `! git -C /repo branch -d unit/a`')
    expect(context).not.toContain('unit/mine')
  })
})

const CLONE = '/src/other'
const OUT_ROOT = `${HOME}/Developer/worktrees/other`
const OUT_TREE = `${OUT_ROOT}/pr-1`
const QUIET = 'core.hooksPath=/dev/null'
const OUT_GIT = `git -C ${CLONE}`
const OUT_ADD = `${OUT_GIT} worktree add -b review/1 ${OUT_TREE} abc123`
const OUT_REMOVE = `${OUT_GIT} worktree remove ${OUT_TREE}`
const OUT_DELETE = `${OUT_GIT} branch -D review/1`
const CHECKOUT_READ = 'rev-parse --path-format=absolute --show-toplevel --absolute-git-dir --git-common-dir'
const REPO_READ = 'rev-parse --path-format=absolute --show-toplevel --git-common-dir'

type Clone = { top?: string; gitDir?: string; common?: string; base?: string | null; tip?: string | null; tips?: Record<string, string>; status?: string | null; isUnreadable?: boolean }
type Outside = World & { clones: Record<string, Clone>; quiet: string[][] }

const commonOf = (clones: Record<string, Clone>, dir: string): string | undefined => {
  const clone = dir === '/repo' ? (clones[dir] ?? {}) : clones[dir]
  return clone === undefined ? undefined : (clone.common ?? `${dir}/.git`)
}

function outsideGit(clones: Record<string, Clone>, quiet: string[][]): Run {
  return argv => {
    if (argv[0] === 'bash' && (argv[1] ?? '').endsWith('/scope-facts.sh') && argv[2] === 'dir') {
      const path = argv[3] as string
      const isCommon = Object.keys({ '/repo': {}, ...clones }).some(dir => commonOf(clones, dir) === path)
      return isCommon ? { exitCode: 0, stdout: `${path}\n` } : undefined
    }
    if (argv[0] !== 'git' || argv[1] !== '-C' || argv[3] !== '-c' || argv[4] !== QUIET) return undefined
    quiet.push([...argv])
    const dir = argv[2] as string
    const verb = argv.slice(5).join(' ')
    const clone = clones[dir]
    if (clone?.isUnreadable) throw new Error('git timed out')
    if (verb === CHECKOUT_READ) return clone === undefined ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: `${clone.top ?? dir}\n${clone.gitDir ?? `${dir}/.git`}\n${clone.common ?? `${dir}/.git`}\n` }
    if (verb === REPO_READ) {
      const common = commonOf(clones, dir)
      return common === undefined ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: `${clones[dir]?.top ?? dir}\n${common}\n` }
    }
    if (verb === 'rev-parse --verify -q abc123^{commit}') return clone?.base ? { exitCode: 0, stdout: `${clone.base}\n` } : { exitCode: 1, stdout: '' }
    if (/^rev-parse --verify (-q|--quiet) refs\/heads\//.test(verb)) {
      const tip = clone?.tips?.[(argv.at(-1) as string).slice('refs/heads/'.length)] ?? clone?.tip
      return tip ? { exitCode: 0, stdout: `${tip}\n` } : { exitCode: 1, stdout: '' }
    }
    if (verb === 'status --porcelain') {
      const owner = Object.values(clones).find(other => other.status !== undefined)
      return owner?.status === null ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: owner?.status ?? '' }
    }
    return undefined
  }
}

async function outside($: Engine, on: Parameters<typeof bench>[0], clones: Record<string, Clone> = { [CLONE]: { base: 'c9', tip: 'c9' } }): Promise<Outside> {
  const quiet: string[][] = []
  const b = Object.assign(await attended($, on, outsideGit(clones, quiet)), { clones, quiet })
  return b
}

const review = (overrides: Partial<LedgerEntry> = {}): LedgerEntry =>
  entry({ project: CLONE, session: SID, unit: 'pr-1', worktree: OUT_TREE, branch: 'review/1', database: '', start: 'c9', ...overrides })

describe('a unit of another local clone: the add', () => {
  for (const line of [OUT_ADD, `git -C ${CLONE}/ worktree add -b review/1 ${OUT_TREE}/ abc123`]) {
    test(`the main lane runs ${JSON.stringify(line)}, and the ledger records the clone, the branch and the start, with no database`, async ($, on) => {
      const b = await outside($, on)
      const answer = await bash($, b, line)
      expect([answer.deny, answer.reached]).toEqual([undefined, true])
      expect(entries(b).map(({ createdAt, ...rest }) => [typeof createdAt, rest])).toEqual([
        ['number', { project: CLONE, session: SID, unit: 'pr-1', worktree: OUT_TREE, branch: 'review/1', database: '', connection: '', isDatabaseCreated: false, start: 'c9' }],
      ])
      const note = answer.context.join('\n')
      expect(note).toContain(`recorded the worktree ${OUT_TREE} on the branch review/1, for the clone ${CLONE}.`)
      expect(note).toContain(`The main session may dispatch an agent of any type into it, with ${OUT_TREE} as the brief's Workdir.`)
      expect(note).toContain(`${OUT_GIT} worktree remove ${OUT_TREE}, then ${OUT_GIT} branch -D review/1.`)
      expect(note).not.toMatch(/createdb|database|hooksPath/i)
    })
  }

  test('the guard reads the clone with hooks off before an add of it runs', async ($, on) => {
    const b = await outside($, on)
    expect((await bash($, b, OUT_ADD)).reached).toBe(true)
    expect(b.quiet.map(argv => `${argv[2]} ${argv.slice(5).join(' ')}`)).toEqual([`${CLONE} ${REPO_READ}`, `/repo ${REPO_READ}`, `${CLONE} ${CHECKOUT_READ}`, `${CLONE} rev-parse --verify -q abc123^{commit}`])
  })

  for (const [name, clone, why] of [
    ['a linked worktree', { gitDir: `${CLONE}/.git/worktrees/x`, common: '/src/main/.git' }, `${CLONE} is a linked worktree of the repository at /src/main/.git, not the main checkout of a clone`],
    ['a subfolder of a checkout', { top: '/src' }, `${CLONE} is not the top folder of its checkout, which is /src`],
    ['a folder that is no repository', undefined, `${CLONE} is not a git checkout the guard can read`],
  ] as const) {
    test(`an add from ${name} is refused, records nothing and says how to proceed`, async ($, on) => {
      const b = await outside($, on, clone === undefined ? {} : { [CLONE]: { base: 'c9', ...clone } })
      const answer = await bash($, b, OUT_ADD)
      expectRefused(answer)
      expect(answer.deny).toContain(why)
      expect(answer.deny).toContain('Name the main checkout of the clone with git -C')
      expect(b.files.has(LEDGER)).toBe(false)
    })
  }

  test('an add whose base cannot be read in the clone is refused, because the delete could not be judged later', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { base: null } })
    const answer = await bash($, b, OUT_ADD)
    expectRefused(answer)
    expect(answer.deny).toContain(`the commit abc123 cannot be read in ${CLONE}`)
    expect(answer.deny).toContain('Fetch the commit into that clone first')
    expect(b.files.has(LEDGER)).toBe(false)
  })

  for (const path of [`${ROOT}/pr-1`, `${OUT_ROOT}/a/b`, `${HOME}/Developer/worktrees/other2/pr-1`, OUT_ROOT]) {
    test(`an add from the clone at ${path}, outside that clone's worktree root, is refused`, async ($, on) => {
      const b = await outside($, on)
      const answer = await bash($, b, `${OUT_GIT} worktree add -b review/1 ${path} abc123`)
      expectRefused(answer)
      expect(answer.deny).toContain(`is not a unit folder directly under the worktree root of the clone ${CLONE} ${OUT_ROOT}.`)
    })
  }

  for (const line of [`git -C src/other worktree add -b review/1 ${OUT_TREE}`, `git -C /src/../src/other worktree add -b review/1 ${OUT_TREE}`]) {
    test(`an add that names the clone by no clean absolute path, ${JSON.stringify(line)}, is refused with both accepted forms`, async ($, on) => {
      const b = await outside($, on)
      const answer = await bash($, b, line)
      expectRefused(answer)
      expect(answer.deny).toContain('names no other clone by its absolute path')
      expect(answer.deny).toContain('or as git -C <absolute clone path> worktree add ... for a unit of another clone.')
    })
  }

  test('a sub-agent add from another clone is refused and recorded nowhere', async ($, on) => {
    const b = await outside($, on)
    const answer = await bash($, b, OUT_ADD, { agentId: SUB })
    expectRefused(answer)
    expect(answer.deny).toContain('a sub-agent may not create')
    expect(b.files.has(LEDGER)).toBe(false)
  })

  test('an add onto a unit another session holds is refused', async ($, on) => {
    const b = await outside($, on)
    seed(b, [review({ session: 'old-session' })])
    const answer = await bash($, b, OUT_ADD)
    expectRefused(answer)
    expect(answer.deny).toContain(`the provisioning ledger already holds ${OUT_TREE}`)
  })
})

describe('every git read in another clone or its tree runs with hooks off', () => {
  test('the add, the removal and the branch delete run no git there without the option, but the gate read of the common folder', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { base: 'c9', tip: 'c9', status: '' } })
    const from = b.runs.length
    expect((await bash($, b, OUT_ADD)).reached).toBe(true)
    b.files.set(OUT_TREE, '')
    expect((await bash($, b, OUT_DELETE)).reached).toBe(true)
    expect((await bash($, b, OUT_REMOVE)).reached).toBe(true)
    const there = b.runs.slice(from).filter(argv => argv[0] === 'git' && argv.some(word => word === CLONE || word.startsWith(`${OUT_ROOT}/`)))
    const plain = there.filter(argv => !(argv[3] === '-c' && argv[4] === QUIET)).map(argv => argv.slice(2).join(' '))
    expect([...new Set(plain)]).toEqual([`${CLONE} rev-parse --path-format=absolute --git-common-dir`])
    expect(there.filter(argv => argv[3] === '-c').map(argv => argv.slice(5, 7).join(' '))).toEqual([
      'rev-parse --path-format=absolute',
      'rev-parse --path-format=absolute',
      'rev-parse --verify',
      'rev-parse --path-format=absolute',
      'rev-parse --verify',
      'status --porcelain',
      'rev-parse --path-format=absolute',
    ])
  })
})

describe('two clones that share a folder name share a worktree root, and never stand in for each other', () => {
  const ONE = '/src/one/tool'
  const TWO = '/src/two/tool'
  const SHARED = `${HOME}/Developer/worktrees/tool/x`

  test('the second clone cannot add a unit of the same name, nor remove or delete the first clone\'s unit', async ($, on) => {
    const b = await outside($, on, { [ONE]: { base: 'c9', tip: 'c9' }, [TWO]: { base: 'c9', tip: 'c9' } })
    expect((await bash($, b, `git -C ${ONE} worktree add -b review/x ${SHARED} abc123`)).reached).toBe(true)
    const again = await bash($, b, `git -C ${TWO} worktree add -b review/y ${SHARED} abc123`)
    expectRefused(again)
    expect(again.deny).toContain(`the provisioning ledger already holds ${SHARED}`)
    const removed = await bash($, b, `git -C ${TWO} worktree remove ${SHARED}`)
    expectRefused(removed)
    expect(removed.deny).toContain(`the provisioning ledger holds no unit worktree ${SHARED} for the clone ${TWO}`)
    expect((await bash($, b, `git -C ${TWO} branch -D review/x`)).reached).toBe(true)
    expect((await bash($, b, `git -C ${ONE} worktree remove ${SHARED}`)).reached).toBe(true)
    expect(entries(b).map(e => [e.project, e.worktree])).toEqual([[ONE, null]])
  })

  test("a clone named like the project shares its root, and neither one's unit is taken for the other's", async ($, on) => {
    const same = '/src/repo'
    const b = await outside($, on, { [same]: { base: 'c9' } })
    await bash($, b, ADD)
    const clash = await bash($, b, `git -C ${same} worktree add -b review/1 ${TREE} abc123`)
    expectRefused(clash)
    expect(clash.deny).toContain(`the provisioning ledger already holds ${TREE}`)
    expect((await bash($, b, `git -C ${same} worktree add -b review/1 ${ROOT}/pr-1 abc123`)).reached).toBe(true)
    expectRefused(await bash($, b, `git worktree remove ${ROOT}/pr-1`))
    expectRefused(await bash($, b, `git -C ${same} worktree remove ${TREE}`))
    expect(entries(b).map(e => [e.project, e.worktree, e.database])).toEqual([
      ['/repo', TREE, DB],
      [same, `${ROOT}/pr-1`, ''],
    ])
  })
})

describe('a unit of another local clone: the removal', () => {
  for (const line of [OUT_REMOVE, `git -C ${CLONE} worktree remove ${OUT_TREE}/`]) {
    test(`the main lane runs ${JSON.stringify(line)} for its own unit, and the ledger notes it`, async ($, on) => {
      const b = await outside($, on)
      seed(b, [review()])
      expect(await bash($, b, line)).toEqual({ deny: undefined, reached: true, context: [] })
      expect(entries(b)).toEqual([review({ worktree: null })])
    })
  }

  test("another session's unit is refused, names that session, and gives Mike's line without the hooks option", async ($, on) => {
    const b = await outside($, on)
    seed(b, [review({ session: 'old-session' })])
    const answer = await bash($, b, OUT_REMOVE)
    expectRefused(answer)
    expect(answer.deny).toContain('belongs to a unit that session old-session recorded in the provisioning ledger, not this session')
    expect(answer.deny).toContain(`Report it to Mike, who cleans it up himself with the ! prefix: ! ${OUT_REMOVE}`)
    expect(answer.deny).not.toContain('hooksPath')
    expect(entries(b)).toEqual([review({ session: 'old-session' })])
  })

  test('a forced removal, a sub-agent removal and a tree the ledger did not record are refused', async ($, on) => {
    const b = await outside($, on)
    seed(b, [review()])
    expectRefused(await bash($, b, `${OUT_GIT} worktree remove --force ${OUT_TREE}`))
    const sub = await bash($, b, OUT_REMOVE, { agentId: SUB })
    expectRefused(sub)
    expect(sub.deny).toContain('a sub-agent may not remove')
    expectRefused(await bash($, b, `${OUT_GIT} worktree remove ${OUT_ROOT}/handmade`))
    expect(entries(b)).toEqual([review()])
  })

  test('a forged entry outside the clone root, or a tree swapped for a link, reaches nothing', async ($, on) => {
    const b = await outside($, on)
    seed(b, [review({ worktree: CLONE, unit: 'other' }), review({ worktree: `${OUT_ROOT}/pr-2`, unit: 'pr-1', createdAt: 2 })])
    expectRefused(await bash($, b, `${OUT_GIT} worktree remove ${CLONE}`))
    expectRefused(await bash($, b, `${OUT_GIT} worktree remove ${OUT_ROOT}/pr-2`))
    seed(b, [review()])
    b.stat = path => (path === OUT_TREE ? { kind: 'dir', isLink: true, realPath: '/repo' } : undefined)
    const swapped = await bash($, b, OUT_REMOVE)
    expectRefused(swapped)
    expect(swapped.deny).toContain('a symbolic link stands in its place or above it')
  })

  test('a clone root linked outside the allowed roots is refused', async ($, on) => {
    const b = await outside($, on)
    b.stat = path => (path === OUT_ROOT ? { kind: 'dir' as const, isLink: true, realPath: `${HOME}/Developer` } : undefined)
    const answer = await bash($, b, OUT_ADD)
    expectRefused(answer)
    expect(answer.deny).toContain(`the worktree root ${OUT_ROOT} resolves to ${HOME}/Developer, outside the allowed roots`)
  })
})

describe("the session's own repository is never recorded as another clone", () => {
  const SUBFOLDER = '/repo/src'
  const ALIAS = '/alias/repo'
  const OWN: Record<string, Clone> = { [CLONE]: { base: 'c9', tip: 'c9' }, [SUBFOLDER]: { top: '/repo', common: '/repo/.git', base: 'c9' }, [ALIAS]: { top: '/repo', common: '/repo/.git', base: 'c9' } }

  for (const dir of [SUBFOLDER, ALIAS]) {
    for (const verb of ['add -b review/1', 'remove']) {
      test(`a worktree ${verb} that names the project as ${dir} is refused, records nothing and says how to run it`, async ($, on) => {
        const b = await outside($, on, OWN)
        seed(b, [entry({ session: SID })])
        const answer = await bash($, b, `git -C ${dir} worktree ${verb} ${TREE}`)
        expectRefused(answer)
        expect(answer.deny).toContain(`names ${dir}, which is in the session's own repository, so it is no unit of another clone`)
        expect(answer.deny).toContain(`For a unit of this project, run it as git -C /repo worktree ${verb.split(' ')[0]} ...`)
        expect(entries(b)).toEqual([entry({ session: SID })])
      })
    }
  }

  test('a session in a linked worktree that names the main checkout is refused, and told to name its own folder', async ($, on) => {
    const b = await outside($, on, { '/wt': { top: '/wt', gitDir: '/repo/.git/worktrees/wt', common: '/repo/.git' }, '/repo': {} })
    b.root = '/wt'
    b.cwd = '/wt'
    for (const verb of ['add -b review/1', 'remove']) {
      const answer = await bash($, b, `git -C /repo worktree ${verb} ${TREE}`)
      expectRefused(answer)
      expect(answer.deny).toContain("names /repo, which is in the session's own repository")
      expect(answer.deny).toContain(`run it as git -C /wt worktree ${verb.split(' ')[0]} ...`)
    }
    expect(b.files.has(LEDGER)).toBe(false)
  })

  test('a clone whose repository the guard cannot read is refused, because it may be the project', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { base: 'c9', isUnreadable: true } })
    seed(b, [review()])
    for (const line of [`git -C ${CLONE} worktree add -b review/2 ${OUT_ROOT}/pr-2 abc123`, `git -C ${CLONE} worktree remove ${OUT_TREE}`]) {
      const answer = await bash($, b, line)
      expectRefused(answer)
      expect(answer.deny).toContain(`the guard cannot read whether ${CLONE} is in the session's own repository`)
    }
    expect(entries(b)).toEqual([review()])
  })

  test('another clone still reads as another clone beside these checks', async ($, on) => {
    const b = await outside($, on, OWN)
    expect((await bash($, b, `git -C ${CLONE} worktree add -b review/1 ${OUT_TREE} abc123`)).reached).toBe(true)
    expect(entries(b).map(e => [e.project, e.database])).toEqual([[CLONE, '']])
  })
})

describe('a submodule and a clone with a separate git folder count as local clones from their main checkout', () => {
  const CLONES: [string, string, string][] = [
    ['a submodule', '/src/super/sub', '/src/super/.git/modules/sub'],
    ['a clone with a separate git folder', '/src/sep', '/store/sep.git'],
  ]
  for (const [name, dir, git] of CLONES) {
    const root = `${HOME}/Developer/worktrees/${dir.slice(dir.lastIndexOf('/') + 1)}`
    test(`${name}: the add, the removal and the branch delete run, and the ledger records the clone`, async ($, on) => {
      const b = await outside($, on, { [dir]: { gitDir: git, common: git, base: 'c9', tip: 'c9' } })
      expect((await bash($, b, `git -C ${dir} worktree add -b review/1 ${root}/pr-1 abc123`)).reached).toBe(true)
      expect(entries(b).map(e => [e.project, e.worktree, e.database, e.start])).toEqual([[dir, `${root}/pr-1`, '', 'c9']])
      expect((await bash($, b, `git -C ${dir} worktree remove ${root}/pr-1`)).reached).toBe(true)
      expect((await bash($, b, `git -C ${dir} branch -D review/1`)).reached).toBe(true)
      expect(entries(b).map(e => e.worktree)).toEqual([null])
    })

    test(`${name}: an add from its linked worktree is refused, with advice that holds for it`, async ($, on) => {
      const linked = `${dir}-wt`
      const b = await outside($, on, { [linked]: { gitDir: `${git}/worktrees/wt`, common: git, base: 'c9' } })
      const answer = await bash($, b, `git -C ${linked} worktree add -b review/1 ${HOME}/Developer/worktrees/${linked.slice(linked.lastIndexOf('/') + 1)}/pr-1 abc123`)
      expectRefused(answer)
      expect(answer.deny).toContain(`${linked} is a linked worktree of the repository at ${git}, not the main checkout of a clone`)
      expect(answer.deny).toContain('Name the main checkout of the clone with git -C: the folder the repository is checked out into, where git rev-parse --show-toplevel prints that same folder and --absolute-git-dir equals --git-common-dir.')
      expect(answer.deny).toContain('Do not take the path from git worktree list: for a submodule or a clone with a separate git folder, its first line shows the git folder, not the checkout.')
      expect(answer.deny).not.toContain('shows first for it')
      expect(answer.deny).not.toContain('own .git')
      expect(b.files.has(LEDGER)).toBe(false)
    })
  }
})

describe('a unit of another local clone: the branch delete', () => {
  for (const line of [OUT_DELETE, `git -C ${CLONE} -c ${QUIET} branch -D review/1`, `git -C ${CLONE} branch -d review/1`, `git -c ${QUIET} -C ${CLONE} branch --delete review/1`]) {
    test(`${JSON.stringify(line)} runs for this session's unit whose tree is gone and whose branch is still at its start`, async ($, on) => {
      const b = await outside($, on)
      seed(b, [review({ worktree: null })])
      expect((await bash($, b, line)).reached).toBe(true)
    })
  }

  test('a delete whose tree is still there and clean runs, and the guard read its status with hooks off', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: 'c9', status: '' } })
    seed(b, [review()])
    b.files.set(OUT_TREE, '')
    expect((await bash($, b, OUT_DELETE)).reached).toBe(true)
    expect(b.quiet.filter(argv => argv[2] === OUT_TREE).map(argv => argv.slice(3).join(' '))).toEqual([`-c ${QUIET} status --porcelain`])
  })

  for (const [name, clone, why] of [
    ['a tree that holds a change', { tip: 'c9', status: ' M a.ts\n' }, `the unit worktree ${OUT_TREE} still holds a change or an untracked file`],
    ['a tree that holds an untracked file', { tip: 'c9', status: '?? b.ts\n' }, `the unit worktree ${OUT_TREE} still holds a change or an untracked file`],
    ['a tree whose status fails', { tip: 'c9', status: null }, 'or its status cannot be read'],
  ] as const) {
    test(`a delete with ${name} is refused, and says to remove the tree first`, async ($, on) => {
      const b = await outside($, on, { [CLONE]: clone })
      seed(b, [review()])
      b.files.set(OUT_TREE, '')
      const answer = await bash($, b, OUT_DELETE)
      expectRefused(answer)
      expect(answer.deny).toContain(why)
      expect(answer.deny).toContain(`Remove the tree first with ${OUT_REMOVE}`)
    })
  }

  test('a delete of a branch with commits of its own is refused, and names both commits', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: 'c10' } })
    seed(b, [review({ worktree: null })])
    const answer = await bash($, b, OUT_DELETE)
    expectRefused(answer)
    expect(answer.deny).toContain(`the branch review/1 in ${CLONE} holds commits of its own: it points at c10, and its add started it at c9`)
    expect(answer.deny).toContain('Delete nothing. Report the branch to Mike, because those commits may be work.')
  })

  for (const [name, clone, list] of [
    ['a branch whose tip cannot be read', { tip: null }, [review({ worktree: null })]],
    ['an entry that kept no start', { tip: 'c9' }, [{ ...review({ worktree: null }), start: undefined }]],
  ] as const) {
    test(`a delete of ${name} is refused`, async ($, on) => {
      const b = await outside($, on, { [CLONE]: clone })
      seed(b, list)
      const answer = await bash($, b, OUT_DELETE)
      expectRefused(answer)
      expect(answer.deny).toContain('still points at the commit its add started from')
    })
  }

  test("a delete of another session's unit branch is refused, and Mike's line deletes the unmoved branch with -D", async ($, on) => {
    const b = await outside($, on)
    seed(b, [review({ session: 'old-session', worktree: null })])
    const answer = await bash($, b, OUT_DELETE)
    expectRefused(answer)
    expect(answer.deny).toContain(`the branch review/1 in ${CLONE} belongs to a unit that session old-session recorded`)
    expect(answer.deny).toContain(`! ${OUT_GIT} branch -D review/1`)
  })

  test("a delete of another session's unit runs no status in that session's tree", async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: 'c9', status: '' } })
    seed(b, [review({ session: 'old-session' })])
    b.files.set(OUT_TREE, '')
    expectRefused(await bash($, b, OUT_DELETE))
    expect(b.runs.filter(argv => argv.includes(OUT_TREE))).toEqual([])
    expect(b.quiet.map(argv => argv.slice(5, 7).join(' '))).toEqual(['rev-parse --path-format=absolute', 'rev-parse --path-format=absolute', 'rev-parse --verify'])
  })

  for (const line of ['git -C src/other branch -D review/1', `git --git-dir=${CLONE}/.git branch -D review/1`, `GIT_DIR=${CLONE}/.git git branch -D review/1`, `env git -C ${CLONE} branch -D review/1`, 'cd "$X" && git branch -D review/1']) {
    test(`a delete of a recorded name whose repository the guard cannot place, ${JSON.stringify(line)}, is refused`, async ($, on) => {
      const b = await outside($, on)
      seed(b, [review({ worktree: null })])
      const answer = await bash($, b, line)
      expectRefused(answer)
      expect(answer.deny).toContain('the guard cannot tell which repository the delete reaches')
      expect(answer.deny).toContain('Delete it alone on its line, as git -C <absolute clone path> branch -D <branch>, with no variable, wrapper or git directory option.')
    })
  }

  test('a delete the guard cannot place runs when the recorded branch no longer exists in its clone', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: null } })
    seed(b, [review({ worktree: null })])
    expect((await bash($, b, 'git -C src/other branch -D review/1')).reached).toBe(true)
  })

  for (const line of ['git branch -D review/1', 'git -C /repo branch -D review/1', `git -C ${CLONE} branch -D review/2`, 'true && git branch -D unit/x']) {
    test(`${JSON.stringify(line)}, in the project or of a name the ledger holds for no other clone, keeps today's verdict`, async ($, on) => {
      const b = await outside($, on, { [CLONE]: { tip: 'c10' } })
      seed(b, [review({ session: 'old-session' })])
      expect((await bash($, b, line)).reached).toBe(true)
    })
  }

  test('a sub-agent may not delete a review branch the ledger recorded', async ($, on) => {
    const b = await outside($, on)
    seed(b, [review({ worktree: null })])
    expectRefused(await bash($, b, OUT_DELETE, { agentId: SUB }))
  })
})

describe('a branch delete is judged by the repository it reaches and by the entry that describes the present branch', () => {
  const LINK = '/links/other'
  const LINKED = '/wt/other-linked'
  const NESTED = '/repo/vendor/other'
  const spelled = (dir: string): Record<string, Clone> => ({ [CLONE]: { tip: 'c9', status: '' }, [dir]: { common: `${CLONE}/.git` } })

  for (const [name, stale] of [
    ["this session's own cleaned entry", review({ worktree: null, start: 'c5' })],
    ["another session's cleaned entry", review({ session: 'old-session', worktree: null, start: 'c5' })],
    ["another session's entry whose tree is still named", review({ session: 'old-session', start: 'c5' })],
  ] as const) {
    test(`a reused review branch is deleted on its current unit, whatever ${name} says`, async ($, on) => {
      const b = await outside($, on)
      seed(b, [stale, review({ worktree: null, createdAt: 2 })])
      expect((await bash($, b, OUT_DELETE)).reached).toBe(true)
    })
  }

  test('the newest entry decides even when it is listed first, and its moved branch is refused', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: 'c5' } })
    seed(b, [review({ worktree: null, createdAt: 2 }), review({ worktree: null, start: 'c5' })])
    const answer = await bash($, b, OUT_DELETE)
    expectRefused(answer)
    expect(answer.deny).toContain('it points at c5, and its add started it at c9')
  })

  test('a current unit whose tree is removed is still the present one', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: 'c10' } })
    seed(b, [review({ worktree: null, start: 'c10' }), review({ worktree: null, createdAt: 2 })])
    expectRefused(await bash($, b, OUT_DELETE))
  })

  for (const [name, dir, clones] of [
    ['a symbolic link to the clone', LINK, spelled(LINK)],
    ['the clone in another letter case', '/src/OTHER', spelled('/src/OTHER')],
    ['another linked worktree of the clone', LINKED, spelled(LINKED)],
  ] as const) {
    for (const [why, change, text] of [
      ['commits of its own', { tip: 'c10' }, 'holds commits of its own'],
      ['a dirty tree', { status: ' M a.ts\n' }, 'still holds a change or an untracked file'],
      ['another session', { session: 'old-session' }, 'belongs to a unit that session old-session recorded'],
    ] as const) {
      test(`a delete through ${name} is refused for ${why}`, async ($, on) => {
        const isEntry = 'session' in change
        const b = await outside($, on, { ...clones, [CLONE]: { tip: 'c9', status: '', ...(isEntry ? {} : change) } })
        seed(b, [review(isEntry ? change : {})])
        b.files.set(OUT_TREE, '')
        const answer = await bash($, b, `git -C ${dir} branch -D review/1`)
        expectRefused(answer)
        expect(answer.deny).toContain(text)
      })
    }

    test(`a delete through ${name} runs for this session's clean unit at its start`, async ($, on) => {
      const b = await outside($, on, clones)
      seed(b, [review()])
      b.files.set(OUT_TREE, '')
      expect((await bash($, b, `git -C ${dir} branch -D review/1`)).reached).toBe(true)
    })
  }

  test('a delete in a clone nested inside the project folder is checked against its entry', async ($, on) => {
    const b = await outside($, on, { [NESTED]: { tip: 'c10' } })
    seed(b, [review({ project: NESTED, worktree: null })])
    const answer = await bash($, b, `git -C ${NESTED} branch -D review/1`)
    expectRefused(answer)
    expect(answer.deny).toContain(`the branch review/1 in ${NESTED} holds commits of its own`)
  })

  test('a delete after a cd into the clone is placed there and checked', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: 'c10' } })
    seed(b, [review({ worktree: null })])
    expect((await bash($, b, `cd ${CLONE} && git branch -D review/1`)).deny).toContain('holds commits of its own')
    b.clones[CLONE] = { tip: 'c9' }
    expect((await bash($, b, `cd ${CLONE} && git branch -D review/1`)).reached).toBe(true)
  })

  for (const [line, isRefused] of [
    [`${OUT_GIT} update-ref -d refs/heads/review/1`, true],
    [`git -C ${CLONE} update-ref --delete refs/heads/REVIEW/1`, true],
    [`git -C ${CLONE} update-ref -d refs/heads/review/2`, false],
  ] as const) {
    test(`${JSON.stringify(line)}, once Mike approves the branch reset, is ${isRefused ? 'still refused for' : 'run without'} commits of its own`, async ($, on) => {
      const b = await outside($, on, { [CLONE]: { tips: { 'review/1': 'c10', 'review/2': 'c9' } } })
      seed(b, [review({ worktree: null }), review({ worktree: null, unit: 'pr-2', branch: 'review/2', createdAt: 2 })])
      b.repos[CLONE] = { head: 'c9', pushed: 'c9', branch: 'main', originHead: 'main', originUrl: 'git@github.com:o/other.git' }
      const gated = (await bash($, b, line)).deny ?? ''
      const [, repository, branch] = /the repository (\S+), and the branch (\S+)\./.exec(gated) ?? []
      b.pick = 'Run it'
      const question = { tool: 'AskUserQuestion', questions: [{ question: `Run \`${line}\` in ${repository}, on ${branch}?`, header: 'Approve', options: [{ label: 'Run it', description: 'Run it' }, { label: 'Not now', description: 'Not now' }], multiSelect: false }] }
      expect((await $.tool.call(question as never)).deny).toBeUndefined()
      const answer = await bash($, b, line)
      if (isRefused) {
        expectRefused(answer)
        expect(answer.deny).toContain(`the branch review/1 in ${CLONE} holds commits of its own`)
      } else expect(answer.reached).toBe(true)
    })
  }

  for (const [line, isRefused] of [
    [`git -C ${CLONE} branch -D REVIEW/1`, true],
    [`git -C ${CLONE} branch -D review/2 review/1`, true],
    [`git -C ${CLONE} branch -D review/1 && git -C ${CLONE} branch -D review/2`, true],
    [`git -C ${CLONE} branch -D review/2`, false],
  ] as const) {
    test(`${JSON.stringify(line)} is ${isRefused ? 'refused' : 'run'} when review/1 holds commits of its own and review/2 does not`, async ($, on) => {
      const b = await outside($, on, { [CLONE]: { tips: { 'review/1': 'c10', 'review/2': 'c9' } } })
      seed(b, [review({ worktree: null }), review({ worktree: null, unit: 'pr-2', branch: 'review/2', createdAt: 2 })])
      const answer = await bash($, b, line)
      if (isRefused) {
        expectRefused(answer)
        expect(answer.deny).toContain(`the branch review/1 in ${CLONE} holds commits of its own`)
      } else expect(answer.reached).toBe(true)
    })
  }

  test('two branches on one line both run when each passes', async ($, on) => {
    const b = await outside($, on)
    seed(b, [review({ worktree: null }), review({ worktree: null, unit: 'pr-2', branch: 'review/2', createdAt: 2 })])
    expect((await bash($, b, `git -C ${CLONE} branch -D review/1 review/2`)).reached).toBe(true)
  })

  test('a forged entry whose tree is no unit folder is refused, and no status runs at its path', async ($, on) => {
    const b = await outside($, on, { [CLONE]: { tip: 'c9', status: '' } })
    seed(b, [review({ worktree: '/forged/tree' })])
    b.files.set('/forged/tree', '')
    const answer = await bash($, b, OUT_DELETE)
    expectRefused(answer)
    expect(answer.deny).toContain('names /forged/tree, which is not a unit folder under the worktree root')
    expect(b.runs.filter(argv => argv.includes('/forged/tree'))).toEqual([])
  })

  for (const line of ['cd /repo && git branch -D review/1', 'git merge --squash review/1 && git branch -D review/1', 'git -C /repo/src branch -D review/1', 'git branch -D Review/1']) {
    test(`the project line ${JSON.stringify(line)} runs beside a cleaned and a foreign entry of the same name`, async ($, on) => {
      const b = await outside($, on, { [CLONE]: { tip: 'c10' }, '/repo/src': { top: '/repo', common: '/repo/.git' } })
      seed(b, [review({ worktree: null }), review({ session: 'old-session', createdAt: 2 })])
      expect((await bash($, b, line)).reached).toBe(true)
    })
  }

  describe('with an unreadable ledger', () => {
    for (const line of ['git branch -D unit/a', 'git -C /repo branch -D unit/a', 'cd /repo && git branch -D unit/a', 'git merge --squash unit/a && git branch -D unit/a']) {
      test(`the project delete ${JSON.stringify(line)} still runs`, async ($, on) => {
        const b = await outside($, on)
        b.files.set(LEDGER, '{nope')
        expect((await bash($, b, line)).reached).toBe(true)
      })
    }

    for (const line of [OUT_DELETE, `git -C ${LINK} branch -D review/1`, 'git -C src/other branch -D review/1', `cd ${CLONE} && git branch -D review/1`, `git --git-dir=${CLONE}/.git branch -D review/1`]) {
      test(`a delete that may reach another repository, ${JSON.stringify(line)}, is refused and says how to proceed`, async ($, on) => {
        const b = await outside($, on, spelled(LINK))
        b.files.set(LEDGER, '{nope')
        const answer = await bash($, b, line)
        expectRefused(answer)
        expect(answer.deny).toContain(`the provisioning ledger at ${LEDGER} cannot be read (the file is not valid JSON)`)
        expect(answer.deny).toContain("Delete nothing outside the project until the ledger reads. A delete in the session's project still runs. Report the ledger to Mike, who repairs or moves the file.")
      })
    }
  })

  test('the rules describe the delete check', () => {
    expect(LEDGER_RULES).toContain('It finds the repository the delete reaches by its git common folder, however the path is spelled, and judges the newest ledger entry for that branch name in that repository')
    expect(LEDGER_RULES).toContain("A delete in the session's own project is not checked. While the ledger cannot be read, a main-session delete that may reach another repository is refused.")
  })
})

describe('a branch delete that names its repository with a tilde gets the verdict of the full path', () => {
  const HOMED = `${HOME}/src/other`
  const PROJECT = `${HOME}/proj`
  const clones = (change: Clone = {}): Record<string, Clone> => ({ [CLONE]: { tip: 'c9', status: '', ...change }, [HOMED]: { common: `${CLONE}/.git` }, [PROJECT]: { top: '/repo', common: '/repo/.git' } })
  const UNPLACED = 'the guard cannot tell which repository the delete reaches'

  for (const [spelling, full] of [
    ['git -C ~/src/other', `git -C ${HOMED}`],
    ['cd ~/src/other && git', `cd ${HOMED} && git`],
    ['git -C ~ -C src/other', `git -C ${HOMED}`],
  ] as const) {
    for (const [why, change, text] of [
      ['commits of its own', { tip: 'c10' }, 'holds commits of its own'],
      ['a dirty tree', { status: ' M a.ts\n' }, 'still holds a change or an untracked file'],
    ] as const) {
      test(`${JSON.stringify(spelling)} is refused for ${why}, as ${JSON.stringify(full)} is`, async ($, on) => {
        const b = await outside($, on, clones(change))
        seed(b, [review()])
        b.files.set(OUT_TREE, '')
        for (const line of [`${spelling} branch -D review/1`, `${full} branch -D review/1`]) {
          const answer = await bash($, b, line)
          expectRefused(answer)
          expect([line, answer.deny?.includes(text)]).toEqual([line, true])
        }
      })
    }

    test(`${JSON.stringify(spelling)} runs for this session's clean unit at its start, as ${JSON.stringify(full)} does`, async ($, on) => {
      const b = await outside($, on, clones())
      seed(b, [review()])
      b.files.set(OUT_TREE, '')
      for (const line of [`${spelling} branch -D review/1`, `${full} branch -D review/1`]) expect([line, (await bash($, b, line)).reached]).toEqual([line, true])
    })
  }

  for (const [spelled, full] of [
    ['cd ~/src/other && git branch -D review/1 && echo "done"', `cd ${HOMED} && git branch -D review/1 && echo "done"`],
    ["git -C ~/src/other branch -D 'review/1'", `git -C ${HOMED} branch -D 'review/1'`],
    ['cd ~/src/other && git branch -D review/1 && echo $HOME', `cd ${HOMED} && git branch -D review/1 && echo $HOME`],
    ['cd ~/src/other && git branch -D "review/1" && echo "~ is home"', `cd ${HOMED} && git branch -D "review/1" && echo "~ is home"`],
    ['(cd ~/src/other; git branch -D review/1)', `(cd ${HOMED}; git branch -D review/1)`],
    ["# the unit's work landed\ngit -C ~/src/other branch -D review/1", `# the unit's work landed\ngit -C ${HOMED} branch -D review/1`],
    ["cat <<EOF >/dev/null\nthe unit's work landed\nEOF\ngit -C ~/src/other branch -D review/1", `cat <<EOF >/dev/null\nthe unit's work landed\nEOF\ngit -C ${HOMED} branch -D review/1`],
  ] as const) {
    for (const [why, change, text] of [
      ['commits of its own', { tip: 'c10' }, 'holds commits of its own'],
      ['a dirty tree', { status: ' M a.ts\n' }, 'still holds a change or an untracked file'],
      ['nothing of its own', {}, undefined],
    ] as const) {
      test(`${JSON.stringify(spelled)}, with a quote or HOME elsewhere on the line, gets the verdict of ${JSON.stringify(full)} for ${why}`, async ($, on) => {
        const b = await outside($, on, clones(change))
        seed(b, [review()])
        b.files.set(OUT_TREE, '')
        for (const line of [spelled, full]) {
          const answer = await bash($, b, line)
          expect([line, answer.reached, answer.deny?.includes(UNPLACED) ?? false, text === undefined || (answer.deny?.includes(text) ?? false)]).toEqual([line, text === undefined, false, true])
        }
      })
    }
  }

  for (const line of ['git -C ~/proj branch -D review/1', `git -C ${PROJECT} branch -D review/1`, 'cd ~/proj && git branch -D review/1']) {
    test(`the project delete ${JSON.stringify(line)} runs beside a recorded branch of the same name in another clone`, async ($, on) => {
      const b = await outside($, on, clones({ tip: 'c10' }))
      seed(b, [review({ session: 'old-session' })])
      expect((await bash($, b, line)).reached).toBe(true)
    })
  }

  for (const line of ['git -C ~/proj branch -D unit/a', `git -C ${PROJECT} branch -D unit/a`]) {
    test(`with an unreadable ledger, the project delete ${JSON.stringify(line)} still runs`, async ($, on) => {
      const b = await outside($, on, clones())
      b.files.set(LEDGER, '{nope')
      expect((await bash($, b, line)).reached).toBe(true)
    })
  }

  for (const line of ['git -C ~/src/other branch -D review/1', `git -C ${HOMED} branch -D review/1`]) {
    test(`with an unreadable ledger, the delete in another clone ${JSON.stringify(line)} is refused`, async ($, on) => {
      const b = await outside($, on, clones())
      b.files.set(LEDGER, '{nope')
      const answer = await bash($, b, line)
      expectRefused(answer)
      expect(answer.deny).toContain(`the provisioning ledger at ${LEDGER} cannot be read (the file is not valid JSON)`)
    })
  }

  for (const line of [
    'git -C "~/src/other" branch -D review/1',
    "git -C '~/src/other' branch -D review/1",
    "git -C '~'/src/other branch -D review/1",
    'git -C \\~/src/other branch -D review/1',
    'git -C ~tester/src/other branch -D review/1',
    'git -C ~+/src/other branch -D review/1',
    'cd "~/src/other" && git branch -D review/1',
    'HOME=/Users/tester git -C ~/src/other branch -D review/1',
    'export HOME=/Users/tester && git -C ~/src/other branch -D review/1',
    'unset HOME; git -C ~/src/other branch -D review/1',
    'cd /repo && HOME=/Users/tester cd ~/src/other && git branch -D review/1',
    'git -C ~"/src/other" branch -D review/1',
    "cd ~'/src/other' && git branch -D review/1",
    'cd \\~/src/other && git branch -D review/1',
    'cd ~/src/other && git -C "~/src/other" branch -D review/1',
    'declare HOME=/Users/tester; cd ~/src/other && git branch -D review/1',
    'HOME+=/x; git -C ~/src/other branch -D review/1',
  ]) {
    test(`${JSON.stringify(line)} stays unplaced, and is refused while the recorded branch exists`, async ($, on) => {
      const b = await outside($, on, clones())
      seed(b, [review()])
      b.files.set(OUT_TREE, '')
      const answer = await bash($, b, line)
      expectRefused(answer)
      expect(answer.deny).toContain(UNPLACED)
    })
  }

  const dirsOf = (line: string) => deleteSitesOf(line, parseShell(line), '/repo', HOME, () => null).flatMap(site => site.dirs)

  test('a tilde inside quotes or after an escape stays unplaced, wherever it sits in the word', () => {
    for (const line of [
      'git -C "/tmp/a ~/b" branch -D x',
      "git -C '/tmp/a ~/b' branch -D x",
      'git -C "/tmp/a (~/b" branch -D x',
      'git -C "/tmp/a;~" branch -D x',
      'git -C "/tmp/\\"a ~/b" branch -D x',
      'git -C /tmp/a\\ ~/b branch -D x',
      'echo "~/b ~" && git -C "/tmp/a ~/b" branch -D x',
      'git -C "/tmp/a # it\'s ~/b" branch -D x',
      "git -C /tmp/a#'b ~/c' branch -D x",
      "cat <<EOF\nit's\n~\nEOF\ngit -C '~/src/other' branch -D x",
    ])
      expect([line, dirsOf(line)]).toEqual([line, [undefined]])
  })

  test('an unquoted tilde that starts its word is the home folder, beside quotes and escapes elsewhere on the line', () => {
    for (const line of [
      'git -C ~/src/other branch -D x',
      'echo "a ~/b" && git -C ~/src/other branch -D x',
      "echo 'a ~/b' && git -C ~/src/other branch -D x",
      'echo \\" && git -C ~/src/other branch -D x',
      "echo it\\'s && git -C ~/src/other branch -D 'x'",
      'git -C ~/src/other branch -D x && echo "~ is home"',
    ])
      expect([line, dirsOf(line)]).toEqual([line, [`${HOME}/src/other`]])
  })

  test('an apostrophe in a comment or a heredoc body opens no quote, so a tilde on a later line is the home folder', () => {
    for (const line of [
      "# the unit's work landed\ngit -C ~/src/other branch -D x",
      "echo done # it's landed\ngit -C ~/src/other branch -D x",
      "echo done; # it's landed\ngit -C ~/src/other branch -D x",
      "cat <<EOF >/dev/null\nthe unit's work landed\nEOF\ngit -C ~/src/other branch -D x",
      "cat <<'EOF' >/dev/null\nit's \"open\n~\nEOF\ngit -C ~/src/other branch -D x",
      'cat <<"EOF" >/dev/null\nit\'s\nEOF\ngit -C ~/src/other branch -D x',
      "cat <<-EOF >/dev/null\n\tit's\n\tEOF\ngit -C ~/src/other branch -D x",
      "cat <<A <<B >/dev/null\nit's\nA\nit's\nB\ngit -C ~/src/other branch -D x",
      "cat <<<\"it's\" && git -C ~/src/other branch -D x",
    ])
      expect([line, dirsOf(line)]).toEqual([line, [`${HOME}/src/other`]])
  })
})

describe('a worktree line takes no -c, core.hooksPath=/dev/null included', () => {
  for (const options of [`-c ${QUIET}`, `-c user.name=x`, `-C /repo -C /repo`, `--git-dir=/repo/.git`]) {
    test(`a worktree add and remove with ${JSON.stringify(options)} are refused by the provisioning guard, which names the accepted lines`, async ($, on) => {
      const b = await outside($, on)
      seed(b, [entry({ session: SID }), review()])
      for (const line of [
        `git ${options} worktree add -b unit/b ${ROOT}/unit-b`,
        `git -C ${CLONE} ${options} worktree add -b review/2 ${OUT_ROOT}/pr-2 abc123`,
        `git ${options} worktree remove ${TREE}`,
        `git -C ${CLONE} ${options} worktree remove ${OUT_TREE}`,
      ]) {
        const answer = await bash($, b, line)
        expect([line, answer.reached]).toEqual([line, false])
        expect(answer.deny).toContain('Provisioning guard (workbench-core)')
        expect(answer.deny).toContain('Only the accepted lines below provision, each alone on its line, with no wrapper.')
        expect(answer.deny).toContain('The main session may also add and remove a unit of another local clone, with git -C <absolute clone path> on both lines.')
      }
      expect(entries(b)).toEqual([entry({ session: SID }), review()])
    })
  }

  test('the rules name no hooks option, and name the other clone and the review branch delete', () => {
    expect(LEDGER_RULES).not.toContain('hooksPath')
    expect(LEDGER_RULES).toContain('The main session may also add and remove a unit of another local clone, with git -C <absolute clone path> on both lines.')
    expect(LEDGER_RULES).toContain('The guard reserves no test database for a unit of another clone.')
    expect(LEDGER_RULES).toContain('A review branch never lands. Delete one with git branch -D only when its tree is gone or clean and the branch still points at the commit its add started from, so it holds no commit of its own.')
  })
})

describe('the reports leave the units of another clone to their own rules', () => {
  test('the leftover report reads an outside unit with hooks off, and gives -D for an unmoved branch and -d for a moved one', async ($, on) => {
    const quiet: string[][] = []
    const clones: Record<string, Clone> = { [CLONE]: { tip: 'c9' }, '/src/moved': { tip: 'c10' } }
    const b = world(on, argv => outsideGit(clones, quiet)(argv) ?? (argv[3] === 'rev-parse' && argv[4] === '--verify' ? { exitCode: 0, stdout: 'c0\n' } : undefined))
    seed(b, [
      review({ session: 'old-session', worktree: null }),
      review({ session: 'old-session', project: '/src/moved', worktree: null, branch: 'review/2', createdAt: 2 }),
      entry({ worktree: null, start: 'c0', createdAt: 3 }),
    ])
    await $.session.start(start())
    const result = await $.classic.SessionStart({ source: 'startup', session_id: SID, transcript_path: '/t.jsonl', cwd: '/repo' } as never)
    const context = (result.additionalContext ?? []).join('\n')
    expect(context).toContain(`  - \`! ${OUT_GIT} branch -D review/1\``)
    expect(context).toContain('  - `! git -C /src/moved branch -d review/2`')
    expect(context).not.toContain('hooksPath')
    expect(context).toContain('  - `! git -C /repo branch -D unit/a`')
    expect(quiet.map(argv => argv[2])).toEqual([CLONE, '/src/moved'])
  })

  for (const [name, unit, isBlocked] of [
    ['a unit of this project', entry({ session: SID, unit: 'pr-1', worktree: `${ROOT}/pr-1`, database: 'wt_repo_pr_1_testing', start: 'c0' }), true],
    ['the same unit of another clone', review({ start: 'c0' }), false],
  ] as const) {
    test(`${name} with a merged-looking branch and a clean tree ${isBlocked ? 'blocks' : 'never blocks'} the stop`, async ($, on) => {
      const b = world(on, argv => (argv[0] !== 'git' ? undefined : argv.includes('status') ? { exitCode: 0, stdout: '' } : { exitCode: 0, stdout: 'c2\n' }))
      on('classic.Stop', () => ({}))
      seed(b, [unit])
      b.files.set(unit.worktree as string, '')
      await $.session.start(start())
      await $.prompt.submit({ text: 'review the pull requests', wait: false, origin: PERSON })
      const block = (await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Reviewed.' } as never)).block
      expect(block === undefined ? undefined : block.includes(`branch ${unit.branch}`)).toBe(isBlocked ? true : undefined)
    })
  }
})
