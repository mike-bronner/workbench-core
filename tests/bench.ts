// The world beneath workbench-core's hooks module for the workbench tests:
// the noun, the toggle, the commands and the status line. The test's hooks
// stand for the engine, so what they answer is the session, the file system,
// the store, the clock and the scripts the module runs.

import { mock } from 'claude-code/testing'
import type { Engine, MockClock, Plugin } from 'claude-code/testing'
import type { On, PromptOrigin } from 'claude-code'

export const SID = '0f3c2a1e-5b7d-4c9e-8a6f-1d2e3f4a5b6c'
export const HOME = '/Users/tester'
export const STATE_DIR = `${HOME}/.claude-workbench/orchestrator-mode`
export const LEGACY = `${STATE_DIR}/${SID}`
export const NOTICES = `${HOME}/.claude-workbench/warmup-notices.md`
export const DAY = 24 * 60 * 60 * 1000
// When the bench's clock starts, and so when the session starts.
export const START = 100 * DAY

// What a script the module runs prints, by the script's file name.
type Script = (argv: readonly string[]) => string

export type Bench = {
  // Each status line drawn, whole. Undefined is a clear.
  lines: (string | undefined)[]
  toasts: string[]
  opened: { id: string; title?: string }[]
  registered: string[]
  files: Map<string, string>
  // Each file's mtime, in ms: a write stamps the clock's time.
  mtimes: Map<string, number>
  // Paths that are symbolic links. A link's target is never in files, so a
  // link here is a dangling one unless the test also puts its path in files.
  links: Set<string>
  // Each write that landed on a symbolic link, and so went wherever it points.
  wroteThrough: string[]
  // Paths that are directories.
  dirs: Set<string>
  // What $.fs.stat reports a path leads to, where that is no regular file:
  // `other` for a FIFO, a socket or a device, `dir` for a folder. A path in
  // `links` too is a symbolic link to such a thing.
  kinds: Map<string, 'dir' | 'other'>
  // Runs after each `rm`, as something racing the module would.
  afterRm?: () => void
  // The module's $.store.
  store: Map<string, unknown>
  // Each command the module ran, argv whole.
  runs: (readonly string[])[]
  scripts: Record<string, Script>
  // Each tool call that reached the engine, and whether the legacy toggle
  // file existed at that moment: what the bash gates beneath would read.
  calls: { tool: string; legacyExists: boolean }[]
  // Each tool call that reached the engine, its input whole.
  inputs: Record<string, unknown>[]
  // The label Mike picks in each AskUserQuestion dialog: every question of the
  // call is answered with it. Undefined dismisses the dialog.
  pick?: string
  // More fields of the dialog's result, such as afkTimeoutMs.
  dialog: Record<string, unknown>
  // The repository `git -C <dir> rev-parse` reads, by directory: HEAD, and
  // what @{push} points at. A directory not here, or a field left out, makes
  // git fail, as outside a repository or with no push target.
  repos: Record<string, { head?: string; pushed?: string; upstream?: string; fullNames?: Record<string, string>; fetchSpec?: string; pullRebase?: string | null; branchRebase?: string | null; remote?: string; branch?: string | null; originHead?: string; originUrl?: string; ghResolved?: string | null; remoteUrls?: string | null; remotesShown?: string; commonDir?: string; pushRemote?: string; refs?: string }>
  tops: Record<string, string>
  trees: Record<string, string | null>
  shown?: string
  permissionBeneath: Record<string, unknown>
  // What each Bash call that reaches the engine does, such as moving a repo's
  // HEAD as a commit would, and whether it reports an error.
  onBash?: (command: string) => { isError?: boolean } | void
  duringBash?: (command: string) => Promise<void>
  // A deny from beneath the module, as a settings rule or a person would give:
  // the reason for a call this refuses, else undefined.
  denyBeneath?: (tool: string) => string | undefined
  errorBeneath?: (tool: string) => boolean
  onTool?: (input: { tool: string } & Record<string, unknown>) => void
  refusalBeneath?: (tool: string) => string | undefined
  replyBeneath?: (tool: string) => string | undefined
  // What $.session.cwd and $.session.root answer (default /repo).
  cwd: string
  root: string
  // A file system and a git the test models (tests/world.ts), asked before
  // the bench's own: undefined passes the call on to the bench.
  run?: (argv: readonly string[], init?: { env?: Readonly<Record<string, string>> }) => { exitCode: number; stdout: string; stderr?: string; isStdoutTruncated?: boolean } | undefined
  stat?: (path: string) => { kind: 'file' | 'dir' | 'other'; isLink: boolean; realPath?: string } | null | undefined
  // What the engine's own permission decision answers to tool.check, beneath
  // the module (default ask, as for a Bash call no rule allows).
  decision: 'allow' | 'ask' | 'deny'
  beneath?: { reason?: string; rule?: string; hook?: string; setting?: string; plugin?: string }
  checkOf?: (command: string) => { decision: 'allow' | 'ask' | 'deny'; reason?: string; rule?: string; hook?: string; setting?: string } | undefined
  clock: MockClock
  tools: { name: string; description: string; mcp: boolean }[] | null
  unlistable: Set<string>
}

