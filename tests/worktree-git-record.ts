import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { WORKTREE_GIT } from './worktree-git-cases.ts'

const SANDBOX = '/sandbox'
const DATE = '2026-01-01T00:00:00Z'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-git.')))
const config = join(root, 'gitconfig')
writeFileSync(config, '[push]\n\tfollowTags = true\n')
const env = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: root,
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: config,
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_AUTHOR_DATE: DATE,
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_COMMITTER_DATE: DATE,
}

const run = (argv: readonly string[]) => spawnSync(argv[0] ?? '', argv.slice(1), { encoding: 'utf8', env, cwd: root, timeout: 30_000 })

function git(...args: string[]): void {
  const ran = run(['git', ...args])
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')}: ${ran.stderr}`)
}

const main = join(root, 'main')
const linked = join(root, 'worktrees', 'feat')
const origin = join(root, 'origin.git')

try {
  git('init', '-q', '--bare', origin)
  git('init', '-q', '-b', 'main', main)
  git('-C', main, 'remote', 'add', 'origin', origin)
  git('-C', main, 'commit', '-q', '--allow-empty', '-m', 'base')
  git('-C', main, 'push', '-q', 'origin', 'main')
  git('-C', main, 'remote', 'set-head', 'origin', 'main')
  git('-C', main, 'switch', '-q', '-c', 'side')
  git('-C', main, 'worktree', 'add', '-q', '-b', 'feat', linked, 'main')
  for (const [dir, branch] of [[main, 'side'], [linked, 'feat']] as const) {
    git('-C', dir, 'commit', '-q', '--allow-empty', '-m', `${branch} 1`)
    git('-C', dir, 'push', '-q', '-u', 'origin', branch)
    git('-C', dir, 'commit', '-q', '--allow-empty', '-m', `${branch} 2`)
  }

  const [added] = process.argv.slice(2)
  const extra = added === undefined ? [] : readFileSync(added, 'utf8').split('\n').filter(entry => entry.trim() !== '')
  const wanted = (state: string): string[] => [...new Set([...Object.keys(WORKTREE_GIT[state] ?? {}), ...extra.filter(entry => entry.startsWith(`${state} `)).map(entry => entry.slice(state.length + 1))])].sort()
  const answer = (key: string) => {
    const ran = run((JSON.parse(key) as string[]).map(word => word.replaceAll(SANDBOX, root)))
    return { exitCode: ran.status ?? 1, stdout: (ran.stdout ?? '').replaceAll(root, SANDBOX) }
  }
  const states: [string, () => void][] = [
    ['feat', () => undefined],
    ['moved', () => git('-C', linked, 'switch', '-q', '-c', 'other')],
    ['tagged', () => {
      git('-C', linked, 'switch', '-q', 'feat')
      git('-C', main, 'tag', '-a', '-m', 'v1', 'v1', 'main')
    }],
  ]
  const lines = ['export const WORKTREE_GIT: Readonly<Record<string, Readonly<Record<string, { exitCode: number; stdout: string }>>>> = {']
  for (const [state, enter] of states) {
    enter()
    lines.push(`  ${state}: {`)
    for (const key of wanted(state)) lines.push(`    ${JSON.stringify(key)}: ${JSON.stringify(answer(key)).replace(/^\{"exitCode":(\d+),"stdout":/, '{ exitCode: $1, stdout: ').replace(/\}$/, ' }')},`)
    lines.push('  },')
  }
  lines.push('}', '')
  process.stdout.write(lines.join('\n'))
} finally {
  rmSync(root, { recursive: true, force: true })
}
