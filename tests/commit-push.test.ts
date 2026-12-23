import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, PromptOrigin } from 'claude-code'

import { BRANCH_RESET_REFUSAL, CONFIG_LINE_REFUSAL, CONFIGURED_PUSH_REFUSAL, MERGE_TARGET_REFUSAL, ONE_REFUSAL, UNATTENDED_LANDING_REFUSAL, UNATTENDED_PUSH_REFUSAL, UNPINNED_REMOTE_REFUSAL, SUBMODULE_TAGS_REFUSAL, TAG_PUSH_REFUSAL, UNPLACED_TAG_REFUSAL, followTagsRefusalOf, isGitLocalPath, plainCallsOf, pushStatementsOf } from '../hooks/mods/commit-approval'
import { PULL_REQUEST_ROUTE_REFUSAL } from '../hooks/mods/branch-rules'
import { FORCE_REFUSAL, SUBAGENT_REFUSAL } from '../hooks/mods/commit-guard'
import { subjectVerdict } from '../hooks/mods/commit-subject'
import { parseShell } from '../hooks/mods/shell'
import type { Bench } from './bench'
import { ASKS, HOME, PERSON, bench, start } from './bench'

const URL = 'git@github.com:o/r.git'
const COMMIT = 'git commit -m "fix: 🐛 X."'
const ALLOW = { behavior: 'allow' }
const WIDENING = 'config --get-regexp ^remote\\..*\\.(mirror|push)$'
const TAG_OBJECT = 'c0ffee0123456789c0ffee0123456789c0ffee01'
const DRY_RUN = ['push', '--dry-run', '--porcelain', '--no-verify', '--follow-tags', '--recurse-submodules=no', '--']

type World = {
  branch: string
  branches: Set<string>
  tags: Set<string>
  remotes: Map<string, string>
  widening: string[]
  isWideningUnread: boolean
  config: Record<string, string | null | undefined>
  sends: string[]
  isDryRunFailing: boolean
  dryRuns: { argv: readonly string[]; env: Readonly<Record<string, string>> | undefined }[]
  tagObjects: Set<string>
  pushRemote: string
}

const ok = (stdout: string) => ({ exitCode: 0, stdout })

const world = (): World => ({
  branch: 'feat',
  branches: new Set(['feat', 'main']),
  tags: new Set(['v1.0.0']),
  remotes: new Map([['origin', URL]]),
  widening: [],
  isWideningUnread: false,
  config: { 'push.followTags': null, 'push.default': null },
  sends: [],
  isDryRunFailing: false,
  dryRuns: [],
  tagObjects: new Set([TAG_OBJECT]),
  pushRemote: 'origin',
})

function modelGit(b: Bench, worlds: Record<string, World>): void {
  b.run = (argv, init) => {
    if (argv[0] !== 'git' || argv[1] !== '-C') return undefined
    const top = argv[2] ?? ''
    const w = worlds[top]
    if (w === undefined) return undefined
    const verb = argv.slice(3).join(' ')
    if (verb === WIDENING) {
      if (w.isWideningUnread) return { exitCode: 128, stdout: '' }
      return w.widening.length === 0 ? { exitCode: 1, stdout: '' } : ok(w.widening.map(entry => `${entry}\n`).join(''))
    }
    if (verb.startsWith('remote get-url --push --all ') && argv.length === 8) {
      const url = w.remotes.get(argv[7] ?? '')
      return url === undefined ? { exitCode: 2, stdout: '' } : ok(`${url}\n`)
    }
    if (argv[3] === 'remote' && argv[4] === 'get-url' && argv[5] === '--push' && argv.length === 7) {
      const url = w.remotes.get(argv[6] ?? '')
      return url === undefined ? { exitCode: 2, stdout: '' } : ok(`${url}\n`)
    }
    if (argv[3] === 'show-ref' && argv[4] === '--verify' && argv[5] === '--quiet' && argv.length === 7) {
      const ref = argv[6] ?? ''
      const isThere = ref.startsWith('refs/heads/') ? w.branches.has(ref.slice('refs/heads/'.length)) : ref.startsWith('refs/tags/') && w.tags.has(ref.slice('refs/tags/'.length))
      return { exitCode: isThere ? 0 : 1, stdout: '' }
    }
    if (argv[3] === 'config' && argv[4] === '--get' && argv.length === 6 && (argv[5] ?? '') in w.config) {
      const value = w.config[argv[5] ?? '']
      return value === null ? { exitCode: 1, stdout: '' } : value === undefined ? { exitCode: 128, stdout: '' } : ok(`${value}\n`)
    }
    if (verb === 'symbolic-ref --short -q HEAD') return ok(`${w.branch}\n`)
    if (verb.startsWith('rev-parse --verify --quiet --symbolic-full-name ') && argv.length === 8) {
      const name = argv[7] ?? ''
      const short = name.replace(/^(tags|heads)\//, '')
      if (name.startsWith('tags/') ? w.tags.has(short) : !name.startsWith('heads/') && w.tags.has(name) && !w.branches.has(name)) return ok(`refs/tags/${short}\n`)
      return w.branches.has(short) ? ok(`refs/heads/${short}\n`) : { exitCode: 1, stdout: '' }
    }
    if (argv[3] === 'cat-file' && argv[4] === '-t' && argv.length === 6) {
      const name = argv[5] ?? ''
      return w.tagObjects.has(name) ? ok('tag\n') : w.branches.has(name) ? ok('commit\n') : { exitCode: 128, stdout: '' }
    }
    if (verb === `for-each-ref --format=%(push:remotename) %(push:remoteref) refs/heads/${w.branch}`) return ok(w.pushRemote === '' ? ' \n' : `${w.pushRemote} refs/heads/${w.branch}\n`)
    if (DRY_RUN.every((word, at) => argv[3 + at] === word)) {
      w.dryRuns.push({ argv, env: init?.env })
      if (w.isDryRunFailing) return { exitCode: 128, stdout: '' }
      const specs = argv.slice(3 + DRY_RUN.length + 1)
      return ok([`To ${URL}`, ...specs.map(spec => `*\t${spec}\t[new branch]`), ...w.sends.map(tag => `*\trefs/tags/${tag}:refs/tags/${tag}\t[new tag]`), 'Done', ''].join('\n'))
    }
    return undefined
  }
}

const brief = (goal: string): string =>
  `Workdir: /repo\nGoal: ${goal}\nContext: The tree holds the change.\nConstraints:\n- Run no mutation testing of any kind.\nAcceptance:\n- AC1: it holds.\nDone when: it holds.`

type Options = { isInteractive?: boolean; env?: Record<string, string>; origin?: PromptOrigin; intent?: string; remoteUrls?: string }

async function session($: Engine, on: On, options: Options = {}): Promise<{ b: Bench; w: World; o: World }> {
  const b = bench(on, { env: { HOME, ...options.env } })
  b.scripts['scratch-roots.sh'] = () => '/scratch\n'
  for (const top of ['/repo', '/other']) {
    b.repos[top] = { head: 'c1', pushed: 'c1', branch: 'feat', originHead: 'main', originUrl: URL }
    b.trees[top] = 'M  README.md\0'
  }
  if (options.remoteUrls !== undefined) b.repos['/repo'] = { ...b.repos['/repo'], remoteUrls: options.remoteUrls }
  const w = world()
  const o = world()
  modelGit(b, { '/repo': w, '/other': o })
  on('agent.spawn', async (_$, e) => ({ model: 'opus', agentId: (e as { description: string }).description }))
  on('classic.SubagentStop', () => ({}))
  if (options.intent !== undefined) on('model.classify', () => ({ value: options.intent }))
  await $.session.start(start(options.isInteractive ?? true))
  await $.prompt.submit({ text: 'look this over', wait: false, origin: options.origin ?? PERSON })
  return { b, w, o }
}

async function bash($: Engine, b: Bench, command: string, agentId?: string): Promise<string | undefined> {
  const before = b.calls.filter(call => call.tool === 'Bash').length
  const result = await $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) } as never)
  expect([command, b.calls.filter(call => call.tool === 'Bash').length > before]).toEqual([command, result.deny === undefined])
  return result.deny
}

