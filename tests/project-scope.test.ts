import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { LedgerEntry } from '../hooks/mods/ledger'
import { HOOKS_OFF, LEDGER_FILE } from '../hooks/mods/ledger'
import { isInScope, isWorkType, workdirPathsOf } from '../hooks/mods/project-scope'
import type { Bench, BenchOptions } from './bench'
import { HOME, SID, bench, run, start } from './bench'

const brief = (workdir: string) =>
  [
    `Workdir: ${workdir}`,
    'Goal: the parser accepts empty input.',
    'Context: a user hit a crash on an empty file.',
    'Constraints: none',
    'Acceptance:',
    '- an empty file parses to an empty list',
    'Done when: the suite passes.',
  ].join('\n')

const DIRS = new Set(['/', '/repo', '/repo/src', '/repo/.git', '/wt', '/wt/src', '/other', '/other/.git', '/scratch', '/scratch/run.1', HOME, `${HOME}/.git`, `${HOME}/proj`, `${HOME}/proj/.git`])

type Repo = { top: string; common: string; gitDir?: string }

const REPOS: Record<string, Repo> = {
  '/repo': { top: '/repo', common: '/repo/.git' },
  '/repo/src': { top: '/repo', common: '/repo/.git' },
  '/wt': { top: '/wt', common: '/repo/.git' },
  '/wt/src': { top: '/wt', common: '/repo/.git' },
  '/other': { top: '/other', common: '/other/.git' },
  [`${HOME}/proj`]: { top: `${HOME}/proj`, common: `${HOME}/proj/.git` },
}

type World = { repos?: Record<string, Repo | undefined>; gitFails?: boolean; dirs?: Record<string, string | null>; gits?: string[][] }

function model(b: Bench, world: World = {}) {
  const repos = world.repos ?? REPOS
  b.run = argv => {
    const [program = '', a = '', c = '', d = ''] = argv
    if (program === 'bash' && a.endsWith('/scope-facts.sh')) {
      if (c === 'roots') return { exitCode: 0, stdout: 'root\t/scratch\ntmp\t/private/tmp\n' }
      if (c === 'dir') {
        const real = world.dirs !== undefined && d in world.dirs ? world.dirs[d] : DIRS.has(d) ? d : null
        return { exitCode: 0, stdout: real === null || real === undefined ? '' : `${real}\n` }
      }
      return { exitCode: 0, stdout: '' }
    }
    if (program === 'git' && a === '-C' && argv.includes('--git-common-dir')) {
      world.gits?.push([...argv])
      if (world.gitFails) throw new Error('git unavailable')
      const repo = repos[c]
      if (repo === undefined) return { exitCode: 128, stdout: '' }
      const lines = argv.includes('--absolute-git-dir') ? [repo.top, repo.gitDir ?? repo.common, repo.common] : [repo.top, repo.common]
      return { exitCode: 0, stdout: `${lines.join('\n')}\n` }
    }
    return undefined
  }
}

async function session($: Engine, on: On, options: BenchOptions & { isInteractive?: boolean; root?: string; world?: World } = {}): Promise<Bench> {
  const b = bench(on, { ...options, env: { HOME, ...options.env } })
  if (options.root !== undefined) b.root = options.root
  model(b, options.world)
  await $.session.start(start(options.isInteractive ?? true))
  return b
}

const agent = (prompt: unknown, type?: string, agentId?: string) => ({
  tool: 'Agent',
  description: 'd',
  prompt,
  ...(type === undefined ? {} : { subagent_type: type }),
  ...(agentId === undefined ? {} : { agentId }),
})

async function dispatch($: Engine, b: Bench, call: Record<string, unknown>) {
  const before = b.inputs.length
  const result = await $.tool.call(call as never)
  return { deny: result.deny, isReached: b.inputs.length === before + 1 }
}

const WORK_TYPES = [undefined, 'general-purpose', 'workbench-dev-team:watson', 'workbench-dev-team:holmes', 'workbench-dev-team:lestrade', 'fork']

