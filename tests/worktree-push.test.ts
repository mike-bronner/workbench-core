import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { followTagsRefusalOf, readLine, unplacedRefusal } from '../hooks/mods/commit-approval'
import type { Bench } from './bench'
import { ASKS, HOME, PERSON, bench, start } from './bench'
import { WORKTREE_GIT } from './worktree-git-cases'

const MAIN = '/sandbox/main'
const LINKED = '/sandbox/worktrees/feat'

type World = { state: string; misses: string[] }

async function session($: Engine, on: On, cwd: string): Promise<{ b: Bench; w: World }> {
  const b = bench(on, { env: { HOME } })
  const w: World = { state: 'feat', misses: [] }
  b.scripts['scratch-roots.sh'] = () => '/scratch\n'
  b.cwd = cwd
  b.root = cwd
  b.run = argv => {
    if (argv[0] !== 'git') return undefined
    const key = JSON.stringify(argv)
    const answer = WORKTREE_GIT[w.state]?.[key]
    if (answer !== undefined) return answer
    w.misses.push(`${w.state} ${key}`)
    return { exitCode: 128, stdout: '' }
  }
  await $.session.start({ ...start(), cwd })
  await $.prompt.submit({ text: 'look this over', wait: false, origin: PERSON })
  return { b, w }
}

async function recorded(w: World, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } finally {
    expect(w.misses).toEqual([])
  }
}

async function bash($: Engine, b: Bench, command: string): Promise<string | undefined> {
  const before = b.calls.filter(call => call.tool === 'Bash').length
  const result = await $.tool.call({ tool: 'Bash', command } as never)
  expect([command, b.calls.filter(call => call.tool === 'Bash').length > before]).toEqual([command, result.deny === undefined])
  return result.deny
}

const PUSH_QUESTION = {
  question: 'Push feat to origin?',
  header: 'Q',
  options: ['Push', 'Not yet'].map(label => ({ label, description: label })),
  multiSelect: false,
}

async function pushPick($: Engine, b: Bench): Promise<void> {
  b.pick = 'Push'
  expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [PUSH_QUESTION] } as never)).deny).toBeUndefined()
}

const REPORTED = `cd ${LINKED}; git push origin HEAD:other 2>&1 | tail -3; git status -sb | head -1`

describe('the push gate in a real linked worktree, from git answers recorded there by hooks/test-worktree-git.sh', () => {
  for (const [cwd, line] of [
    [LINKED, 'git push origin HEAD:other'],
    [MAIN, `git -C ${LINKED} push origin HEAD:other`],
    [LINKED, REPORTED],
  ] as const) {
    test(`AC1, AC2: the gate reads branch feat, and a Push pick approves the next push of it: ${JSON.stringify([cwd, line])}`, async ($, on) => {
      const { b, w } = await session($, on, cwd)
      await recorded(w, async () => {
        const asked = await bash($, b, line)
        expect(asked).toMatch(ASKS.push)
        expect(asked).toContain(`the repository ${LINKED}, and the branch feat.`)
        await pushPick($, b)
        expect(await bash($, b, line)).toBeUndefined()
      })
    })

    test(`AC2: a pick taken on feat is used up once HEAD moved to another branch: ${JSON.stringify([cwd, line])}`, async ($, on) => {
      const { b, w } = await session($, on, cwd)
      await recorded(w, async () => {
        expect(await bash($, b, line)).toMatch(ASKS.push)
        await pushPick($, b)
        w.state = 'moved'
        expect(await bash($, b, line)).toMatch(/^This git push was refused: Mike picked it while HEAD was on feat, and HEAD is now on other\./)
      })
    })
  }

  test('a picked push in a directory the gate cannot place is refused, and the refusal says so', async ($, on) => {
    const line = `true | cd ${LINKED}; git push --no-follow-tags --recurse-submodules=no origin HEAD`
    const { b, w } = await session($, on, LINKED)
    await recorded(w, async () => {
      expect(await bash($, b, line)).toMatch(ASKS.push)
      await pushPick($, b)
      expect(await bash($, b, line)).toBe(unplacedRefusal('git push'))
    })
  })

  test('a cd before a pipe places the line, and a cd inside the pipe or behind & does not', () => {
    expect(readLine(REPORTED).dir).toEqual([LINKED])
    expect(readLine(`cd ${LINKED} && git push 2>&1 | tail -3`).dir).toEqual([LINKED])
    for (const line of [
      `cd ${LINKED} | true; git push`,
      `true | cd ${LINKED}; git push`,
      `cd ${LINKED} & git push`,
      `(cd ${LINKED}); git push`,
      `git status | cd ${LINKED}; git push`,
      'cd /a; cd /b | true; git push',
      'cd /a; cd /b & git push',
      'cd /x; (git push)',
      '{ echo x; cd /other; true; } | cat; git push',
      'for i in 1; do true; cd /other; true; done | cat; git push',
      '{ true; cd /x; true; } & git push',
      'if true; then true; cd /other; true; fi | cat; git push',
      'while true; do cd /other; break; done & git push',
    ]) {
      expect([line, readLine(line).dir]).toEqual([line, null])
    }
  })
})

const verdictOf = (deny: string | undefined): string =>
  deny === undefined
    ? 'runs'
    : ASKS.push.test(deny)
      ? 'asks'
      : deny.startsWith('🛑 Blocked: a push that forces or deletes.')
        ? 'forced'
        : deny === followTagsRefusalOf(['v1'])
          ? 'sends v1'
          : deny

const VERDICTS: readonly (readonly [string, string, string])[] = [
  ['feat', 'git push', 'runs'],
  ['feat', 'git push --no-follow-tags', 'runs'],
  ['feat', 'git push --no-follow-tags --recurse-submodules=no', 'runs'],
  ['feat', 'git push --no-follow-tags --recurse-submodules=no -u origin {b}', 'runs'],
  ['feat', 'git push origin {b}', 'runs'],
  ['feat', 'git push origin HEAD', 'runs'],
  ['feat', 'git push origin HEAD:other', 'asks'],
  ['feat', 'cd {dir}; git push --no-follow-tags --recurse-submodules=no origin {b} 2>&1 | tail -3', 'asks'],
  ['feat', 'git push --force origin {b}', 'forced'],
  ['feat', 'git push origin --tags', 'asks'],
  ['tagged', 'git push', 'sends v1'],
  ['tagged', 'git push origin {b}', 'sends v1'],
  ['tagged', 'git push --no-follow-tags --recurse-submodules=no origin {b}', 'runs'],
]

describe('AC3: a push in a linked worktree is judged as the same push in the main checkout', () => {
  for (const [state, line, verdict] of VERDICTS) {
    for (const [cwd, branch] of [[MAIN, 'side'], [LINKED, 'feat']] as const) {
      test(`${JSON.stringify(line)} ${verdict} with the ${state} state, from ${cwd} on ${branch}`, async ($, on) => {
        const { b, w } = await session($, on, cwd)
        w.state = state
        await recorded(w, async () => {
          expect(verdictOf(await bash($, b, line.replaceAll('{dir}', cwd).replaceAll('{b}', branch)))).toBe(verdict)
        })
      })
    }
  }
})
