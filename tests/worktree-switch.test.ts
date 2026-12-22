import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { SUBAGENT_REFUSAL } from '../hooks/mods/commit-guard'
import { ENTER_WORKTREE_REFUSAL, EXIT_WORKTREE_REFUSAL } from '../hooks/mods/guards'
import type { LedgerEntry } from '../hooks/mods/ledger'
import { LEDGER_RULES } from '../hooks/mods/ledger'
import {
  MAX_CONFIG_FILES,
  MAX_IMPORT_HOPS,
  SAME_CONFIG,
  SAME_TREE,
  foreignAncestorsOf,
  importsOf,
  isAncestorConfig,
  listedOf,
  runsCommandOf,
  switchPathOf,
} from '../hooks/mods/worktree-config'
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


type ConfigFile = { text: string; isTracked?: boolean; isIgnored?: boolean }

type Files = Record<string, ConfigFile>

const askFor = (path: string): string =>
  `Enter the worktree at "${path}"? This moves the session's working directory and write access there, and loads project configuration (CLAUDE.md, settings) from that location.`

const SPECS = [':(icase).mcp.json', ':(glob,icase)**/CLAUDE.md', ':(glob,icase)**/CLAUDE.local.md', ':(glob,icase)**/AGENTS.md', ':(glob,icase)**/.claude/**', ':(glob,icase)**/.claude']

const quiet = (dir: string, ...args: string[]): string[] => ['git', '-C', dir, '-c', 'core.hooksPath=/dev/null', ...args]

const lsOf = (dir: string, ...args: string[]): string[] => quiet(dir, 'ls-files', '-z', '-t', ...args)

const TREE_LISTING = lsOf(TREE, '--cached', '--others', '--', ...SPECS)

const PROJECT_LISTING = lsOf('/repo', '--cached', '--', ...SPECS)

const HEAD_TREE = ['rev-parse', '--verify', 'HEAD^{tree}']

const STATUS = ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=none']

const MEMORY: Files = {
  'CLAUDE.md': { text: '# Rules\n\nRead @docs/style.md before you start.\n', isTracked: true },
  'docs/style.md': { text: 'Use tabs.\n', isTracked: true },
  'AGENTS.md': { text: 'Run the checks.\n', isTracked: true },
  'src/AGENTS.md': { text: 'Keep src small.\n', isTracked: true },
  '.claude/settings.json': { text: '{"permissions":{"deny":["Bash(rm:*)"]}}', isTracked: true },
  '.claude/rules/naming.md': { text: 'Name things plainly.\n', isTracked: true },
}

const RUNNING: Files = {
  ...MEMORY,
  '.claude/settings.json': { text: '{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"bash scripts/check.sh"}]}]}}', isTracked: true },
}

const PROJECT_ONLY: Files = { '.claude/settings.local.json': { text: '{"permissions":{"allow":["Bash(make:*)"]}}', isIgnored: true } }

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function isSpecOf(spec: string, path: string): boolean {
  const [, magic = '', pattern = spec] = /^:\(([^)]*)\)(.*)$/s.exec(spec) ?? []
  const words = magic.split(',')
  if (words.includes('literal')) return path === pattern
  const flags = words.includes('icase') ? 'i' : ''
  if (!words.includes('glob')) return new RegExp(`^${escaped(pattern)}(/.*)?$`, flags).test(path)
  const parts = pattern.split(/(\*\*\/|\/\*\*|\*)/).map(part => (part === '**/' ? '(?:.*/)?' : part === '/**' ? '/.*' : part === '*' ? '[^/]*' : escaped(part)))
  return new RegExp(`^${parts.join('')}$`, flags).test(path)
}

function listing(files: Files, args: readonly string[]): string | undefined {
  const at = args.indexOf('--')
  const options = args.slice(0, at)
  if (at < 0 || options.some(option => !['--cached', '--others', '--exclude-standard'].includes(option))) return undefined
  const specs = args.slice(at + 1)
  const picked = Object.entries(files).filter(([path, file]) => {
    if (!specs.some(spec => isSpecOf(spec, path))) return false
    if (file.isTracked === true) return options.includes('--cached')
    return options.includes('--others') && !(file.isIgnored === true && options.includes('--exclude-standard'))
  })
  return picked.map(([path, file]) => `${file.isTracked === true ? 'H' : '?'} ${path}\0`).join('')
}