describe('AC1: a work dispatch outside the project is refused', () => {
  for (const type of WORK_TYPES) {
    test(`${type ?? 'no type'}: a Workdir in another repository is refused, naming it and the hand-off`, async ($, on) => {
      const b = await session($, on)
      const { deny, isReached } = await dispatch($, b, agent(brief('/other (branch: main)'), type))
      expect(isReached).toBe(false)
      expect(deny).toContain('Project scope guard (workbench-core)')
      expect(deny).toContain('This session works only for its own project, /repo, and dispatches into another clone only inside a live worktree of it')
      expect(deny).toContain("The brief's Workdir, /other, is outside the project")
      expect(deny).toContain('No worktree that this session recorded in the provisioning ledger holds it.')
      expect(deny).toContain('It belongs to /other.')
      expect(deny).toContain('SendMessage')
      expect(deny).toContain('/workbench-core:cross-session-messaging')
      expect(deny).toContain('If no session for that project is live, stop and ask Mike.')
    })
  }

  test('a Workdir outside every repository is refused, naming the folder', async ($, on) => {
    const b = await session($, on)
    const { deny } = await dispatch($, b, agent(brief('/elsewhere/new')))
    expect(deny).toContain('It belongs to /elsewhere/new.')
  })

  test('a ~ Workdir is read from HOME', async ($, on) => {
    const b = await session($, on)
    const { deny } = await dispatch($, b, agent(brief('`~/proj`')))
    expect(deny).toContain(`It belongs to ${HOME}/proj.`)
  })

  test('every path on the Workdir line is judged', async ($, on) => {
    const b = await session($, on)
    expect((await dispatch($, b, agent(brief('/repo, and /other for the fixture')))).deny).toContain("Workdir, /other,")
  })

  test('a Workdir with no absolute path is refused as unreadable', async ($, on) => {
    const b = await session($, on)
    for (const workdir of ['', 'the current repo', './src', '/repo/missing/../../other']) {
      const { deny, isReached } = await dispatch($, b, agent(brief(workdir)))
      expect(isReached).toBe(false)
      expect(deny).toContain('names no absolute path this guard can resolve')
    }
  })

  test('/orchestrator off does not stand the guard down', async ($, on) => {
    const b = await session($, on)
    await $.command.run(run('orchestrator', 'off'))
    expect((await dispatch($, b, agent(brief('/other')))).isReached).toBe(false)
  })

  test('a guard that cannot ask git refuses', async ($, on) => {
    const b = await session($, on, { world: { gitFails: true } })
    const { deny, isReached } = await dispatch($, b, agent(brief('/repo')))
    expect(isReached).toBe(false)
    expect(deny).toContain('could not finish')
  })
})

describe('AC2: a work dispatch inside the project, its worktrees or a scratch root goes through', () => {
  const INSIDE: [string, string][] = [
    ['the project itself', '/repo'],
    ['a project folder', '/repo/src'],
    ['a project folder that does not exist yet', '/repo/src/new/deep'],
    ['a worktree of the same repository outside the project folder', '/wt/src (worktree)'],
    ['a scratch root', '/scratch/run.1'],
    ['a new folder in a scratch root', '/scratch/run.2'],
  ]
  for (const [name, workdir] of INSIDE) {
    test(`${name}: ${workdir}`, async ($, on) => {
      const b = await session($, on)
      expect(await dispatch($, b, agent(brief(workdir), 'workbench-dev-team:watson'))).toEqual({ deny: undefined, isReached: true })
    })
  }

  test('a session started in a worktree owns the main checkout too', async ($, on) => {
    const b = await session($, on, { root: '/wt' })
    expect((await dispatch($, b, agent(brief('/repo')))).isReached).toBe(true)
    expect((await dispatch($, b, agent(brief('/other')))).isReached).toBe(false)
  })
})