async function asked($: Engine, command: string, agentId?: string): Promise<unknown> {
  const result = await $.classic.PermissionRequest({
    ...(agentId === undefined ? {} : { agent_id: agentId }),
    hook_event_name: 'PermissionRequest',
    session_id: 's',
    transcript_path: '/t.jsonl',
    cwd: '/repo',
    tool_name: 'Bash',
    tool_input: { command },
  } as never)
  return (result as { decision?: unknown }).decision
}

async function spawnWatson($: Engine): Promise<void> {
  expect((await $.agent.spawn({ prompt: brief('Fix the bug.'), subagentType: 'workbench-dev-team:watson', description: 'watson' } as never)).agentId).toBe('watson')
}

function upstreamOnto(w: World, branch: string, pushRemote = 'origin'): void {
  w.config['push.default'] = 'upstream'
  w.config[`branch.${w.branch}.remote`] = 'origin'
  w.config[`branch.${w.branch}.merge`] = `refs/heads/${branch}`
  w.pushRemote = pushRemote
}

function onMain(b: Bench, w: World): void {
  w.branch = 'main'
  b.repos['/repo'] = { ...b.repos['/repo'], branch: 'main' }
}

const ELSEWHERE = 'git@github.com:someone/else.git'

function placeOther(b: Bench, path: '../other' | '~/other'): void {
  b.tops[path === '../other' ? '/repo/../other' : `${HOME}/other`] = '/other'
}

function movedOtherRemote(b: Bench, o: World, name: 'origin' | 'fork'): void {
  b.repos['/other'] = { ...b.repos['/other'], remoteUrls: name === 'origin' ? `remote.origin.url ${ELSEWHERE}` : `remote.origin.url ${URL}\nremote.fork.url ${ELSEWHERE}` }
  o.remotes.set(name, ELSEWHERE)
}

const PLAIN_COMMITS = [COMMIT, 'git commit -am "fix: 🐛 X."', 'git commit -F /repo/message.txt', 'git -C /repo commit -m "fix: 🐛 X."', 'git commit']
const ORDINARY_PUSHES = ['git push', 'git push origin', 'git push origin feat', 'git push -u origin feat', 'git push --set-upstream origin HEAD', 'git -C /repo push origin feat', 'git push origin feat main', 'git push origin refs/heads/feat', 'git push --no-follow-tags origin feat']