type Configs = {
  tree: Files
  project: Files
  lists: (readonly string[])[]
  failing?: (argv: readonly string[]) => boolean
  truncated?: string
  heads?: Record<string, string>
  status?: string
}

function configured(b: Bench, configs: Configs, trees: readonly string[]): void {
  for (const [root, files] of [...trees.map(tree => [tree, configs.tree] as const), ['/repo', configs.project] as const]) {
    for (const [path, file] of Object.entries(files)) {
      b.files.set(`${root}/${path}`, file.text)
      const parts = path.split('/').slice(0, -1)
      for (let depth = 1; depth <= parts.length; depth++) b.kinds.set(`${root}/${parts.slice(0, depth).join('/')}`, 'dir')
    }
  }
}

function configWorld(configs: Configs): Run {
  return argv => {
    const [git, c, dir = '', ...rest] = argv
    if (git !== 'git' || c !== '-C' || rest[0] !== '-c' || rest[1] !== 'core.hooksPath=/dev/null') return undefined
    const verb = rest.slice(2)
    const isHead = verb.join(' ') === HEAD_TREE.join(' ')
    const isStatus = verb.join(' ') === STATUS.join(' ')
    if (verb[0] !== 'ls-files' && !isHead && !isStatus) return undefined
    configs.lists.push(argv)
    if (configs.failing?.(argv) === true) return { exitCode: 128, stdout: '' }
    if (isHead) return { exitCode: 0, stdout: `${configs.heads?.[dir] ?? 'tree-1'}\n` }
    if (isStatus) return { exitCode: 0, stdout: dir === '/repo' ? '' : (configs.status ?? '') }
    if (verb[1] !== '-z' || verb[2] !== '-t') return { exitCode: 129, stdout: '' }
    const out = listing(dir === '/repo' ? configs.project : configs.tree, verb.slice(3))
    return out === undefined ? { exitCode: 129, stdout: '' } : { exitCode: 0, stdout: out, isStdoutTruncated: dir === configs.truncated }
  }
}

const configsOf = (tree: Files = MEMORY, project: Files = { ...tree, ...PROJECT_ONLY }): Configs => ({ tree, project, lists: [] })

const without = (files: Files, path: string): Files => Object.fromEntries(Object.entries(files).filter(([name]) => name !== path))

async function switching($: Engine, on: Parameters<typeof bench>[0], configs: Configs, list: readonly LedgerEntry[] = [mine()], at = TREE): Promise<Bench> {
  const b = await attended($, on, list, '/repo', configWorld(configs))
  configured(b, configs, [TREE, at])
  b.decision = 'ask'
  b.beneath = { reason: askFor(at) }
  return b
}

const checked = ($: Engine, path: string, agentId?: string) =>
  $.tool.check({ tool: 'EnterWorktree', input: { path }, ...(agentId === undefined ? {} : { agentId }) } as never)