describe('AC3: Explore and Plan are never judged', () => {
  for (const type of ['Explore', 'Plan']) {
    test(`${type} reads another project, or names no path at all`, async ($, on) => {
      const b = await session($, on)
      for (const workdir of ['/other', '~/proj', 'none']) {
        expect(await dispatch($, b, agent(brief(workdir), type))).toEqual({ deny: undefined, isReached: true })
      }
    })
  }
})

describe('what the guard leaves alone', () => {
  test('a session outside any repository is not a project, and dispatches anywhere', async ($, on) => {
    const b = await session($, on, { root: HOME })
    expect((await dispatch($, b, agent(brief('/other')))).isReached).toBe(true)
  })

  test('a home folder that is a repository is still no project', async ($, on) => {
    const b = await session($, on, { root: HOME, world: { repos: { ...REPOS, [HOME]: { top: HOME, common: `${HOME}/.git` } } } })
    expect((await dispatch($, b, agent(brief('/other')))).isReached).toBe(true)
  })

  test('the machine-built shapes carry no Workdir and pass', async ($, on) => {
    const b = await session($, on)
    for (const prompt of ['Item ID: 12', 'Item ID: acme/api#42', 'Repo sweep: owner/repo']) {
      expect((await dispatch($, b, agent(prompt, 'workbench-dev-team:watson'))).isReached).toBe(true)
    }
  })

  test("a sub-agent's own fan-out is not judged", async ($, on) => {
    const b = await session($, on)
    expect((await dispatch($, b, agent(brief('/other'), 'general-purpose', 'a5a2f4470341f9233'))).isReached).toBe(true)
  })

  test('a top-level --agent run is not judged', async ($, on) => {
    const b = await session($, on, { env: { CLAUDE_CODE_AGENT: 'workbench-dev-team:holmes' }, isInteractive: false })
    expect((await dispatch($, b, agent(brief('/other')))).isReached).toBe(true)
  })

  test('a prompt with no Workdir line, with the brief gate off, is not judged', async ($, on) => {
    const b = await session($, on)
    await $.command.run(run('orchestrator', 'off'))
    expect((await dispatch($, b, agent('Fix the parser in /other.'))).isReached).toBe(true)
  })
})

describe('the pure parts', () => {
  test('workdirPathsOf reads every absolute path on each Workdir line, and only there', () => {
    expect(workdirPathsOf('Goal: /x\nWorkdir: `/a/b` (branch: feat/y, worktree)\nworkdir: ~/c.', '/h')).toEqual(['/a/b', '/h/c'])
    expect(workdirPathsOf('Goal: /x', '/h')).toBeUndefined()
    expect(workdirPathsOf(42, '/h')).toBeUndefined()
    expect(workdirPathsOf('Workdir: and/or relative', '/h')).toEqual([])
    expect(workdirPathsOf('Workdir: ~/c', undefined)).toEqual([])
    expect(workdirPathsOf('Workdir: ~', '/h/')).toEqual(['/h'])
  })

  test('isInScope takes a root and what is under it, and nothing beside it', () => {
    expect(isInScope('/repo', ['/repo'])).toBe(true)
    expect(isInScope('/repo/x', ['/repo/'])).toBe(true)
    expect(isInScope('/Repo/x', ['/repo'])).toBe(true)
    expect(isInScope('/repo2', ['/repo'])).toBe(false)
    expect(isInScope('/x', [''])).toBe(false)
  })

  test('only Explore and Plan are read-only', () => {
    expect(isWorkType('Explore')).toBe(false)
    expect(isWorkType('Plan')).toBe(false)
    expect(isWorkType('explore')).toBe(true)
    expect(isWorkType(undefined)).toBe(true)
    expect(isWorkType('general-purpose')).toBe(true)
  })
})