describe('AC1: a plain commit and an ordinary push run with no question, with no final suite run, in every lane', () => {
  test('in the main session, each plain commit and each ordinary push of a feature branch runs, and its dialog is answered', async ($, on) => {
    const { b } = await session($, on)
    for (const line of [...PLAIN_COMMITS, ...ORDINARY_PUSHES, `${COMMIT} && git push`]) {
      expect([line, await asked($, line)]).toEqual([line, ALLOW])
      expect(await bash($, b, line)).toBeUndefined()
    }
  })

  test('in the main session, a plain push of the default branch runs with no question', async ($, on) => {
    const { b, w } = await session($, on)
    onMain(b, w)
    for (const line of ['git push', 'git push origin main', `${COMMIT} && git push origin main`]) {
      expect([line, await asked($, line)]).toEqual([line, ALLOW])
      expect(await bash($, b, line)).toBeUndefined()
    }
  })

  test('a push setting that sends no forced or deleted ref keeps the push free, and git -C into another repository stays free', async ($, on) => {
    const { b, w } = await session($, on)
    w.widening.push('remote.origin.mirror false')
    expect(await asked($, 'git push')).toEqual(ALLOW)
    expect(await bash($, b, 'git push')).toBeUndefined()
    expect(b.runs.some(argv => argv.includes('--dry-run'))).toBe(false)
    expect(await asked($, 'git -C /other push origin feat')).toEqual(ALLOW)
    expect(await bash($, b, 'git -C /other push origin feat')).toBeUndefined()
  })

  test('in the main session, a push to a remote whose push URL changed, or that was added after the session started, asks', async ($, on) => {
    const { b, w } = await session($, on)
    expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    w.remotes.set('origin', 'git@github.com:someone/else.git')
    for (const line of ['git push', 'git push origin feat']) {
      expect(await asked($, line)).toBeUndefined()
      expect(await bash($, b, line)).toMatch(ASKS.push)
    }
    w.remotes.set('origin', URL)
    expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    w.remotes.set('fork', URL)
    expect(await asked($, 'git push fork feat')).toBeUndefined()
    expect(await bash($, b, 'git push fork feat')).toMatch(ASKS.push)
  })

  test('a sub-agent is refused a push to a remote whose push URL changed or that was added after the session started', async ($, on) => {
    const { b, w } = await session($, on)
    await spawnWatson($)
    expect(await bash($, b, 'git push origin feat', 'watson')).toBeUndefined()
    w.remotes.set('origin', 'git@github.com:someone/else.git')
    expect(await bash($, b, 'git push origin feat', 'watson')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await asked($, 'git push origin feat', 'watson')).toBeUndefined()
    w.remotes.set('origin', URL)
    w.remotes.set('fork', URL)
    expect(await bash($, b, 'git push fork feat', 'watson')).toBe(SUBAGENT_REFUSAL.deny)
  })

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
    ['a scheduled tick', { origin: { kind: 'scheduled-trigger' } }],
  ] as const) {
    test(`${lane}: a push to a remote whose push URL changed, or that was added after the session started, is refused and gets no dialog answer`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      expect(await asked($, 'git push origin feat')).toEqual(ALLOW)
      expect(await bash($, b, 'git push origin feat')).toBeUndefined()
      w.remotes.set('origin', 'git@github.com:someone/else.git')
      for (const line of ['git push origin feat', 'git push', 'git push -u origin feat']) {
        expect([line, await asked($, line)]).toEqual([line, undefined])
        expect([line, await bash($, b, line)]).toEqual([line, UNPINNED_REMOTE_REFUSAL])
      }
      w.remotes.set('origin', URL)
      w.remotes.set('fork', URL)
      expect(await asked($, 'git push fork feat')).toBeUndefined()
      expect(await bash($, b, 'git push fork feat')).toBe(UNPINNED_REMOTE_REFUSAL)
      expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    })

    test(`${lane}: a remote re-pointed before its first push is refused, because the session pinned it when it started`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      w.remotes.set('origin', 'git@github.com:someone/else.git')
      expect(await bash($, b, 'git push origin feat')).toBe(UNPINNED_REMOTE_REFUSAL)
    })

    test(`${lane}: a push onto the default branch through a refspec, or to a destination the gate cannot read, is refused, and feat:feat2 runs`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      for (const line of ['git push origin HEAD:main', 'git push origin feat:main', 'git push origin feat:refs/heads/main', 'git push origin main:main', 'git push origin feat:refs/remotes/origin/feat', 'git push origin feat:HEAD']) {
        expect([line, await bash($, b, line)]).toEqual([line, UNATTENDED_LANDING_REFUSAL])
      }
      for (const line of ['git push origin feat:feat2', 'git push -u origin HEAD:feat', 'git push origin feat:refs/heads/feat2']) {
        expect([line, await bash($, b, line)]).toEqual([line, undefined])
      }
    })

    test(`${lane}: a bare push whose upstream is the default branch is refused, and one whose upstream is its own name runs`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      upstreamOnto(w, 'main')
      expect(await bash($, b, 'git push')).toBe(UNATTENDED_LANDING_REFUSAL)
      upstreamOnto(w, 'feat')
      expect(await bash($, b, 'git push')).toBeUndefined()
    })

    test(`${lane}: under push.default=upstream with no remote-tracking ref to read, git push and git push origin that land on main are refused`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      upstreamOnto(w, 'main')
      for (const line of ['git push', 'git push origin']) {
        expect([line, await bash($, b, line)]).toEqual([line, UNATTENDED_LANDING_REFUSAL])
      }
    })

    test(`${lane}: under push.default=upstream with another push remote, git push origin that lands on main is refused`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      upstreamOnto(w, 'main', 'fork')
      expect(await bash($, b, 'git push origin')).toBe(UNATTENDED_LANDING_REFUSAL)
    })

    test(`${lane}: a bare push whose destination the gate cannot map is refused, never read as the branch's own name`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      upstreamOnto(w, 'feat')
      w.config['branch.feat.remote'] = 'other'
      expect(await bash($, b, 'git push')).toBe(UNATTENDED_LANDING_REFUSAL)
      for (const mode of ['nothing', undefined]) {
        w.config['push.default'] = mode
        expect([mode, await bash($, b, 'git push')]).toEqual([mode, UNATTENDED_LANDING_REFUSAL])
      }
      w.config['push.default'] = 'current'
      expect(await bash($, b, 'git push')).toBeUndefined()
    })

    test(`${lane}: on the default branch, git push and git push origin main run free`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      onMain(b, w)
      for (const line of ['git push', 'git push origin main']) {
        expect([line, await asked($, line)]).toEqual([line, ALLOW])
        expect([line, await bash($, b, line)]).toEqual([line, undefined])
      }
    })

    test(`${lane}: a bare push whose push remote git cannot name is refused as unpinned`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      w.pushRemote = ''
      expect(await bash($, b, 'git push')).toBe(UNPINNED_REMOTE_REFUSAL)
      expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    })

    test(`${lane}: a remote of another repository, re-pointed or added by a line of its own before the first push there, is refused`, async ($, on) => {
      const { b, o } = await session($, on, options as Options)
      expect(await bash($, b, 'git -C /other remote set-url origin git@github.com:someone/else.git')).toBeUndefined()
      o.remotes.set('origin', 'git@github.com:someone/else.git')
      expect(await bash($, b, 'git -C /other push origin feat')).toBe(UNPINNED_REMOTE_REFUSAL)
      expect(await bash($, b, 'git -C /other remote add fork git@github.com:o/fork.git')).toBeUndefined()
      o.remotes.set('fork', 'git@github.com:o/fork.git')
      expect(await bash($, b, 'git -C /other push fork feat')).toBe(UNPINNED_REMOTE_REFUSAL)
      o.remotes.set('origin', URL)
      expect(await bash($, b, 'git -C /other push origin feat')).toBeUndefined()
    })

    test(`${lane}: a push into a repository no earlier git line named is refused, and the refusal pins nothing`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      expect(await bash($, b, 'git -C /other push origin feat')).toBe(UNPINNED_REMOTE_REFUSAL)
      expect(await bash($, b, 'git -C /other push origin feat')).toBe(UNPINNED_REMOTE_REFUSAL)
      expect(await bash($, b, 'git -C /other status')).toBeUndefined()
      expect(await bash($, b, 'git -C /other push origin feat')).toBeUndefined()
    })

    for (const [path, name] of [
      ['../other', 'origin'],
      ['~/other', 'fork'],
    ] as const) {
      test(`${lane}: a remote changed through git -C ${path} is pinned before it runs, so a push after an absolute line there is refused`, async ($, on) => {
        const { b, o } = await session($, on, options as Options)
        placeOther(b, path)
        expect(await bash($, b, `git -C ${path} remote ${name === 'origin' ? 'set-url' : 'add'} ${name} ${ELSEWHERE}`)).toBeUndefined()
        movedOtherRemote(b, o, name)
        expect(await bash($, b, 'git -C /other status')).toBeUndefined()
        expect(await bash($, b, `git -C /other push ${name} feat`)).toBe(UNPINNED_REMOTE_REFUSAL)
      })
    }

    test(`${lane}: a remote changed after a cd on its line is pinned where the cd leads, so a commit there and then a push are refused`, async ($, on) => {
      const { b, o } = await session($, on, options as Options)
      expect(await bash($, b, `cd /other && git remote set-url origin ${ELSEWHERE}`)).toBeUndefined()
      movedOtherRemote(b, o, 'origin')
      expect(await bash($, b, `cd /other && ${COMMIT}`)).toBeUndefined()
      expect(await bash($, b, 'git -C /other push origin feat')).toBe(UNPINNED_REMOTE_REFUSAL)
    })

    for (const line of [`git fetch && cd /other && git remote set-url origin ${ELSEWHERE}`, `(cd /other && git remote set-url origin ${ELSEWHERE})`]) {
      test(`${lane}: ${line} is pinned in every directory it may run in, so a push after a placeable line in /other is refused`, async ($, on) => {
        const { b, o } = await session($, on, options as Options)
        await bash($, b, line)
        movedOtherRemote(b, o, 'origin')
        expect(await bash($, b, 'cd /other && git status')).toBeUndefined()
        expect(await bash($, b, 'git -C /other push origin feat')).toBe(UNPINNED_REMOTE_REFUSAL)
      })
    }

    for (const line of [`cd /repo/sub && git -C ../other remote set-url origin ${ELSEWHERE}`, `git -C /repo/sub -C ../other remote set-url origin ${ELSEWHERE}`, `git -C /repo -C ../other remote set-url origin ${ELSEWHERE}`]) {
      test(`${lane}: a relative -C is joined to the directory before it, so ${line} is pinned in /other`, async ($, on) => {
        const { b, o } = await session($, on, options as Options)
        b.tops[line.includes('/repo/sub') ? '/repo/sub/../other' : '/repo/../other'] = '/other'
        expect(await bash($, b, line)).toBeUndefined()
        movedOtherRemote(b, o, 'origin')
        expect(await bash($, b, 'git -C /other status')).toBeUndefined()
        expect(await bash($, b, 'git -C /other push origin feat')).toBe(UNPINNED_REMOTE_REFUSAL)
      })
    }

    test(`${lane}: the pipeline's own sequence, a standalone commit in another repository and then its push -u, runs free`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      expect(await bash($, b, 'git -C /other commit --allow-empty -m "fix: 🐛 X."')).toBeUndefined()
      expect(await asked($, 'git -C /other push -u origin feat')).toEqual(ALLOW)
      expect(await bash($, b, 'git -C /other push -u origin feat')).toBeUndefined()
    })
  }

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
  ] as const) {
    test(`a sub-agent inside ${lane} is checked against the pins as they stood before its line`, async ($, on) => {
      const { b, o } = await session($, on, options as Options)
      await spawnWatson($)
      expect(await bash($, b, 'git -C /other push origin feat', 'watson')).toBe(SUBAGENT_REFUSAL.deny)
      placeOther(b, '../other')
      expect(await bash($, b, 'git -C ../other status', 'watson')).toBeUndefined()
      expect(await bash($, b, 'git -C /other push origin feat', 'watson')).toBeUndefined()
      expect(await bash($, b, `git -C ../other remote set-url origin ${ELSEWHERE}`, 'watson')).toBeUndefined()
      movedOtherRemote(b, o, 'origin')
      expect(await bash($, b, 'git -C /other push origin feat', 'watson')).toBe(SUBAGENT_REFUSAL.deny)
      expect(await bash($, b, 'git push origin feat', 'watson')).toBeUndefined()
    })
  }

  test('a sub-agent in a session Mike sits at still pins a repository at its first push there', async ($, on) => {
    const { b } = await session($, on)
    await spawnWatson($)
    expect(await bash($, b, 'git -C /other push origin feat', 'watson')).toBeUndefined()
  })

  test('a sub-agent commits and pushes plainly with no final run, and a commit that leaves files out runs too', async ($, on) => {
    const { b } = await session($, on)
    await spawnWatson($)
    b.trees['/repo'] = 'M  README.md\0?? notes.md\0'
    for (const line of [...PLAIN_COMMITS, ...ORDINARY_PUSHES, `${COMMIT} && git push`, `git add -A && ${COMMIT}`]) {
      expect(await bash($, b, line, 'watson')).toBeUndefined()
    }
    for (const line of [...PLAIN_COMMITS, ...ORDINARY_PUSHES, `${COMMIT} && git push`]) {
      expect([line, await asked($, line, 'watson')]).toEqual([line, ALLOW])
    }
  })

  test('a sub-agent pushes the default branch plainly', async ($, on) => {
    const { b, w } = await session($, on)
    onMain(b, w)
    await spawnWatson($)
    expect(await bash($, b, 'git push origin main', 'watson')).toBeUndefined()
    expect(await asked($, 'git push origin main', 'watson')).toEqual(ALLOW)
  })

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
    ['a scheduled tick', { origin: { kind: 'scheduled-trigger' } }],
  ] as const) {
    test(`${lane} commits and pushes plainly, and its dialog is answered`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      for (const line of [COMMIT, 'git push', 'git push -u origin feat']) {
        expect([line, await asked($, line)]).toEqual([line, ALLOW])
        expect(await bash($, b, line)).toBeUndefined()
      }
    })
  }

  test('a commit subject that breaks the format is still refused in each lane', async ($, on) => {
    const { b } = await session($, on)
    await spawnWatson($)
    const line = 'git commit -m "fixed things"'
    const refusal = subjectVerdict(parseShell(line))?.deny
    expect(refusal).toBeDefined()
    expect(await bash($, b, line)).toBe(refusal)
    expect(await bash($, b, line, 'watson')).toBe(refusal)
  })
})