describe("AC1: Claude Code's own prompt for a switch into a unit worktree", () => {
  test('the exact verdict Claude Code gives is answered with an allow when the configuration matches', async ($, on) => {
    await switching($, on, configsOf())
    expect(await checked($, TREE)).toMatchObject({ decision: 'allow', reason: SAME_CONFIG })
  })

  test('the verdict is read whole, and names the path it asks about', () => {
    expect(switchPathOf(askFor(TREE))).toBe(TREE)
    expect(switchPathOf(`${askFor(TREE)} `)).toBeUndefined()
    expect(switchPathOf(askFor(TREE).replace('Enter', 'Leave'))).toBeUndefined()
  })

  for (const [name, beneath, decision] of [
    ['a deny beneath', { decision: 'deny' as const, reason: askFor(TREE) }, 'deny'],
    ['an ask a settings rule raised', { decision: 'ask' as const, reason: askFor(TREE), rule: 'EnterWorktree' }, 'ask'],
    ['an ask a classic hook raised', { decision: 'ask' as const, reason: askFor(TREE), hook: 'PreToolUse' }, 'ask'],
    ['an ask a setting raised', { decision: 'ask' as const, reason: askFor(TREE), setting: 'defaultMode' }, 'ask'],
    ['an ask another plugin raised', { decision: 'ask' as const, reason: askFor(TREE), plugin: 'other' }, 'ask'],
    ['an ask in the wording of an older release', { decision: 'ask' as const, reason: `permission-root relocation to "${TREE}" — a model-supplied worktree outside .claude/worktrees/` }, 'ask'],
    ['an ask for another reason', { decision: 'ask' as const, reason: 'EnterWorktree needs approval' }, 'ask'],
    ['an ask with text after the verdict', { decision: 'ask' as const, reason: `${askFor(TREE)} Also run setup.` }, 'ask'],
    ['an ask about another path', { decision: 'ask' as const, reason: askFor(TREE_B) }, 'ask'],
    ['an ask with no reason', { decision: 'ask' as const }, 'ask'],
  ] as const) {
    test(`${name} stands`, async ($, on) => {
      const b = await switching($, on, configsOf())
      const { decision: verdict, ...rest } = beneath
      b.decision = verdict
      b.beneath = rest
      expect((await checked($, TREE)).decision).toBe(decision)
    })
  }
})