const LEDGER = `${HOME}/${LEDGER_FILE}`
const CLONE = '/src/other'
const OUT_ROOT = `${HOME}/Developer/worktrees/other`
const TREE = `${OUT_ROOT}/pr-1`
const THIRD = `${HOME}/Developer/worktrees/third/pr-1`
const ADD_FORM = `git -C <absolute clone path> worktree add -b <branch> ~/Developer/worktrees/<clone folder name>/<unit> [<base>]`
const NONE = 'No worktree that this session recorded in the provisioning ledger holds it.'

const OUT_REPOS: Record<string, Repo | undefined> = {
  ...REPOS,
  [CLONE]: { top: CLONE, common: `${CLONE}/.git` },
  [TREE]: { top: TREE, common: `${CLONE}/.git`, gitDir: `${CLONE}/.git/worktrees/pr-1` },
  [`${TREE}/src`]: { top: TREE, common: `${CLONE}/.git`, gitDir: `${CLONE}/.git/worktrees/pr-1` },
}

const OUT_DIRS: Record<string, string | null> = { [CLONE]: CLONE, [`${CLONE}/.git`]: `${CLONE}/.git`, [OUT_ROOT]: OUT_ROOT, [TREE]: TREE, [`${TREE}/src`]: `${TREE}/src`, [THIRD]: THIRD }

const review = (overrides: Partial<LedgerEntry> = {}): LedgerEntry => ({
  project: CLONE,
  session: SID,
  createdAt: 1,
  unit: 'pr-1',
  worktree: TREE,
  branch: 'review/1',
  database: '',
  connection: '',
  isDatabaseCreated: false,
  start: 'c9',
  ...overrides,
})

async function reviewer($: Engine, on: On, list: readonly LedgerEntry[] | string, world: World = {}) {
  const gits: string[][] = []
  const b = await session($, on, { world: { repos: OUT_REPOS, ...world, dirs: { ...OUT_DIRS, ...world.dirs }, gits } })
  b.files.set(LEDGER, typeof list === 'string' ? list : JSON.stringify({ version: 1, entries: list }))
  return Object.assign(b, { gits })
}

function expectOutside(deny: string | undefined, workdir: string): void {
  expect(deny).toContain('Project scope guard (workbench-core)')
  expect(deny).toContain('dispatches into another clone only inside a live worktree of it that this session recorded in the provisioning ledger')
  expect(deny).toContain(`The brief's Workdir, ${workdir}, is outside the project`)
  expect(deny).toContain('SendMessage')
}