describe('AC2: a push that is no ordinary push, and every other gated action, asks or is refused as before', () => {
  const FORCED = ['git push -f', 'git push --force', 'git push --force-with-lease', 'git push origin +feat', 'git push origin :feat', 'git push --delete origin feat', 'git push --mirror', 'git push --prune origin']
  for (const line of FORCED) {
    test(`${JSON.stringify(line)} is refused outright, in the main session and a sub-agent`, async ($, on) => {
      const { b } = await session($, on)
      await spawnWatson($)
      expect(await bash($, b, line)).toBe(FORCE_REFUSAL.deny)
      expect(await bash($, b, line, 'watson')).toBe(FORCE_REFUSAL.deny)
    })
  }

  const UNORDINARY = [
    'git push origin v1.0.0',
    'git push origin refs/tags/v1.0.0',
    'git push --tags',
    'git push --follow-tags',
    'git push origin feat:main',
    'git push --no-verify',
    'git push --all',
    'git push https://example.com/r.git feat',
    'git push upstream feat',
    'git push origin gone',
    'git -c push.default=matching push',
    'HUSKY=0 git push',
  ]
  for (const line of UNORDINARY) {
    test(`${JSON.stringify(line)} asks in the main session, gets no dialog answer, and is refused a sub-agent`, async ($, on) => {
      const { b } = await session($, on)
      await spawnWatson($)
      expect(await asked($, line)).toBeUndefined()
      expect(await bash($, b, line)).toBeDefined()
      expect(await asked($, line, 'watson')).toBeUndefined()
      expect(await bash($, b, line, 'watson')).toBeDefined()
    })
  }

  test('a push the gate asks about names the push and offers the pick', async ($, on) => {
    const { b } = await session($, on)
    expect(await bash($, b, 'git push origin v1.0.0')).toMatch(ASKS.push)
  })

  test('a branch whose name a tag also holds asks', async ($, on) => {
    const { b, w } = await session($, on)
    w.tags.add('feat')
    expect(await asked($, 'git push origin feat')).toBeUndefined()
    expect(await bash($, b, 'git push origin feat')).toMatch(ASKS.push)
  })

  for (const entry of ['remote.origin.mirror true', 'remote.origin.mirror', 'remote.origin.push +refs/heads/*:refs/heads/*', 'remote.fork.push refs/heads/feat:refs/heads/main']) {
    test(`a remote setting that widens a plain push, ${JSON.stringify(entry)}, makes every plain push ask`, async ($, on) => {
      const { b, w } = await session($, on)
      w.widening.push(entry)
      for (const line of ['git push', 'git push origin feat']) {
        expect(await asked($, line)).toBeUndefined()
        expect(await bash($, b, line)).toMatch(ASKS.push)
      }
    })
  }

  test('remote settings git cannot read keep the push asking, and refused a sub-agent', async ($, on) => {
    const { b, w } = await session($, on)
    await spawnWatson($)
    w.isWideningUnread = true
    expect(await asked($, 'git push')).toBeUndefined()
    expect(await bash($, b, 'git push')).toMatch(ASKS.push)
    expect(await bash($, b, 'git push', 'watson')).toBe(SUBAGENT_REFUSAL.deny)
  })

  test('a commit in another form gets no dialog answer, and is refused a sub-agent', async ($, on) => {
    const { b } = await session($, on)
    await spawnWatson($)
    for (const line of ['git commit --no-verify -m "fix: 🐛 X."', 'git commit -m "fix: 🐛 X." a.ts', 'git -c core.hooksPath=/x commit -m "fix: 🐛 X."']) {
      expect([line, await asked($, line)]).toEqual([line, undefined])
      expect([line, await bash($, b, line, 'watson')]).toEqual([line, SUBAGENT_REFUSAL.deny])
    }
  })

  for (const line of [
    'git commit --amend -m "fix: 🐛 X."',
    `${COMMIT} && git rebase main`,
    'git cherry-pick abc',
    'git branch -f main HEAD',
    'gh pr merge 12',
    'gh release create 1.0.0 --notes x',
    "gh alias set co 'pr checkout'",
    'gh api repos/o/r/git/refs/heads/main -X PATCH -f sha=abc',
  ]) {
    test(`${JSON.stringify(line)} still asks in the main session, and its dialog is not answered`, async ($, on) => {
      const { b } = await session($, on)
      expect(await asked($, line)).toBeUndefined()
      expect(await bash($, b, line)).toBeDefined()
    })
  }

  test('a merge into the default branch still asks', async ($, on) => {
    const { b, w } = await session($, on)
    onMain(b, w)
    expect(await bash($, b, 'git merge feat')).toMatch(ASKS.merge)
  })
})