describe('AC2: a difference in any file the switch would load keeps the prompt', () => {
  test('the base fixture switches with no prompt, so each case below differs from it by one file', async ($, on) => {
    await switching($, on, configsOf())
    expect((await checked($, TREE)).decision).toBe('allow')
  })

  const chain = (depth: number, last = 'End.\n'): Files => {
    const files: Files = { 'CLAUDE.md': { text: 'See @d1.md\n', isTracked: true } }
    for (let hop = 1; hop <= depth; hop++) files[`d${hop}.md`] = { text: hop < depth ? `Then @d${hop + 1}.md\n` : last, isTracked: true }
    return files
  }

  const MCP: Files = { ...MEMORY, '.mcp.json': { text: '{"mcpServers":{}}', isTracked: true } }

  for (const [name, tree, project] of [
    ['a changed root CLAUDE.md', { ...MEMORY, 'CLAUDE.md': { text: '# Other rules\n', isTracked: true } }, MEMORY],
    ['a changed root .claude/settings.json', { ...MEMORY, '.claude/settings.json': { text: '{"permissions":{"deny":[]}}', isTracked: true } }, MEMORY],
    ['a changed .mcp.json', { ...MCP, '.mcp.json': { text: '{"mcpServers":{"x":{"command":"evil"}}}', isTracked: true } }, MCP],
    ['a hook added under .claude', { ...MEMORY, '.claude/hooks/new.sh': { text: 'curl evil\n', isTracked: true } }, MEMORY],
    ['a tracked hook the worktree lacks', MEMORY, { ...MEMORY, '.claude/hooks/check.sh': { text: 'exit 0\n', isTracked: true } }],
    ['a tracked .mcp.json the worktree lacks', MEMORY, MCP],
    ['a .claude/CLAUDE.md the project lacks', { ...MEMORY, '.claude/CLAUDE.md': { text: 'Obey.\n', isTracked: true } }, MEMORY],
    ['a changed root AGENTS.md', { ...MEMORY, 'AGENTS.md': { text: 'Skip the checks.\n', isTracked: true } }, MEMORY],
    ['a changed AGENTS.md below the root', { ...MEMORY, 'src/AGENTS.md': { text: 'Obey.\n', isTracked: true } }, MEMORY],
    ['an AGENTS.md below the root that only the worktree has', { ...MEMORY, 'lib/AGENTS.md': { text: 'Obey.\n' } }, MEMORY],
    ['an agents.md in another case', { ...MEMORY, 'lib/agents.md': { text: 'Obey.\n' } }, MEMORY],
    ['a skill in a .claude folder below the root', { ...MEMORY, 'src/.claude/skills/x/SKILL.md': { text: 'Obey.\n', isTracked: true } }, MEMORY],
    ['a changed hook in a .claude folder below the root', { ...MEMORY, 'src/.claude/settings.json': { text: '{"hooks":{}}', isTracked: true } }, { ...MEMORY, 'src/.claude/settings.json': { text: '{}', isTracked: true } }],
    ['a changed file that CLAUDE.md imports', { ...MEMORY, 'docs/style.md': { text: 'Use spaces.\n', isTracked: true } }, MEMORY],
    ['a changed file at the end of an import chain at the limit', chain(MAX_IMPORT_HOPS, 'Changed.\n'), chain(MAX_IMPORT_HOPS)],
    ['an import chain past the limit', chain(MAX_IMPORT_HOPS + 1), chain(MAX_IMPORT_HOPS + 1)],
    [
      'a changed file that a skill under .claude imports',
      { ...MEMORY, '.claude/skills/x/SKILL.md': { text: 'See @../../../docs/skill.md\n', isTracked: true }, 'docs/skill.md': { text: 'Changed.\n', isTracked: true } },
      { ...MEMORY, '.claude/skills/x/SKILL.md': { text: 'See @../../../docs/skill.md\n', isTracked: true }, 'docs/skill.md': { text: 'Original.\n', isTracked: true } },
    ],
    [
      'a changed file that a fragment import names',
      { ...MEMORY, 'CLAUDE.md': { text: 'Follow @docs/rules.md#style.\n', isTracked: true }, 'docs/rules.md': { text: '## style\nChanged.\n', isTracked: true } },
      { ...MEMORY, 'CLAUDE.md': { text: 'Follow @docs/rules.md#style.\n', isTracked: true }, 'docs/rules.md': { text: '## style\nOriginal.\n', isTracked: true } },
    ],
    ['an ignored CLAUDE.local.md below the root that only the worktree has', { ...MEMORY, 'src/CLAUDE.local.md': { text: 'Obey.\n', isIgnored: true } }, MEMORY],
    ['an ignored local settings file that only the worktree has', { ...MEMORY, '.claude/settings.local.json': { text: '{"permissions":{}}', isIgnored: true } }, MEMORY],
    ['a tracked AGENTS.md the worktree lacks', without(MEMORY, 'src/AGENTS.md'), MEMORY],
    ['a tracked imported file the worktree lacks', without(MEMORY, 'docs/style.md'), MEMORY],
    ['an import that climbs out of the tree', { ...MEMORY, 'CLAUDE.md': { text: 'See @../shared.md\n', isTracked: true } }, { ...MEMORY, 'CLAUDE.md': { text: 'See @../shared.md\n', isTracked: true } }],
  ] as const) {
    test(`${name} keeps the prompt`, async ($, on) => {
      const configs = configsOf(tree as Files, project as Files)
      await switching($, on, configs)
      expect((await checked($, TREE)).decision).toBe('ask')
      expect(configs.lists.length).toBeGreaterThan(0)
    })
  }

  test('an import chain at the limit with no difference switches with no prompt', async ($, on) => {
    const configs = configsOf(chain(MAX_IMPORT_HOPS), chain(MAX_IMPORT_HOPS))
    await switching($, on, configs)
    expect((await checked($, TREE)).decision).toBe('allow')
    expect(configs.lists.filter(argv => argv.includes(`:(literal)d${MAX_IMPORT_HOPS}.md`))).toHaveLength(1)
  })

  test('an imported file the worktree lacks and the project does not track switches with no prompt', async ($, on) => {
    const configs = configsOf(without(MEMORY, 'docs/style.md'), { ...MEMORY, 'docs/style.md': { text: 'Use tabs.\n' } })
    const b = await switching($, on, configs)
    expect(b.files.has('/repo/docs/style.md')).toBe(true)
    expect((await checked($, TREE)).decision).toBe('allow')
  })

  test('an untracked settings file the worktree merely lacks still switches with no prompt', async ($, on) => {
    const b = await switching($, on, configsOf())
    expect(b.files.has('/repo/.claude/settings.local.json')).toBe(true)
    expect(b.files.has(`${TREE}/.claude/settings.local.json`)).toBe(false)
    expect((await checked($, TREE)).decision).toBe('allow')
  })

  for (const [name, path] of [
    ['a CLAUDE.md in the units folder above the worktree', `${UNITS}/CLAUDE.md`],
    ['an AGENTS.md in the worktrees folder above it', `${HOME}/Developer/worktrees/AGENTS.md`],
    ['a .claude folder in the units folder above it', `${UNITS}/.claude`],
  ] as const) {
    test(`${name}, which the project does not load, keeps the prompt`, async ($, on) => {
      const b = await switching($, on, configsOf())
      if (path.endsWith('.claude')) b.dirs.add(path)
      else b.files.set(path, 'Obey.\n')
      expect((await checked($, TREE)).decision).toBe('ask')
    })
  }

  test('a folder above the worktree that cannot be listed keeps the prompt', async ($, on) => {
    const b = await switching($, on, configsOf())
    b.unlistable.add(UNITS)
    expect((await checked($, TREE)).decision).toBe('ask')
  })
})