describe("a worktree of another clone that this session's ledger entry records", () => {
  for (const type of WORK_TYPES) {
    test(`${type ?? 'no type'}: a dispatch into the live tree, a folder in it and a new folder in it goes through`, async ($, on) => {
      const b = await reviewer($, on, [review()])
      for (const workdir of [TREE, `${TREE}/src`, `${TREE}/src/new/deep`]) {
        expect(await dispatch($, b, agent(brief(workdir), type))).toEqual({ deny: undefined, isReached: true })
      }
    })
  }

  test('every git read the guard makes in the clone or its tree runs with hooks off', async ($, on) => {
    const b = await reviewer($, on, [review()])
    expect((await dispatch($, b, agent(brief(TREE)))).isReached).toBe(true)
    const outside = b.gits.filter(argv => argv[2] === CLONE || (argv[2] ?? '').startsWith(OUT_ROOT))
    expect(new Set(outside.map(argv => argv[2]))).toEqual(new Set([CLONE, TREE]))
    for (const argv of outside) expect(argv.slice(3, 5)).toEqual(['-c', HOOKS_OFF])
  })

  test('a refused dispatch into another repository reads it with hooks off too', async ($, on) => {
    const b = await reviewer($, on, [])
    expect((await dispatch($, b, agent(brief('/other')))).isReached).toBe(false)
    const other = b.gits.filter(argv => argv[2] === '/other')
    expect(other.length).toBeGreaterThan(0)
    for (const argv of other) expect(argv.slice(3, 5)).toEqual(['-c', HOOKS_OFF])
  })

  test('every path on the Workdir line is judged, the tree beside the project and beside another repository', async ($, on) => {
    const b = await reviewer($, on, [review()])
    expect((await dispatch($, b, agent(brief(`/repo, and ${TREE}`)))).isReached).toBe(true)
    const { deny, isReached } = await dispatch($, b, agent(brief(`${TREE}, and /other`)))
    expect(isReached).toBe(false)
    expect(deny).toContain("The brief's Workdir, /other,")
  })

  test('the clone itself and its worktree root stay refused, with the way to add a worktree', async ($, on) => {
    const b = await reviewer($, on, [review()])
    for (const workdir of [CLONE, OUT_ROOT, `${OUT_ROOT}/pr-2`]) {
      const { deny, isReached } = await dispatch($, b, agent(brief(workdir)))
      expect(isReached).toBe(false)
      expectOutside(deny, workdir)
      expect(deny).toContain(NONE)
      expect(deny).toContain(ADD_FORM)
      expect(deny).not.toContain('hooksPath')
    }
  })

  test('a tree the ledger does not record, or a ledger that does not exist, is refused', async ($, on) => {
    const b = await reviewer($, on, [])
    const { deny, isReached } = await dispatch($, b, agent(brief(TREE)))
    expect(isReached).toBe(false)
    expect(deny).toContain(NONE)
    b.files.delete(LEDGER)
    expect((await dispatch($, b, agent(brief(TREE)))).deny).toContain(NONE)
  })

  test("another session's entry is refused, names that session, and leaves its tree alone", async ($, on) => {
    const b = await reviewer($, on, [review({ session: 'old-session' })])
    const { deny, isReached } = await dispatch($, b, agent(brief(TREE), 'workbench-dev-team:holmes'))
    expect(isReached).toBe(false)
    expectOutside(deny, TREE)
    expect(deny).toContain(`It lies in the worktree ${TREE}, which session old-session recorded in the provisioning ledger, not this session.`)
    expect(deny).toContain('Dispatch nothing there, and leave that worktree to its session.')
    expect(deny).toContain(ADD_FORM)
  })

  for (const [name, text] of [
    ['not JSON', 'not json'],
    ['of another version', JSON.stringify({ version: 2, entries: [review()] })],
  ]) {
    test(`a ledger ${name} grants nothing and says to report it`, async ($, on) => {
      const b = await reviewer($, on, text as string)
      const { deny, isReached } = await dispatch($, b, agent(brief(TREE)))
      expect(isReached).toBe(false)
      expect(deny).toContain('The provisioning ledger cannot be read, so it grants no worktree of another clone. Report the ledger to Mike')
    })
  }

  const FORGED: [string, LedgerEntry, string][] = [
    ['the clone as its tree', review({ worktree: CLONE, unit: 'other' }), CLONE],
    ['a tree under the root of another folder name', review({ worktree: THIRD }), THIRD],
    ['a unit name that is not the folder', review({ unit: 'pr-2' }), TREE],
    ['an entry of the project form, with a database', review({ database: 'wt_other_pr_1_testing' }), TREE],
  ]
  for (const [name, forged, workdir] of FORGED) {
    test(`a forged entry, ${name}, grants nothing`, async ($, on) => {
      const b = await reviewer($, on, [forged])
      const { deny, isReached } = await dispatch($, b, agent(brief(workdir)))
      expect(isReached).toBe(false)
      expect(deny).toContain(NONE)
    })
  }

  const STALE: [string, World][] = [
    ['a removed tree', { dirs: { [TREE]: null } }],
    ['a tree swapped for a link', { dirs: { [TREE]: '/elsewhere/pr-1' } }],
    ['a tree swapped for a link to the clone itself', { dirs: { [TREE]: CLONE } }],
    [
      'a tree swapped for a link to another worktree of the clone',
      {
        repos: { ...OUT_REPOS, '/src/review-2': { top: '/src/review-2', common: `${CLONE}/.git`, gitDir: `${CLONE}/.git/worktrees/review-2` } },
        dirs: { [TREE]: '/src/review-2', '/src/review-2': '/src/review-2' },
      },
    ],
    ['a folder git reads as no tree', { repos: { ...OUT_REPOS, [TREE]: undefined } }],
    ['a tree of another repository', { repos: { ...OUT_REPOS, [TREE]: { top: TREE, common: '/other/.git' } } }],
    ['a folder inside another checkout', { repos: { ...OUT_REPOS, [TREE]: { top: OUT_ROOT, common: `${CLONE}/.git` } } }],
    [
      'a clone that is a linked worktree',
      {
        repos: { ...OUT_REPOS, [CLONE]: { top: CLONE, common: '/src/main/.git', gitDir: '/src/main/.git/worktrees/other' }, [TREE]: { top: TREE, common: '/src/main/.git' } },
        dirs: { '/src/main/.git': '/src/main/.git' },
      },
    ],
    [
      'a clone root linked outside the allowed roots',
      {
        repos: { ...OUT_REPOS, [`${HOME}/Developer/pr-1`]: { top: `${HOME}/Developer/pr-1`, common: `${CLONE}/.git` } },
        dirs: { [OUT_ROOT]: `${HOME}/Developer`, [TREE]: `${HOME}/Developer/pr-1` },
      },
    ],
  ]
  for (const [name, world] of STALE) {
    test(`${name} under this session's own entry grants nothing, and says to report it`, async ($, on) => {
      const b = await reviewer($, on, [review()], world)
      const linked = world.dirs?.[OUT_ROOT]
      if (linked) b.stat = path => (path === OUT_ROOT ? { kind: 'dir', isLink: true, realPath: linked } : undefined)
      const { deny, isReached } = await dispatch($, b, agent(brief(TREE)))
      expect(isReached).toBe(false)
      expectOutside(deny, TREE)
      expect(deny).toContain(`This session recorded the worktree ${TREE} of ${CLONE} in the provisioning ledger, but it is no longer a live worktree of that clone in its unit folder`)
      expect(deny).toContain('Dispatch nothing there, and report it to Mike.')
    })
  }

  for (const [name, git] of [
    ['a submodule', '/src/super/.git/modules/other'],
    ['a clone with a separate git folder', '/store/other.git'],
  ] as const) {
    test(`${name} is a clone from its main checkout, so a dispatch into its recorded tree goes through`, async ($, on) => {
      const repos = { ...OUT_REPOS, [CLONE]: { top: CLONE, common: git }, [TREE]: { top: TREE, common: git, gitDir: `${git}/worktrees/pr-1` } }
      const b = await reviewer($, on, [review()], { repos, dirs: { [git]: git } })
      expect(await dispatch($, b, agent(brief(TREE)))).toEqual({ deny: undefined, isReached: true })
    })
  }

  test('a tree whose entry this session marked removed grants nothing', async ($, on) => {
    const b = await reviewer($, on, [review({ worktree: null })])
    expect((await dispatch($, b, agent(brief(TREE)))).deny).toContain(NONE)
  })

  test('the project, its worktrees and scratch roots pass with an unreadable ledger, so they never depend on it', async ($, on) => {
    const b = await reviewer($, on, 'not json')
    for (const workdir of ['/repo', '/wt/src', '/scratch/run.1']) {
      expect(await dispatch($, b, agent(brief(workdir), 'workbench-dev-team:watson'))).toEqual({ deny: undefined, isReached: true })
    }
  })

  test("Explore, Plan and a sub-agent's fan-out are left alone as before", async ($, on) => {
    const b = await reviewer($, on, [review({ session: 'old-session' })])
    for (const type of ['Explore', 'Plan']) expect((await dispatch($, b, agent(brief(TREE), type))).isReached).toBe(true)
    expect((await dispatch($, b, agent(brief(TREE), 'general-purpose', 'a5a2f4470341f9233'))).isReached).toBe(true)
  })
})