describe('push.followTags: an ordinary push never sends a tag, because only GitHub makes tags', () => {
  test('with push.followTags on and no tag to send, an ordinary push runs free in each form, and the dry run asks git with prompts off', async ($, on) => {
    const { b, w } = await session($, on)
    w.config['push.followTags'] = 'true'
    for (const line of ['git push', 'git push origin feat', 'git push -u origin HEAD']) {
      expect([line, await asked($, line)]).toEqual([line, ALLOW])
      expect(await bash($, b, line)).toBeUndefined()
    }
    expect(w.dryRuns.length).toBeGreaterThan(0)
    expect(w.dryRuns.every(run => run.env?.GIT_TERMINAL_PROMPT === '0')).toBe(true)
    expect(w.dryRuns.some(run => run.argv.join(' ').endsWith('-- origin refs/heads/feat:refs/heads/feat'))).toBe(true)
  })

  test('a push that would send an annotated tag is refused in every lane, names the tag, and points at --no-follow-tags', async ($, on) => {
    const { b, w } = await session($, on)
    await spawnWatson($)
    w.config['push.followTags'] = 'true'
    w.sends = ['v2.0.0']
    const refusal = followTagsRefusalOf(['v2.0.0'])
    expect(refusal).toContain('v2.0.0')
    expect(refusal).toContain('--no-follow-tags')
    for (const line of ['git push', 'git push origin feat']) {
      expect(await bash($, b, line)).toBe(refusal)
      expect(await bash($, b, line, 'watson')).toBe(refusal)
      expect(await asked($, line)).toBeUndefined()
      expect(await asked($, line, 'watson')).toBeUndefined()
    }
  })

  test('the same push rerun with --no-follow-tags runs free with no dry run, in the main session and a sub-agent', async ($, on) => {
    const { b, w } = await session($, on)
    await spawnWatson($)
    w.config['push.followTags'] = 'true'
    w.sends = ['v2.0.0']
    for (const line of ['git push --no-follow-tags', 'git push --no-follow-tags origin feat', `${COMMIT} && git push --no-follow-tags`]) {
      expect(await bash($, b, line)).toBeUndefined()
      expect(await bash($, b, line, 'watson')).toBeUndefined()
      expect([line, await asked($, line)]).toEqual([line, ALLOW])
      expect([line, await asked($, line, 'watson')]).toEqual([line, ALLOW])
    }
    expect(w.dryRuns).toEqual([])
  })

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
    ['a scheduled tick', { origin: { kind: 'scheduled-trigger' } }],
  ] as const) {
    test(`${lane} is refused a push that would send a tag, ordinary or not, naming the tag, and runs it with --no-follow-tags`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      w.config['push.followTags'] = 'true'
      w.sends = ['v2.0.0']
      const refusal = followTagsRefusalOf(['v2.0.0'])
      for (const line of ['git push', 'git push -u origin HEAD:feat', 'git push --no-verify origin feat', 'git push -o ci.skip origin feat', 'git -C /repo push -u origin HEAD:feat']) {
        expect([line, await bash($, b, line)]).toEqual([line, refusal])
      }
      expect(w.dryRuns.some(run => run.argv.join(' ').endsWith('-- origin refs/heads/feat:refs/heads/feat'))).toBe(true)
      for (const line of ['git push --no-follow-tags', 'git push --no-follow-tags -u origin HEAD:feat', 'git push --no-follow-tags --no-verify origin feat']) {
        expect([line, await bash($, b, line)]).toEqual([line, undefined])
      }
    })

    test(`${lane}: with no tag to send, a push that is no ordinary push still runs as before`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      w.config['push.followTags'] = 'true'
      for (const line of ['git push -u origin HEAD:feat', 'git push --no-verify origin feat']) {
        expect([line, await bash($, b, line)]).toEqual([line, undefined])
      }
    })

    test(`${lane}: a push whose tags git cannot read is refused when push.followTags is on`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      w.config['push.followTags'] = 'true'
      expect(await bash($, b, 'git push https://example.com/r.git feat')).toBe(followTagsRefusalOf(undefined))
      expect(await bash($, b, 'git -c core.x=y push origin feat')).toBe(UNPLACED_TAG_REFUSAL)
      expect(await bash($, b, 'git push --recurse-submodules=on-demand')).toBe(SUBMODULE_TAGS_REFUSAL)
      w.config['push.recurseSubmodules'] = 'on-demand'
      for (const line of ['git push origin feat', 'git push --no-follow-tags origin feat', 'git push --no-follow-tags -u origin HEAD:feat']) {
        expect([line, await bash($, b, line)]).toEqual([line, SUBMODULE_TAGS_REFUSAL])
      }
      for (const line of ['git push --no-follow-tags --recurse-submodules=no origin feat', 'git push --no-follow-tags --no-recurse-submodules', 'git push --no-follow-tags --recurse-submodules=no -u origin HEAD:feat']) {
        expect([line, await bash($, b, line)]).toEqual([line, undefined])
      }
    })

    test(`${lane}: a tag push is refused in every spelling, with push.followTags on or off`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      for (const follows of [null, 'true']) {
        w.config['push.followTags'] = follows
        for (const line of ['git push --tags', 'git push --follow-tags', 'git push origin v1.0.0', 'git push origin refs/tags/v1.0.0', 'git push origin feat:refs/tags/x', 'git push --no-follow-tags origin v1.0.0', 'git push -u origin v1.0.0', 'git push origin HEAD:refs/tags/v2.0.0']) {
          expect([follows, line, await bash($, b, line)]).toEqual([follows, line, TAG_PUSH_REFUSAL])
        }
      }
      w.config['push.followTags'] = null
      expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    })

    test(`${lane}: a source git resolves under refs/tags/, or whose object is a tag, is a tag push`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      for (const line of ['git push origin tags/v1.0.0', `git push origin ${TAG_OBJECT}:v2`, `git push --no-follow-tags --recurse-submodules=no origin ${TAG_OBJECT}:refs/heads/v2`]) {
        expect([line, await bash($, b, line)]).toEqual([line, TAG_PUSH_REFUSAL])
      }
      expect(await bash($, b, 'git push origin refs/heads/feat')).toBeUndefined()
      expect(await bash($, b, 'git push origin heads/feat')).toBe(UNATTENDED_PUSH_REFUSAL)
    })

    test(`${lane}: a push on a line that also changes git configuration is refused`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      for (const line of [
        'git config push.followTags true && git push',
        'git config remote.origin.push refs/tags/v1.0.0:refs/tags/v1.0.0 && git push',
        'git remote set-url --push origin git@github.com:o/r.git && git push origin feat',
        'export GIT_CONFIG_COUNT=1; git push origin feat',
      ]) {
        expect([line, await bash($, b, line)]).toEqual([line, CONFIG_LINE_REFUSAL])
      }
      expect(await bash($, b, 'git config --get push.followTags; git push origin feat')).toBeUndefined()
    })

    test(`${lane}: a push the gate cannot place is refused when it names any source but HEAD, since a tag cannot be ruled out`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      for (const line of [
        'git -c core.x=y push --no-follow-tags --recurse-submodules=no origin v1.0.0',
        'git -C rel push --no-follow-tags --recurse-submodules=no origin v1.0.0',
        'git -c core.x=y push --no-follow-tags --recurse-submodules=no origin feat',
        'git -C rel push --no-follow-tags --recurse-submodules=no -u origin feat:feat',
        'git -C rel push --no-follow-tags --recurse-submodules=no',
        'git -c core.x=y push --no-follow-tags --recurse-submodules=no origin',
      ]) {
        expect([line, await bash($, b, line)]).toEqual([line, UNPLACED_TAG_REFUSAL])
      }
      expect(await bash($, b, 'git -c core.x=y push --no-follow-tags --recurse-submodules=no origin HEAD')).toBe(UNATTENDED_PUSH_REFUSAL)
    })

    test(`${lane}: a push runs free only when every source reads as an existing local branch or HEAD, with a known remote and known options`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      const refused: readonly string[] = [
        'git tag v9 && git push origin v9',
        'git tag v9 feat && git push origin feat',
        'git push --tag origin',
        'git push --follow origin feat',
        'git push --thin origin feat',
        'git push https://github.com/o/r.git v1.0.0',
        'declare -x GIT_CONFIG_COUNT=1; git push origin feat',
        'typeset -x GIT_CONFIG_KEY_0=push.followTags; git push origin feat',
        'git push --recurse-submodules=on-demand origin feat',
        'git push origin gone',
        'git push upstream feat',
        'git send-pack origin refs/tags/v1.0.0',
        'git http-push https://example.com/r.git refs/tags/v1.0.0',
        'gh api -X POST repos/o/r/git/refs -f ref=refs/tags/v1 -f sha=abc',
        'gh api --method POST repos/o/r/git/tags -f tag=v1',
      ]
      for (const line of refused) expect([line, await bash($, b, line)]).toEqual([line, UNATTENDED_PUSH_REFUSAL])
      expect(await bash($, b, 'source env.sh && git push origin feat')).toBe(UNPLACED_TAG_REFUSAL)
      expect(await bash($, b, "printf '[remote \"origin\"]\\n' >> .git/config && git push origin feat")).toBeDefined()
      expect(await bash($, b, 'gh api -X POST repos/o/r/releases -f tag_name=v1')).toBeDefined()
      w.config['alias.p'] = 'push --tags'
      for (const line of ['git p origin', 'git -C /repo p origin']) expect([line, await bash($, b, line)]).toEqual([line, UNATTENDED_PUSH_REFUSAL])
      w.config['push.recurseSubmodules'] = 'on-demand'
      expect(await bash($, b, 'git push origin feat')).toBe(UNATTENDED_PUSH_REFUSAL)
      expect(await bash($, b, 'git push --recurse-submodules=no origin feat')).toBeUndefined()
      w.config['push.recurseSubmodules'] = null
      for (const line of ['git push origin feat', 'git -C /repo push -u origin HEAD:feat', 'git add -A && git commit -m "fix: 🐛 X." && git push origin feat', 'git status && git push', 'gh api repos/o/r/git/refs/tags']) {
        expect([line, await bash($, b, line)]).toEqual([line, undefined])
      }
    })
  }

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
  ] as const) {
    test(`a sub-agent inside ${lane} is refused a GitHub API write of a tag, a send-pack and an alias the gate cannot read`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      await spawnWatson($)
      w.config['alias.p'] = 'push --tags'
      for (const line of ['gh api -X POST repos/o/r/git/refs -f ref=refs/tags/v1 -f sha=abc', 'gh api --method POST repos/o/r/git/tags -f tag=v1', 'git send-pack origin refs/tags/v1.0.0', 'git p origin']) {
        expect([line, await bash($, b, line, 'watson')]).toEqual([line, UNATTENDED_PUSH_REFUSAL])
      }
      expect(await bash($, b, 'gh api repos/o/r/git/refs/tags', 'watson')).toBeUndefined()
    })
  }

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
  ] as const) {
    test(`${lane}: a --repo beside a positional remote counts as git counts it, so the positional remote decides`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      w.tags.add('v1.0')
      for (const line of ['git push --repo=. origin v1.0', 'git push --repo=/abs/path origin', 'git push --repo=/abs/path origin v1.0', 'git push --repo . origin v1.0']) {
        expect([line, await bash($, b, line)]).toEqual([line, UNATTENDED_PUSH_REFUSAL])
      }
      expect(await bash($, b, 'git push --repo=. x:main')).toBe(BRANCH_RESET_REFUSAL)
      expect(await bash($, b, 'git push . x:main')).toBe(BRANCH_RESET_REFUSAL)
    })

    test(`${lane}: a remote is a local path only by git's own rule, so host:path goes over SSH and is refused`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      w.tags.add('v1.0')
      for (const line of ['git push file:repo v1.0', "git push '~box:repo' v1.0"]) {
        expect([line, await bash($, b, line)]).toEqual([line, UNATTENDED_PUSH_REFUSAL])
      }
      for (const line of ['git push file:///abs/path v1.0', 'git push ./sub:x v1.0']) {
        expect([line, pushStatementsOf(line).map(push => push.isLocal)]).toEqual([line, [true]])
        expect([line, await bash($, b, line)]).not.toEqual([line, UNATTENDED_PUSH_REFUSAL])
      }
    })
  }

  test('a -p run: a push to a local path never runs free, because a config can send it to GitHub', async ($, on) => {
    const { b, w } = await session($, on, { isInteractive: false, origin: { kind: 'sdk' } })
    w.tags.add('v1.0')
    w.config['url.git@github.com:me/.pushInsteadOf'] = './gh/'
    expect(await bash($, b, 'git push ./gh/r v1.0')).toBe(UNATTENDED_PUSH_REFUSAL)
    w.config['remote../x.url'] = 'git@github.com:me/r.git'
    expect(await bash($, b, 'git push ./x v1.0')).toBe(UNATTENDED_PUSH_REFUSAL)
    for (const line of ['git push /abs/path feat', 'git push ../up feat', 'git push --repo=/abs/path']) expect([line, await bash($, b, line)]).toEqual([line, UNATTENDED_PUSH_REFUSAL])
    expect(await bash($, b, 'git push . x:main')).toBe(BRANCH_RESET_REFUSAL)
    expect(await bash($, b, 'git push origin feat')).toBeUndefined()
  })

  test("a remote is a local path by git's rule: a dot, file://, or a path that has no colon or a slash before its first colon", () => {
    for (const remote of ['.', 'file:///abs/path', '/abs/path', './sub:x', '../up', '~/repo', '/a/b:c']) expect([remote, isGitLocalPath(remote)]).toEqual([remote, true])
    for (const remote of ['file:repo', '~box:repo', 'host:path', 'origin', 'x:main', 'git@github.com:o/r.git']) expect([remote, isGitLocalPath(remote)]).toEqual([remote, false])
    expect(isGitLocalPath(undefined)).toBe(false)
  })

  test('a sub-agent in a session Mike sits at keeps its own rules for a GitHub API call', async ($, on) => {
    const { b } = await session($, on)
    await spawnWatson($)
    expect(await bash($, b, 'gh api repos/o/r/git/refs/tags', 'watson')).toBeUndefined()
  })

  test('the main session keeps its own push rules for the lines the unattended lanes refuse', async ($, on) => {
    const { b } = await session($, on)
    for (const line of ['git push --thin origin feat', 'git push --tag origin']) expect([line, await bash($, b, line)]).toEqual([line, expect.stringMatching(ASKS.push)])
    expect(await bash($, b, 'git tag v9 feat && git push origin feat')).toBeUndefined()
  })

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
    ['a scheduled tick', { origin: { kind: 'scheduled-trigger' } }],
  ] as const) {
    test(`${lane}: any remote push or mirror setting refuses a push that names its branch too, since git can map that branch onto a tag`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      for (const entry of ['remote.origin.mirror true', 'remote.origin.push refs/heads/feat:refs/tags/v9']) {
        w.widening = [entry]
        for (const line of ['git push origin feat', 'git push --no-follow-tags --recurse-submodules=no origin feat', 'git push -u origin HEAD:feat']) {
          expect([entry, line, await bash($, b, line)]).toEqual([entry, line, CONFIGURED_PUSH_REFUSAL])
        }
      }
      w.widening = ['remote.origin.mirror false']
      expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    })

    test(`${lane}: a push with no refspec meets no remote push or mirror setting, set by -c or by the repository`, async ($, on) => {
      const { b, w } = await session($, on, options as Options)
      for (const setting of ['remote.origin.push=refs/tags/v1.0.0:refs/tags/v1.0.0', 'remote.origin.mirror=true']) {
        for (const line of [`git -c ${setting} push --no-follow-tags --recurse-submodules=no`, `git -C rel -c ${setting} push --no-follow-tags --recurse-submodules=no`]) {
          expect([line, await bash($, b, line)]).toEqual([line, FORCE_REFUSAL.deny])
        }
      }
      for (const entry of ['remote.origin.push refs/tags/v1.0.0:refs/tags/v1.0.0', 'remote.origin.mirror true']) {
        w.widening = [entry]
        for (const line of ['git push --no-follow-tags --recurse-submodules=no', 'git push --no-follow-tags --recurse-submodules=no origin', 'git -C /repo push --no-follow-tags --recurse-submodules=no']) {
          expect([entry, line, await bash($, b, line)]).toEqual([entry, line, CONFIGURED_PUSH_REFUSAL])
        }
        expect([entry, await bash($, b, 'git -C rel push --no-follow-tags --recurse-submodules=no')]).toEqual([entry, UNPLACED_TAG_REFUSAL])
        expect([entry, await bash($, b, 'git push --no-follow-tags --recurse-submodules=no origin feat')]).toEqual([entry, CONFIGURED_PUSH_REFUSAL])
      }
      w.isWideningUnread = true
      w.widening = []
      expect(await bash($, b, 'git push --no-follow-tags --recurse-submodules=no')).toBe(CONFIGURED_PUSH_REFUSAL)
    })
  }

  test('in the main session, a push the gate cannot place still asks rather than meets the unplaced refusal', async ($, on) => {
    const { b } = await session($, on)
    expect(await bash($, b, 'git -c core.x=y push --no-follow-tags --recurse-submodules=no origin v1.0.0')).toMatch(ASKS.push)
  })

  test('a push on a line that also changes git configuration is no ordinary push: a sub-agent is refused it, and the main session asks', async ($, on) => {
    const { b } = await session($, on)
    await spawnWatson($)
    for (const line of ['git config push.followTags true && git push', 'git config remote.origin.push refs/tags/v1.0.0:refs/tags/v1.0.0 && git push']) {
      expect(plainCallsOf(line, 'push')).toBeUndefined()
      expect([line, await bash($, b, line, 'watson')]).toEqual([line, SUBAGENT_REFUSAL.deny])
      expect([line, await asked($, line, 'watson')]).toEqual([line, undefined])
      expect(await bash($, b, line)).toMatch(ASKS.push)
    }
  })

  test('a sub-agent is refused a tag push too, and the main session asks about one as before', async ($, on) => {
    const { b } = await session($, on)
    await spawnWatson($)
    for (const line of ['git push --tags', 'git push origin v1.0.0']) {
      expect(await bash($, b, line, 'watson')).toBe(SUBAGENT_REFUSAL.deny)
      expect(await bash($, b, line)).toMatch(ASKS.push)
    }
  })

  test('a push that recurses into submodules is refused in the main session, even with --no-follow-tags, because a submodule push follows its own tags', async ($, on) => {
    const { b, w } = await session($, on)
    w.config['push.followTags'] = 'true'
    for (const value of ['on-demand', 'only', 'yes']) {
      w.config['push.recurseSubmodules'] = value
      expect([value, await bash($, b, 'git push origin feat')]).toEqual([value, SUBMODULE_TAGS_REFUSAL])
      expect([value, await bash($, b, 'git push --no-follow-tags origin feat')]).toEqual([value, SUBMODULE_TAGS_REFUSAL])
    }
    expect(await bash($, b, 'git push --no-follow-tags --recurse-submodules=no origin feat')).toBeUndefined()
    w.config['push.recurseSubmodules'] = 'check'
    expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    w.config['push.recurseSubmodules'] = null
    w.config['submodule.recurse'] = 'true'
    expect(await bash($, b, 'git push origin feat')).toBe(SUBMODULE_TAGS_REFUSAL)
    w.config['push.followTags'] = 'false'
    expect(await bash($, b, 'git push origin feat')).toBeUndefined()
  })

  test('a cd into another repository reads that repository, and frees no push there', async ($, on) => {
    const { b, o } = await session($, on)
    await spawnWatson($)
    o.config['push.followTags'] = 'true'
    o.sends = ['v9.0.0']
    const line = 'cd /other && git push origin feat'
    expect(plainCallsOf(line, 'push')).toBeUndefined()
    expect(plainCallsOf('git -C /other push origin feat', 'push')).toEqual([{ action: 'push', dir: '/other', remote: 'origin', refs: ['feat'] }])
    expect(await bash($, b, line)).toBe(followTagsRefusalOf(['v9.0.0']))
    expect(await bash($, b, line, 'watson')).toBeDefined()
    expect(await asked($, line)).toBeUndefined()
    expect(await asked($, line, 'watson')).toBeUndefined()
    o.sends = []
    expect(await bash($, b, line)).toMatch(ASKS.push)
    expect(await bash($, b, line, 'watson')).toBe(SUBAGENT_REFUSAL.deny)
  })

  test('a dry run that fails, a push.followTags git cannot read, and a matching push.default each keep the push from going out', async ($, on) => {
    const { b, w } = await session($, on)
    w.config['push.followTags'] = 'true'
    w.isDryRunFailing = true
    expect(await bash($, b, 'git push')).toBe(followTagsRefusalOf(undefined))
    w.isDryRunFailing = false
    w.config['push.default'] = 'matching'
    expect(await bash($, b, 'git push')).toBe(followTagsRefusalOf(undefined))
    w.config['push.followTags'] = undefined
    expect(await bash($, b, 'git push origin feat')).toBe(followTagsRefusalOf(undefined))
    expect(followTagsRefusalOf(undefined)).toContain('git could not say which annotated tags it would also send')
    expect(await bash($, b, 'git push --no-follow-tags origin feat')).toBeUndefined()
  })

  test('push.followTags set to false runs no dry run', async ($, on) => {
    const { b, w } = await session($, on)
    w.config['push.followTags'] = 'false'
    w.sends = ['v2.0.0']
    expect(await bash($, b, 'git push')).toBeUndefined()
    expect(w.dryRuns).toEqual([])
  })

  for (const line of ['git push --tags', 'git push --follow-tags', 'git push origin v1.0.0', 'git push origin refs/tags/v1.0.0']) {
    test(`an explicit tag push, ${JSON.stringify(line)}, keeps asking as before and gets no followTags refusal`, async ($, on) => {
      const { b, w } = await session($, on)
      w.config['push.followTags'] = 'true'
      w.sends = ['v2.0.0']
      expect(await bash($, b, line)).toMatch(ASKS.push)
      expect(w.dryRuns).toEqual([])
    })
  }
})