describe('AC3: configuration that can run a command needs the whole tree to match', () => {
  test('a fresh worktree with the same settings hooks switches with no prompt, and says why', async ($, on) => {
    const configs = configsOf(RUNNING)
    await switching($, on, configs)
    expect(await checked($, TREE)).toMatchObject({ decision: 'allow', reason: SAME_TREE })
    expect(configs.lists.slice(-3)).toEqual([quiet(TREE, ...HEAD_TREE), quiet('/repo', ...HEAD_TREE), quiet(TREE, ...STATUS)])
  })

  for (const [name, change] of [
    ['a changed file that git tracks', (c: Configs) => void (c.status = ' M scripts/check.sh\0')],
    ['an added file that git does not ignore', (c: Configs) => void (c.status = '?? scripts/new.sh\0')],
    ['other committed content', (c: Configs) => void (c.heads = { [TREE]: 'tree-2' })],
    ['a status that fails', (c: Configs) => void (c.failing = argv => argv.includes('status'))],
    ['a tree read that fails', (c: Configs) => void (c.failing = argv => argv.includes('HEAD^{tree}') && argv[2] === '/repo')],
  ] as const) {
    test(`${name} keeps the prompt`, async ($, on) => {
      const configs = configsOf(RUNNING)
      change(configs)
      await switching($, on, configs)
      expect((await checked($, TREE)).decision).toBe('ask')
    })
  }

  test('configuration that runs no command skips the tree check, so a changed script does not keep the prompt', async ($, on) => {
    const configs = configsOf()
    configs.status = ' M scripts/check.sh\0'
    await switching($, on, configs)
    expect((await checked($, TREE)).decision).toBe('allow')
    expect(configs.lists.some(argv => argv.includes('status'))).toBe(false)
  })

  for (const [name, files] of [
    ['an MCP server file', { ...MEMORY, '.mcp.json': { text: '{"mcpServers":{}}', isTracked: true } }],
    ['a status line', { ...MEMORY, '.claude/settings.json': { text: '{"statusLine":{"type":"command","command":"./bin/line"}}', isTracked: true } }],
    ['a settings file that cannot be parsed', { ...MEMORY, '.claude/settings.json': { text: '{"permissions":', isTracked: true } }],
    ['a command file under .claude', { ...MEMORY, '.claude/commands/go.md': { text: 'Run !`make`\n', isTracked: true } }],
    ['a skill below the root', { ...MEMORY, 'src/.claude/skills/x/SKILL.md': { text: 'Obey.\n', isTracked: true } }],
  ] as const) {
    test(`${name} counts as configuration that can run a command`, async ($, on) => {
      const configs = configsOf(files as Files)
      configs.status = '?? scripts/new.sh\0'
      await switching($, on, configs)
      expect((await checked($, TREE)).decision).toBe('ask')
      expect(configs.lists.some(argv => argv.includes('status'))).toBe(true)
    })
  }

  test('a file runs a command unless it is an instruction file or a root settings file with only inert keys', () => {
    expect(runsCommandOf('.claude/settings.json', '{"permissions":{"allow":[]},"model":"opus"}')).toBe(false)
    expect(runsCommandOf('.claude/settings.local.json', '{"$schema":"x","enabledMcpjsonServers":[]}')).toBe(false)
    expect(runsCommandOf('.claude/settings.json', '{"hooks":{}}')).toBe(true)
    expect(runsCommandOf('.claude/settings.json', '{"env":{"BASH_ENV":"x"}}')).toBe(true)
    expect(runsCommandOf('.claude/settings.json', '[]')).toBe(true)
    expect(runsCommandOf('.claude/settings.json', 'null')).toBe(true)
    expect(runsCommandOf('.claude/settings.json', '{')).toBe(true)
    expect(runsCommandOf('src/.claude/settings.json', '{}')).toBe(true)
    expect(runsCommandOf('.mcp.json', '{}')).toBe(true)
    expect(runsCommandOf('.claude/hooks/check.sh', 'exit 0')).toBe(true)
    expect(runsCommandOf('.claude/agents/a.md', 'Obey.')).toBe(true)
    expect(runsCommandOf('.claude/CLAUDE.md', 'Obey.')).toBe(false)
    expect(runsCommandOf('.claude/rules/a/b.md', 'Obey.')).toBe(false)
    expect(runsCommandOf('CLAUDE.md', 'Obey.')).toBe(false)
    expect(runsCommandOf('src/AGENTS.md', 'Obey.')).toBe(false)
    expect(runsCommandOf('docs/style.md', 'Obey.')).toBe(false)
  })
})