export type BenchOptions = {
  env?: Record<string, string>
  store?: Record<string, unknown>
  sessionId?: string
  files?: Record<string, string>
  // When the given files were last written (default: the clock's start).
  mtime?: number
  // Makes every $.store.get reject, as a store that cannot be read.
  storeFails?: boolean
  // Makes $.store.set reject for these keys, as a store that cannot be written.
  storeSetFails?: readonly string[]
}

const NOT_A_REPO = 'fatal: not a git repository (or any of the parent directories): .git\n'
const UNSET_PUSH_KEYS: ReadonlySet<string> = new Set(['push.followTags', 'push.recurseSubmodules', 'submodule.recurse'])

const ran = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

export function bench(on: On, options: BenchOptions = {}): Bench {
  const sessionId = options.sessionId ?? SID
  mock.env(on, options.env ?? { HOME })
  const b: Bench = {
    lines: [],
    toasts: [],
    opened: [],
    registered: [],
    files: new Map(Object.entries(options.files ?? {})),
    mtimes: new Map(Object.keys(options.files ?? {}).map(path => [path, options.mtime ?? START])),
    links: new Set(),
    dirs: new Set(),
    kinds: new Map(),
    wroteThrough: [],
    store: new Map(Object.entries(options.store ?? {})),
    runs: [],
    scripts: {},
    calls: [],
    inputs: [],
    dialog: {},
    repos: {},
    tops: {},
    trees: {},
    permissionBeneath: {},
    cwd: '/repo',
    root: '/repo',
    decision: 'ask',
    clock: mock.clock(on, { now: START }),
    tools: [],
    unlistable: new Set(),
  }
  on('tool.list', () => {
    if (b.tools === null) throw new Error('no tool list')
    return { value: b.tools }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: sessionId }))
  on('session.cwd', () => ({ value: b.cwd }))
  on('session.root', () => ({ value: b.root }))
  const dialogs = new Map<string, string>()
  on('tool.check', ($, e) => {
    if (e.tool_use_id !== undefined) dialogs.set(e.tool_use_id, JSON.stringify([e.tool, e.input]))
    const own = b.checkOf?.(String((e.input as { command?: unknown } | null)?.command))
    return own ?? { decision: b.decision, ...b.beneath }
  })
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('command.register', ($, e) => {
    b.registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('store.get', ($, e) => {
    if (options.storeFails) throw new Error('store unreadable')
    return { value: b.store.get(e.key) }
  })
  on('store.set', ($, e) => {
    if (options.storeSetFails?.includes(e.key)) throw new Error('store unwritable')
    b.store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('fs.exists', ($, e) => ({ value: b.files.has(e.path) }))
  on('fs.read', ($, e) => {
    const text = b.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('fs.write', ($, e) => {
    if (b.links.has(e.path)) {
      b.wroteThrough.push(e.path)
      return { value: undefined }
    }
    if (b.dirs.has(e.path)) throw new Error(`EISDIR: ${e.path}`)
    b.files.set(e.path, e.text)
    b.mtimes.set(e.path, b.clock.now())
    return { value: undefined }
  })
  on('fs.stat', ($, e) => {
    const modeled = b.stat?.(e.path)
    if (modeled === null) throw new Error(`ENOENT: ${e.path}`)
    if (modeled !== undefined) return { value: { ...modeled, size: 0, mtimeMs: 0 } }
    const kind = b.kinds.get(e.path)
    if (kind !== undefined) return { value: { kind, size: 0, mtimeMs: 0, isLink: b.links.has(e.path) } }
    if (!b.files.has(e.path)) throw new Error(`ENOENT: ${e.path}`)
    return { value: { kind: 'file' as const, size: (b.files.get(e.path) ?? '').length, mtimeMs: b.mtimes.get(e.path) ?? 0, isLink: b.links.has(e.path) } }
  })
  on('fs.list', ($, e) => {
    if (b.unlistable.has(e.path)) throw new Error(`EACCES: ${e.path}`)
    const dir = `${e.path.replace(/\/+$/, '')}/`
    const names = new Set([...b.files.keys(), ...b.links, ...b.dirs].filter(path => path.startsWith(dir) && !path.slice(dir.length).includes('/')))
    return {
      value: [...names].map(path => ({
        name: path.slice(dir.length),
        kind: b.links.has(path) ? ('other' as const) : b.dirs.has(path) ? ('dir' as const) : ('file' as const),
        size: 0,
        mtimeMs: b.mtimes.get(path) ?? 0,
        isLink: b.links.has(path),
      })),
    }
  })
  on('process.run', ($, e) => {
    b.runs.push(e.argv)
    const modeled = b.run?.(e.argv, e.init)
    if (modeled !== undefined) return { value: { ...ran(modeled.stdout), exitCode: modeled.exitCode, stderr: modeled.stderr ?? '', isStdoutTruncated: modeled.isStdoutTruncated === true } }
    if (e.argv[0] === 'git' && e.argv[1] === '-C' && e.argv[3] === 'status') {
      const tree = b.trees[e.argv[2] ?? '']
      return { value: tree === null ? { ...ran(''), exitCode: 128 } : ran(tree ?? '') }
    }
    // With no modeled world, the destructive-scope guard's facts say that
    // nothing but the filesystem root exists, and git answers nothing.
    if ((e.argv[1] ?? '').endsWith('/scope-facts.sh')) return { value: ran(e.argv[2] === 'dir' && e.argv[3] === '/' ? '/\n' : e.argv[2] === 'entry' ? 'missing\n' : '') }
    const top = b.tops[e.argv[2] ?? ''] ?? e.argv[2]
    const gitAt = e.argv[0] === 'git' && e.argv[1] === '-C' ? b.repos[top ?? ''] : undefined
    const branchRef = (repo: Bench['repos'][string]) => (repo.branch === null ? undefined : `refs/heads/${repo.branch ?? 'main'}`)
    const verb = e.argv.slice(3).join(' ')
    const answer = (out: string | undefined) => ({ value: out === undefined ? { ...ran(''), exitCode: 1 } : ran(`${out}\n`) })
    if (gitAt !== undefined && verb === 'rev-parse --show-toplevel') return answer(top)
    if (gitAt !== undefined && verb === 'rev-parse --path-format=absolute --git-common-dir') return answer(gitAt.commonDir ?? `${top}/.git`)
    if (gitAt !== undefined && verb === 'config --get remote.origin.url') return answer(gitAt.originUrl)
    if (gitAt !== undefined && verb === 'config --get-regexp ^remote\\..*\\.gh-resolved$') return gitAt.ghResolved === null ? { value: { ...ran(''), exitCode: 128 } } : answer(gitAt.ghResolved)
    if (gitAt !== undefined && verb === 'remote -v') {
      if (gitAt.remoteUrls === null) return { value: { ...ran(''), exitCode: 128 } }
      const configured = gitAt.remoteUrls ?? (gitAt.originUrl === undefined ? '' : `remote.origin.url ${gitAt.originUrl}`)
      const shown = configured.split('\n').flatMap(entry => {
        const match = /^remote\.(\S+)\.url (\S+)$/.exec(entry)
        return match === null ? [] : [`${match[1]}\t${match[2]} (fetch)`, `${match[1]}\t${match[2]} (push)`]
      })
      return { value: ran(gitAt.remotesShown ?? shown.map(entry => `${entry}\n`).join('')) }
    }
    if (gitAt !== undefined && verb === 'config --get-regexp ^remote\\..*\\.url$') {
      if (gitAt.remoteUrls === null) return { value: { ...ran(''), exitCode: 128 } }
      return answer(gitAt.remoteUrls ?? (gitAt.originUrl === undefined ? undefined : `remote.origin.url ${gitAt.originUrl}`))
    }
    if (gitAt !== undefined && verb === 'rev-parse --symbolic-full-name @{upstream}') return answer(gitAt.upstream)
    if (gitAt !== undefined && e.argv[3] === 'rev-parse' && e.argv[4] === '--symbolic-full-name' && e.argv.length === 6) return answer(gitAt.fullNames?.[e.argv[5] ?? ''])
    if (gitAt !== undefined && verb === `remote get-url ${gitAt.remote ?? 'origin'}`) return answer(gitAt.originUrl)
    const urls: [string, string][] =
      gitAt?.remoteUrls === undefined || gitAt.remoteUrls === null
        ? gitAt?.originUrl === undefined
          ? []
          : [['origin', gitAt.originUrl]]
        : gitAt.remoteUrls.split('\n').flatMap(entry => {
            const match = /^remote\.(\S+)\.url (.+)$/.exec(entry)
            return match === null ? [] : [[match[1] as string, match[2] as string] as [string, string]]
          })
    if (gitAt !== undefined && verb === 'remote') return gitAt.remoteUrls === null ? { value: { ...ran(''), exitCode: 128 } } : { value: ran(urls.map(([name]) => `${name}\n`).join('')) }
    if (gitAt !== undefined && e.argv[3] === 'remote' && e.argv[4] === 'get-url' && e.argv.length === 6) return answer(urls.find(([name]) => name === e.argv[5])?.[1])
    if (gitAt !== undefined && e.argv[3] === 'remote' && e.argv[4] === 'get-url' && e.argv[5] === '--push' && e.argv.length === 7) return answer(urls.find(([name]) => name === e.argv[6])?.[1])
    if (gitAt?.pushRemote !== undefined) {
      const short = branchRef(gitAt)?.slice('refs/heads/'.length)
      if (verb === 'symbolic-ref --short -q HEAD') return answer(short)
      if (verb === `for-each-ref --format=%(push:remotename) %(push:remoteref) refs/heads/${short}`) return answer(`${gitAt.pushRemote} refs/heads/${short}`)
      if (verb === 'config --get push.default') return { value: { ...ran(''), exitCode: 1 } }
      if (e.argv[3] === 'remote' && e.argv[4] === 'get-url' && e.argv[5] === '--push' && e.argv[6] === '--all' && e.argv.length === 8) return answer(urls.find(([name]) => name === e.argv[7])?.[1])
    }
    if (gitAt !== undefined && e.argv[3] === 'show-ref' && e.argv[4] === '--verify' && e.argv[5] === '--quiet' && e.argv.length === 7) return { value: { ...ran(''), exitCode: e.argv[6] === branchRef(gitAt) ? 0 : 1 } }
    if (gitAt !== undefined && verb === `config --get-all remote.${gitAt.remote ?? 'origin'}.fetch`) return answer(gitAt.fetchSpec)
    if (gitAt !== undefined && verb === 'config --get pull.rebase') return gitAt.pullRebase === null ? { value: { ...ran(''), exitCode: 128 } } : answer(gitAt.pullRebase)
    if (gitAt !== undefined && verb === `config --get branch.${gitAt.branch ?? 'main'}.rebase`) return gitAt.branchRebase === null ? { value: { ...ran(''), exitCode: 128 } } : answer(gitAt.branchRebase)
    if (gitAt !== undefined && verb === `config --get branch.${gitAt.branch ?? 'main'}.remote`) return answer(gitAt.remote)
    if (gitAt !== undefined && verb === 'for-each-ref --format=%(refname) refs/heads refs/remotes') return answer(gitAt.refs)
    if (gitAt !== undefined && verb === 'symbolic-ref -q HEAD') return answer(branchRef(gitAt))
    if (gitAt !== undefined && verb === 'symbolic-ref -q refs/remotes/origin/HEAD') return answer(gitAt.originHead === undefined ? undefined : `refs/remotes/origin/${gitAt.originHead}`)
    if (gitAt !== undefined && verb === 'worktree list --porcelain') {
      const blocks = Object.entries(b.repos).map(([dir, repo]) => [`worktree ${dir}`, `HEAD ${repo.head ?? '0'}`, branchRef(repo) === undefined ? 'detached' : `branch ${branchRef(repo)}`].join('\n'))
      return answer(blocks.join('\n\n'))
    }
    if (e.argv[0] === 'git' && e.argv[1] === '-C' && e.argv[3] === 'config' && e.argv[4] === '--get' && e.argv.length === 6 && (UNSET_PUSH_KEYS.has(e.argv[5] ?? '') || (e.argv[5] ?? '').startsWith('alias.'))) return { value: { ...ran(''), exitCode: 1 } }
    if (e.argv[0] === 'git' && e.argv[1] === '-C' && verb === 'config --get-regexp ^remote\\..*\\.(mirror|push)$') return { value: { ...ran(''), exitCode: 1 } }
    if (e.argv[0] === 'git' && !(e.argv[1] === '-C' && e.argv[3] === 'rev-parse' && ['HEAD', '@{push}'].includes(e.argv.at(-1) ?? ''))) return { value: { ...ran(''), exitCode: 128, stderr: NOT_A_REPO } }
    if (e.argv[0] === 'rm') {
      b.files.delete(e.argv[e.argv.length - 1] ?? '')
      b.links.delete(e.argv[e.argv.length - 1] ?? '')
      if (e.argv[1] === '-rf') b.dirs.delete(e.argv[e.argv.length - 1] ?? '')
      b.afterRm?.()
      return { value: ran('') }
    }
    if (e.argv[0] === 'git' && e.argv[1] === '-C' && e.argv[3] === 'rev-parse') {
      const repo = b.repos[e.argv[2] ?? '']
      const value = e.argv[e.argv.length - 1] === 'HEAD' ? repo?.head : repo?.pushed
      return { value: value === undefined ? { ...ran(''), exitCode: 1 } : ran(`${value}\n`) }
    }
    const name = (e.argv[1] ?? '').split('/').pop() ?? ''
    const script = b.scripts[name]
    if (script === undefined) throw new Error(`no script ${name}`)
    return { value: ran(script(e.argv)) }
  })
  on('state.set', ($, e, next) => {
    if (e.plugin === 'workbench-core' && e.key === 'statusLine') b.lines.push(e.value ?? undefined)
    return next(e)
  })
  on('ui.toast', ($, e) => {
    b.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.open', ($, e) => {
    b.opened.push({ id: e.id, title: e.title })
    return { value: { isPlaced: true } }
  })
  on('tool.call', async ($, e) => {
    dialogs.delete(e.tool_use_id)
    // What the gates' `[ -f ] && [ ! -L ]` reads: a regular file, no link.
    b.calls.push({ tool: e.tool, legacyExists: b.files.has(LEGACY) && !b.links.has(LEGACY) })
    b.inputs.push({ ...e })
    if (e.tool === 'AskUserQuestion') {
      if (b.pick === undefined) throw new Error('dismissed')
      const pick = b.pick
      const answers = Object.fromEntries(e.questions.map(question => [question.question, pick]))
      return { result: { questions: e.questions, answers, ...b.dialog } as never }
    }
    const denied = b.denyBeneath?.(e.tool)
    if (denied !== undefined) return { deny: denied }
    if (e.tool === 'Bash') await b.duringBash?.(e.command)
    if (e.tool === 'Bash' && b.onBash?.(e.command)?.isError) return { isError: true, result: 'exit 1', text: 'exit 1' }
    if (b.errorBeneath?.(e.tool)) return { isError: true, result: 'failed', text: 'failed' }
    const refused = b.refusalBeneath?.(e.tool)
    if (refused !== undefined) return { isError: true, result: refused, text: refused }
    if (e.tool !== 'Bash') b.onTool?.(e as { tool: string } & Record<string, unknown>)
    const reply = b.replyBeneath?.(e.tool)
    if (reply !== undefined) return { result: reply as never, text: reply }
    return { result: {} as never }
  })
  // No message holds a call here, so the question rule lets every
  // AskUserQuestion through: tests/question-rule.test.ts covers the rule.
  on('session.messages', () => {
    if (b.shown === undefined) return { value: [] } as never
    const call = { type: 'tool_use', id: b.store.get('tool_use_id'), name: 'Bash', input: {} }
    return { value: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }, { role: 'assistant', content: [{ type: 'text', text: b.shown }, call] }] } as never
  })
  on('classic.PermissionRequest', ($, e) => {
    const id = [...dialogs].find(([, call]) => call === JSON.stringify([e.tool_name, e.tool_input]))?.[0]
    const isDialog = id !== undefined && dialogs.delete(id)
    const beneath = b.permissionBeneath as { decision?: unknown }
    return (isDialog && beneath.decision === undefined ? { ...beneath, decision: { behavior: 'allow' } } : beneath) as never
  })
  return b
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const asks = (name: string): RegExp => new RegExp(`^This ${escaped(name)} was refused: Mike has not approved it\\. Ask him through AskUserQuestion, with this question alone in its call\\. `)

export const exactly = (text: string): RegExp => new RegExp(`^${escaped(text)}$`)

export const ASKS = {
  push: asks('git push'),
  merge: asks('merge into the default branch'),
  release: asks('release'),
  rewrite: asks('history rewrite'),
  reset: asks('branch reset'),
  tracking: asks('remote-tracking ref update'),
  alias: asks('gh alias set'),
  api: asks('GitHub API write to the default branch'),
}

// The last line drawn.
export const lastLine = (b: Bench): string | undefined => b.lines[b.lines.length - 1]

export const start = (isInteractive = true) => ({ cwd: '/repo', surface: isInteractive ? ('terminal' as const) : null, isInteractive })

export const PERSON: PromptOrigin = { kind: 'composer' }

// One run of `/<command> <args>`, as the engine raises it.
export const run = (command: string, args = '', origin: PromptOrigin = PERSON) => ({
  command,
  args,
  origin,
  presentation: { isFullscreen: false, columns: 80 },
})

export const turn = (answer: string, agentId?: string) => ({
  answer,
  durationMs: 1,
  isAborted: false,
  turnId: 't',
  reason: 'answer' as const,
  agentId,
})

// A plugin of another vendor, below this one, that calls $.workbench the way
// workbench-dev-team will, and hands each answer to the test through the
// store: an inline plugin runs in an environment of its own.
export function caller(calls: (on: On) => void): Plugin {
  return { name: 'dev-team-stand-in', tier: 'builtin', register: calls }
}

// The workbench pane as `surface` draws it: the module's ui.render hook on the
// pane /memory-status and /notices open. Undefined when the drawing holds no
// Markdown element showing `text`.
export async function paneShows($: Engine, surface: 'terminal' | 'desktop', text: string): Promise<boolean> {
  const drawn = await $.ui.mount({
    plugin: 'workbench-core',
    surface,
    component: 'Pane',
    requestId: 'workbench-core',
    props: { title: 'pane', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: {} } as never,
  })
  const isShown = (await drawn.find({ type: 'Markdown', text })) !== undefined
  await drawn.unmount()
  return isShown
}

export async function bandShows($: Engine, text: string, hasSurvey = false): Promise<boolean> {
  const drawn = await $.ui.mount({
    plugin: 'workbench-core',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey, isWorking: false, maxRows: 10, bodyColumns: 75, scroll: {}, view: {} } as never,
  })
  const isShown = (await drawn.find({ type: 'Text', text })) !== undefined
  await drawn.unmount()
  return isShown
}