describe('a push onto the default branch from another source lands a branch there, and needs a merge approval', () => {
  const PUSH_QUESTION = { question: 'Push feat to origin?', header: 'Push', options: [{ label: 'Push', description: 'x' }, { label: 'Not yet', description: 'y' }], multiSelect: false }
  const MERGE_QUESTION = (subject: string) => ({ question: `Merge ${subject} into main?`, header: 'Merge', options: [{ label: 'Merge it', description: 'x' }, { label: 'Open a PR', description: 'y' }], multiSelect: false })
  const LANDINGS = ['git push origin feat:main', 'git push origin HEAD:main', 'git push -u origin feat:refs/heads/main']

  for (const line of LANDINGS) {
    test(`in the main session, ${JSON.stringify(line)} asks as a merge, and a push request does not let it run`, async ($, on) => {
      const { b } = await session($, on, { intent: 'push' })
      expect(await bash($, b, line)).toMatch(ASKS.merge)
      await $.prompt.submit({ text: 'push feat to origin', wait: false, origin: PERSON })
      expect(await bash($, b, line)).toMatch(ASKS.merge)
      expect(await bash($, b, 'git push origin feat:feat2')).toBeUndefined()
    })

    test(`in the main session, a Push pick does not let ${JSON.stringify(line)} run, and a merge pick naming feat and main does`, async ($, on) => {
      const { b } = await session($, on)
      b.pick = 'Push'
      expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [PUSH_QUESTION] } as never)).deny).toBeUndefined()
      expect(await bash($, b, line)).toMatch(ASKS.merge)
      b.pick = 'Merge it'
      expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [MERGE_QUESTION('feat')] } as never)).deny).toBeUndefined()
      expect(await bash($, b, line)).toBeUndefined()
      expect(await bash($, b, line)).toMatch(ASKS.merge)
    })
  }

  test('in the main session, a merge pick that names another branch does not cover the push', async ($, on) => {
    const { b } = await session($, on)
    b.pick = 'Merge it'
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [MERGE_QUESTION('other')] } as never)).deny).toBeUndefined()
    expect(await bash($, b, 'git push origin feat:main')).toBe(MERGE_TARGET_REFUSAL)
  })

  test('in the main session, a merge request lets the push run', async ($, on) => {
    const { b } = await session($, on, { intent: 'merge' })
    await $.prompt.submit({ text: 'merge feat into main', wait: false, origin: PERSON })
    expect(await bash($, b, 'git push origin feat:main')).toBeUndefined()
  })

  test('in the main session, a bare push whose upstream is the default branch asks as a merge', async ($, on) => {
    const { b, w } = await session($, on)
    upstreamOnto(w, 'main')
    expect(await asked($, 'git push')).toBeUndefined()
    expect(await bash($, b, 'git push')).toMatch(ASKS.merge)
  })

  test('in the main session, git push origin that lands on main under push.default=upstream asks as a merge, with or without another push remote', async ($, on) => {
    const { b, w } = await session($, on)
    for (const pushRemote of ['origin', 'fork']) {
      upstreamOnto(w, 'main', pushRemote)
      expect([pushRemote, await asked($, 'git push origin')]).toEqual([pushRemote, undefined])
      expect(await bash($, b, 'git push origin')).toMatch(ASKS.merge)
    }
  })

  test('in the main session, a bare push whose destination the gate cannot map asks as a merge', async ($, on) => {
    const { b, w } = await session($, on)
    upstreamOnto(w, 'feat')
    w.config['branch.feat.remote'] = 'other'
    expect(await bash($, b, 'git push')).toMatch(ASKS.merge)
    w.config['push.default'] = undefined
    expect(await bash($, b, 'git push')).toMatch(ASKS.merge)
  })

  test('in the main session, a push of feat onto main through a directory the gate cannot place asks as a merge', async ($, on) => {
    const { b } = await session($, on)
    expect(await bash($, b, 'git -C rel push --no-follow-tags --recurse-submodules=no origin feat:main')).toMatch(ASKS.merge)
  })

  test('in the main session, a line with two pushes, one of them onto main, asks for the push and the merge, and not as two pushes', async ($, on) => {
    const { b } = await session($, on, { intent: 'merge' })
    const line = 'git push origin feat && git push origin feat:main'
    expect(await bash($, b, line)).toMatch(/^This line was refused: it runs a git push and merge into the default branch, and Mike has approved none of them\. /)
    await $.prompt.submit({ text: 'merge feat into main', wait: false, origin: PERSON })
    expect(await bash($, b, line)).toMatch(ASKS.push)
    expect(await bash($, b, 'git push origin feat:main && git push origin HEAD:main')).toBe(ONE_REFUSAL)
  })

  test('on the default branch, a refspec push of main to main asks only as a push', async ($, on) => {
    const { b, w } = await session($, on)
    onMain(b, w)
    expect(await bash($, b, 'git push origin HEAD:main')).toMatch(ASKS.push)
    await $.prompt.submit({ text: 'push main to origin', wait: false, origin: PERSON })
    expect(await bash($, b, 'git push origin HEAD:main')).toBeUndefined()
  })

  test('a sub-agent is refused a bare push whose upstream is the default branch', async ($, on) => {
    const { b, w } = await session($, on)
    await spawnWatson($)
    upstreamOnto(w, 'main')
    expect(await bash($, b, 'git push', 'watson')).toBe(SUBAGENT_REFUSAL.deny)
  })
})