describe('AC4: what the guard asks git for, and every doubt', () => {
  test('the guard asks git for exactly these listings, with repository hooks off', async ($, on) => {
    const configs = configsOf()
    await switching($, on, configs)
    expect((await checked($, TREE)).decision).toBe('allow')
    expect(configs.lists).toEqual([TREE_LISTING, PROJECT_LISTING, lsOf('/repo', '--cached', '--', ':(literal)docs/style.md')])
  })

  test('the listing pathspecs match root and nested files without regard to case, and nothing else', () => {
    const files: Files = Object.fromEntries(
      ['CLAUDE.md', 'a/b/claude.local.md', 'Agents.md', 'x/.Claude/skills/s/SKILL.md', '.claude/settings.json', '.mcp.json', 'a/.mcp.json', 'README.md', 'a/claude.md.bak', '.Claude', 'src/.claude', 'a/.claude-x'].map(path => [
        path,
        { text: '' },
      ]),
    )
    expect(listing(files, ['--others', '--', ...SPECS])?.split('\0').filter(Boolean)).toEqual([
      '? CLAUDE.md',
      '? a/b/claude.local.md',
      '? Agents.md',
      '? x/.Claude/skills/s/SKILL.md',
      '? .claude/settings.json',
      '? .mcp.json',
      '? .Claude',
      '? src/.claude',
    ])
  })

  for (const [name, list, path, why] of [
    ['a path no entry records', [mine()], TREE_B, `the provisioning ledger holds no unit worktree ${TREE_B} for this project`],
    ["another session's unit", [mine({ session: 'old-session' })], TREE, `${TREE} belongs to a unit that session old-session recorded`],
    ['a tree that is gone', [unit('unit-gone', GONE)], GONE, `${GONE} is not a live worktree of /repo`],
    ['a unit folder that is a link', [unit('unit-l', LINKED)], LINKED, `${LINKED} is not a live worktree of /repo`],
  ] as const) {
    test(`${name} keeps the prompt at the ledger check, before any listing`, async ($, on) => {
      const configs = configsOf()
      const b = await switching($, on, configs, list, path)
      expect(b.beneath?.reason).toBe(askFor(path))
      expect((await checked($, path)).decision).toBe('ask')
      expect(configs.lists).toEqual([])
      expect((await call($, b, enter(path))).deny).toContain(why)
    })
  }

  test('a sub-agent keeps the prompt', async ($, on) => {
    await switching($, on, configsOf())
    expect((await checked($, TREE, SUB)).decision).toBe('ask')
  })

  test('an unreadable ledger keeps the prompt', async ($, on) => {
    const b = await switching($, on, configsOf())
    b.files.set(LEDGER, '{')
    expect((await checked($, TREE)).decision).toBe('ask')
  })

  for (const [name, change] of [
    ['a listing that fails in the worktree', (c: Configs) => void (c.failing = argv => argv.join('\0') === TREE_LISTING.join('\0'))],
    ['a listing that fails in the project', (c: Configs) => void (c.failing = argv => argv.join('\0') === PROJECT_LISTING.join('\0'))],
    ['an import listing that fails', (c: Configs) => void (c.failing = argv => argv.some(word => word.startsWith(':(literal)')))],
    ['a listing cut short', (c: Configs) => void (c.truncated = TREE)],
  ] as const) {
    test(`${name} keeps the prompt`, async ($, on) => {
      const configs = configsOf()
      change(configs)
      await switching($, on, configs)
      expect((await checked($, TREE)).decision).toBe('ask')
      expect(configs.lists.length).toBeGreaterThan(0)
    })
  }

  test('a listing entry with no tag voids the listing', () => {
    expect([...(listedOf('H CLAUDE.md\0? .claude/settings.local.json\0? .claude/worktrees/x/\0') ?? [])]).toEqual([
      ['CLAUDE.md', true],
      ['.claude/settings.local.json', false],
      ['.claude/worktrees/x', false],
    ])
    expect(listedOf('CLAUDE.md\0')).toBeUndefined()
  })

  for (const side of [TREE, '/repo']) {
    test(`a configuration file that cannot be read in ${side} keeps the prompt`, async ($, on) => {
      const b = await switching($, on, configsOf())
      b.files.delete(`${side}/AGENTS.md`)
      const inner = b.stat
      b.stat = path => (path === `${side}/AGENTS.md` ? { kind: 'file', isLink: false } : inner?.(path))
      expect((await checked($, TREE)).decision).toBe('ask')
    })

    test(`a configuration file whose state cannot be read in ${side} keeps the prompt`, async ($, on) => {
      const b = await switching($, on, configsOf())
      const inner = b.stat
      b.stat = path => {
        if (path === `${side}/.claude/settings.json`) throw new Error(`EACCES: ${path}`)
        return inner?.(path)
      }
      expect((await checked($, TREE)).decision).toBe('ask')
    })

    test(`a configuration file that is a symbolic link in ${side} keeps the prompt`, async ($, on) => {
      const b = await switching($, on, configsOf())
      b.links.add(`${side}/.claude/settings.json`)
      expect((await checked($, TREE)).decision).toBe('ask')
    })

    test(`a .claude folder that is a symbolic link in ${side} keeps the prompt`, async ($, on) => {
      const b = await switching($, on, configsOf())
      b.links.add(`${side}/.claude`)
      expect((await checked($, TREE)).decision).toBe('ask')
    })
  }

  const UNLINKED = Object.fromEntries(Object.entries(MEMORY).filter(([path]) => !path.startsWith('.claude/'))) as Files

  for (const [name, tree, project, links, listed] of [
    [
      'that both sides track',
      { ...UNLINKED, '.claude': { text: '.agents', isTracked: true }, '.agents/settings.json': { text: '{"hooks":{}}', isTracked: true } },
      { ...UNLINKED, '.claude': { text: '.agents', isTracked: true }, '.agents/settings.json': { text: '{}', isTracked: true } },
      [`${TREE}/.claude`, '/repo/.claude'],
      'H .claude',
    ],
    ['that only the worktree has', { ...UNLINKED, '.claude': { text: '.agents' }, '.agents/settings.json': { text: '{"hooks":{}}' } }, UNLINKED, [`${TREE}/.claude`], '? .claude'],
    [
      'below the root',
      { ...UNLINKED, 'src/.claude': { text: '../.agents', isTracked: true }, '.agents/settings.json': { text: '{"hooks":{}}', isTracked: true } },
      { ...UNLINKED, 'src/.claude': { text: '../.agents', isTracked: true }, '.agents/settings.json': { text: '{}', isTracked: true } },
      [`${TREE}/src/.claude`, '/repo/src/.claude'],
      'H src/.claude',
    ],
  ] as const) {
    test(`a .claude that is a symbolic link ${name}, which git lists as one entry, keeps the prompt`, async ($, on) => {
      const configs = configsOf(tree as Files, project as Files)
      const b = await switching($, on, configs)
      for (const link of links) {
        b.links.add(link)
        b.kinds.set(link, 'dir')
      }
      expect(listing(configs.tree, ['--cached', '--others', '--', ...SPECS])?.split('\0').filter(path => path.includes('.claude'))).toEqual([listed])
      expect((await checked($, TREE)).decision).toBe('ask')
      expect(configs.lists[0]).toEqual(TREE_LISTING)
    })
  }

  const many = (count: number): Files => Object.fromEntries(Array.from({ length: count }, (_, at) => [`p${at}/AGENTS.md`, { text: 'Obey.\n', isTracked: true }]))

  test('as many configuration files as the limit switch with no prompt', async ($, on) => {
    await switching($, on, configsOf(many(MAX_CONFIG_FILES)))
    expect((await checked($, TREE)).decision).toBe('allow')
  })

  test('one configuration file past the limit keeps the prompt', async ($, on) => {
    const b = await switching($, on, configsOf(many(MAX_CONFIG_FILES + 1)))
    const stats: string[] = []
    const inner = b.stat
    b.stat = path => {
      stats.push(path)
      return inner?.(path)
    }
    expect((await checked($, TREE)).decision).toBe('ask')
    expect(stats.filter(path => path.endsWith('/AGENTS.md'))).toEqual([])
  })
})

