import type { WorkbenchShellParse as ShellParse } from '../../types'
import { SQL_FILE_CAP } from './destructive-database.ts'
import type { Fact, FactGetter, ScopeContext, ScopeVerdict } from './destructive-scope.ts'
import { dirKey, getterOf, needsScope, scopeVerdict, stepOf, lineStaysIn } from './destructive-scope.ts'

export type FactHost = {
  run: (argv: readonly string[]) => Promise<{ exitCode: number; stdout: string }>
  isFile: (path: string) => Promise<boolean>
  root: string
}

export type ScopeSession = { cwd: () => Promise<string>; ids: () => Promise<{ sessionId: string; project: string }> }

const MAX_FACT_ROUNDS = 400

async function gitFact(host: FactHost, question: string, dir: string, arg: string): Promise<Fact> {
  const git = (argv: readonly string[]) => host.run(['git', ...argv])
  switch (question) {
    case 'builtins': {
      const { exitCode, stdout } = await git(['--list-cmds=builtins'])
      const names = stdout.split(/\s+/).filter(Boolean)
      return exitCode === 0 && names.length > 0 ? names.join(' ') : null
    }
    case 'top': {
      const { exitCode, stdout } = await git(['-C', dir, 'rev-parse', '--show-toplevel'])
      return exitCode === 0 ? stdout.trim() : ''
    }
    case 'tracked': {
      const { exitCode } = await git(['-C', dir, 'ls-files', '--error-unmatch', '--', arg])
      return exitCode === 0 ? 'yes' : exitCode === 1 ? 'no' : null
    }
    case 'commit': {
      const { exitCode } = await git(['-C', dir, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${arg}^{commit}`])
      return exitCode === 0 ? 'yes' : 'no'
    }
    case 'remotes': {
      const { exitCode, stdout } = await git(['-C', dir, 'for-each-ref', '--format=%(refname)', `refs/remotes/*/${arg}`])
      return exitCode === 0 ? String(stdout.split(/\s+/).filter(Boolean).length) : null
    }
    case 'alias': {
      const { exitCode, stdout } = await git(['-C', dir, 'config', '--get', `alias.${arg}`])
      return exitCode === 1 ? 'none' : exitCode === 0 ? `=${stdout.replace(/\n$/, '')}` : null
    }
    default:
      return null
  }
}

export async function answerFact(host: FactHost, key: string): Promise<Fact> {
  const [kind = '', a = '', b = '', c = ''] = key.split('\t')
  const facts = (argv: readonly string[]) => host.run(['bash', `${host.root}/hooks/lib/scope-facts.sh`, ...argv])
  switch (kind) {
    case 'dir': {
      const { stdout } = await facts(['dir', a])
      const path = stdout.replace(/\n$/, '')
      return path.startsWith('/') ? path : null
    }
    case 'entry': {
      const { stdout } = await facts(['entry', a])
      return stdout.trim() === '' ? null : stdout.trim()
    }
    case 'name': {
      const { stdout } = await facts(['name', a, b])
      const name = stdout.replace(/\n$/, '')
      return name === '' || name.includes('\n') ? null : name
    }
    case 'file': {
      if (!(await host.isFile(a).catch(() => false))) return null
      const { exitCode, stdout } = await host.run(['head', '-c', String(SQL_FILE_CAP), '--', a])
      return exitCode === 0 ? stdout : null
    }
    case 'git':
      return gitFact(host, a, b, c)
    default:
      return null
  }
}

export async function settled<T>(host: FactHost, judge: (get: FactGetter) => T): Promise<T> {
  const answers = new Map<string, Fact>()
  for (let round = 0; round < MAX_FACT_ROUNDS; round++) {
    const step = stepOf(() => judge(getterOf(answers)))
    if ('value' in step) return step.value
    answers.set(step.need, await answerFact(host, step.need))
  }
  throw new Error('workbench guards: too many facts')
}

export async function worktreeRootsOf(host: FactHost, project: Fact, home: string | undefined): Promise<string[]> {
  if (project === null || project === '/' || home === undefined || !home.startsWith('/')) return []
  const { exitCode, stdout } = await host.run(['git', '-C', project, 'worktree', 'list', '--porcelain', '-z'])
  if (exitCode !== 0) return []
  const listed = stdout.split('\0').flatMap(field => (field.startsWith('worktree /') ? [field.slice('worktree '.length)] : []))
  if (listed.length < 2) return []
  const reals = await Promise.all(listed.map(path => answerFact(host, dirKey(path))))
  const base = await answerFact(host, dirKey(`${home}/Developer/worktrees/${project.split('/').at(-1)}`))
  if (base === null || base === '/' || !reals.includes(project)) return []
  return reals.filter((real): real is string => real !== null && real.startsWith(`${base}/`) && !real.slice(base.length + 1).includes('/'))
}

export async function scopeRootsOf(host: FactHost, sessionId: string, projectRoot: string, home?: string): Promise<{ project: Fact; roots: string[]; fields: string[][] }> {
  const { stdout } = await host.run(['bash', `${host.root}/hooks/lib/scope-facts.sh`, 'roots', sessionId])
  const fields = stdout
    .split('\n')
    .map(row => row.split('\t'))
    .filter(([, path]) => path?.startsWith('/'))
  const project = await answerFact(host, dirKey(projectRoot))
  const worktrees = await worktreeRootsOf(host, project, home)
  return { project, roots: [...fields.filter(([kind]) => kind === 'root').map(([, path]) => path as string), ...worktrees], fields }
}

async function contextOf(host: FactHost, home: string | undefined, session: ScopeSession): Promise<ScopeContext> {
  const cwd = await session.cwd()
  const { sessionId, project: projectRoot } = await session.ids()
  const { project, roots, fields } = await scopeRootsOf(host, sessionId, projectRoot, home)
  return {
    cwd,
    home,
    roots: [...new Set([...(project !== null && project !== '/' ? [project] : []), ...roots])],
    tmp: fields.find(([kind]) => kind === 'tmp')?.[1],
    markers: fields.find(([kind]) => kind === 'markers')?.[1],
  }
}

export type ScopeContextOnce = () => Promise<ScopeContext>

export const contextOnce = (host: FactHost, home: string | undefined, session: ScopeSession): ScopeContextOnce => {
  let built: Promise<ScopeContext> | undefined
  return () => (built ??= contextOf(host, home, session))
}

export async function scopeOf(host: FactHost, line: string, parse: ShellParse, home: string | undefined, session: ScopeSession, context = contextOnce(host, home, session)): Promise<ScopeVerdict> {
  if (!needsScope(line, parse)) return { kind: 'none' }
  const bare: ScopeContext = { cwd: await session.cwd(), home, roots: [], tmp: undefined, markers: undefined }
  const quick = stepOf(() => scopeVerdict(line, parse, bare, getterOf(new Map())))
  if ('value' in quick) return quick.value
  const ctx = await context()
  return settled(host, get => scopeVerdict(line, parse, ctx, get))
}

export async function lineInRoots(host: FactHost, line: string, parse: ShellParse, context: ScopeContextOnce): Promise<boolean> {
  const ctx = await context()
  return settled(host, get => lineStaysIn(line, parse, ctx, get))
}