describe('a push of another branch onto the default branch follows the rules GitHub reports for that branch', () => {
  const LANDING_LINES = ['git push origin feat:main', 'git push origin HEAD:main', 'git push -u origin feat:refs/heads/main']

  type Rules = 'direct' | 'pull-request' | 'unread'

  function reportRules(b: Bench, rules: Rules, others: Readonly<Record<string, Rules>> = {}): string[] {
    const calls: string[] = []
    const beneath = b.run
    b.run = (argv, init) => {
      if (argv[0] !== 'gh') return beneath?.(argv, init)
      calls.push(argv[2] ?? '')
      const path = argv[2] ?? ''
      const held = others[/^repos\/([^/]+\/[^/]+)\//.exec(path)?.[1] ?? ''] ?? rules
      if (held === 'unread') return { exitCode: 1, stdout: '{"message":"Server Error","status":"500"}' }
      if (/^repos\/[^/]+\/[^/]+\/branches\/main$/.test(path)) return { exitCode: 0, stdout: '{"name":"main","protected":false}' }
      if (/^repos\/[^/]+\/[^/]+\/rules\/branches\/main\?per_page=100$/.test(path)) return { exitCode: 0, stdout: held === 'pull-request' ? '[{"type":"pull_request"}]' : '[]' }
      return { exitCode: 1, stdout: '{"message":"Not Found","status":"404"}' }
    }
    return calls
  }

  for (const line of LANDING_LINES) {
    for (const origin of [PERSON, { kind: 'peer' } as PromptOrigin, { kind: 'task-notification' } as PromptOrigin]) {
      test(`in a direct repository, ${JSON.stringify(line)} runs with no question in a ${origin.kind} turn`, async ($, on) => {
        const { b } = await session($, on, { origin })
        const calls = reportRules(b, 'direct')
        expect(await bash($, b, line)).toBeUndefined()
        expect(calls).toContain('repos/o/r/rules/branches/main?per_page=100')
      })
    }

    test(`where GitHub requires a pull request, ${JSON.stringify(line)} is refused with the pull request route`, async ($, on) => {
      const { b } = await session($, on)
      reportRules(b, 'pull-request')
      expect(await bash($, b, line)).toBe(PULL_REQUEST_ROUTE_REFUSAL)
    })

    test(`when the rules cannot be read, ${JSON.stringify(line)} asks as a merge`, async ($, on) => {
      const { b } = await session($, on)
      reportRules(b, 'unread')
      expect(await bash($, b, line)).toMatch(ASKS.merge)
    })
  }

  test('in a direct repository, a bare push whose upstream is the default branch runs', async ($, on) => {
    const { b, w } = await session($, on)
    reportRules(b, 'direct')
    upstreamOnto(w, 'main')
    expect(await bash($, b, 'git push')).toBeUndefined()
  })

  test('a push onto main through a remote whose URL changed since the session saw it asks as a merge, though that repository is direct', async ($, on) => {
    const { b, w } = await session($, on)
    const calls = reportRules(b, 'direct')
    expect(await bash($, b, 'git push origin feat')).toBeUndefined()
    w.remotes.set('origin', ELSEWHERE)
    expect(await bash($, b, 'git push origin feat:main')).toMatch(ASKS.merge)
    expect(calls).toEqual([])
  })

  test('a push onto main through a second remote follows the rules of the repository that remote names', async ($, on) => {
    const { b, w } = await session($, on, { remoteUrls: `remote.origin.url ${URL}\nremote.fork.url ${ELSEWHERE}` })
    w.remotes.set('fork', ELSEWHERE)
    reportRules(b, 'direct', { 'someone/else': 'pull-request' })
    expect(await bash($, b, 'git push origin feat:main')).toBeUndefined()
    expect(await bash($, b, 'git push fork feat:main')).toBe(PULL_REQUEST_ROUTE_REFUSAL)
  })

  test('a sub-agent is refused the push in a direct repository', async ($, on) => {
    const { b } = await session($, on)
    reportRules(b, 'direct')
    await spawnWatson($)
    expect(await bash($, b, 'git push origin feat:main', 'watson')).toBe(SUBAGENT_REFUSAL.deny)
  })

  for (const [lane, options] of [
    ['a -p run', { isInteractive: false, origin: { kind: 'sdk' } }],
    ['the pipeline', { isInteractive: false, origin: { kind: 'sdk' }, env: { WORKBENCH_DEV_TEAM_PIPELINE: '1' } }],
    ['a scheduled tick', { origin: { kind: 'scheduled-trigger' } }],
  ] as const) {
    test(`${lane} is refused the push in a direct repository`, async ($, on) => {
      const { b } = await session($, on, options as Options)
      reportRules(b, 'direct')
      expect(await bash($, b, 'git push origin feat:main')).toBe(UNATTENDED_LANDING_REFUSAL)
    })
  }
})