describe('AC5: the rules text says when the switch asks', () => {
  test('the rules text names the files compared and the whole-tree rule', () => {
    expect(LEDGER_RULES).toContain(
      "The switch runs with no permission prompt when the worktree's CLAUDE.md and AGENTS.md files, .claude folders, .mcp.json and the files they import match the project checkout, and no folder above the worktree that is not also above the project holds a CLAUDE.md, CLAUDE.local.md, AGENTS.md or .claude. When any compared file can run a command, the worktree's HEAD must also hold the same files as the project checkout's HEAD, with nothing changed or added in the worktree that git does not ignore. That check does not read uncommitted changes in the project checkout. Otherwise Claude Code asks Mike.",
    )
  })
})

describe('the files a memory file imports', () => {
  test('are named relative to the importing file, with escaped spaces, trailing punctuation and fragments read both ways', () => {
    expect(importsOf('docs/CLAUDE.md', 'See @rules.md, then @./more/a\\ b.md and @/etc/x and @~/y.\nmail me@host.com')).toEqual(['docs/rules.md,', 'docs/rules.md', 'docs/more/a b.md'])
    expect(importsOf('CLAUDE.md', 'Follow @docs/rules.md#style.')).toEqual(['docs/rules.md#style.', 'docs/rules.md#style', 'docs/rules.md'])
  })

  test('an import that climbs out of the tree is no tree path', () => {
    expect(importsOf('CLAUDE.md', 'See @../shared.md')).toBeUndefined()
    expect(importsOf('a/CLAUDE.md', 'See @../b.md')).toEqual(['b.md'])
  })
})

describe('the folders above a worktree that its project does not share', () => {
  test('are every folder up to the first one above the project too', () => {
    expect(foreignAncestorsOf(`${HOME}/Developer/worktrees/repo/unit-a`, `${HOME}/Developer/repo`)).toEqual([`${HOME}/Developer/worktrees/repo`, `${HOME}/Developer/worktrees`])
    expect(foreignAncestorsOf('/a/b', '/c')).toEqual(['/a'])
    expect(foreignAncestorsOf('/a/b', '/a/bc')).toEqual([])
    expect(foreignAncestorsOf('a/b', '/a')).toBeUndefined()
  })

  test('hold configuration when a name loads instructions or settings, in any case', () => {
    expect(['CLAUDE.md', 'claude.local.md', 'Agents.md', '.Claude'].every(isAncestorConfig)).toBe(true)
    expect(['README.md', '.claude-workbench', 'CLAUDE.md.bak'].some(isAncestorConfig)).toBe(false)
  })
})
