import type { WorkbenchCallerLane as CallerLane, WorkbenchShellParse as ShellParse, WorkbenchShellStatement as Statement } from '../../types'
import type { FactGetter } from './destructive-scope.ts'
import { GIT_ENV_MOVES, cwdsAfter, gitDirectory, isLinearLine } from './destructive-scope.ts'
import { movesFolder, parseShell } from './shell.ts'

export const LEDGER_FILE = '.claude-workbench/provisioning/ledger.json'
export const MAX_DATABASE = 55
export const HOOKS_OFF = 'core.hooksPath=/dev/null'
export const ROOT_FORM = '~/Developer/worktrees/<project>/<unit>'
export const NAME_FORM = 'wt_<project>_<unit>_testing'
export const LOCK_TRIES = 40
export const LOCK_WAIT_MS = 50
export const PRUNE_AFTER_MS = 10 * 60 * 1000

export type LedgerEntry = {
  project: string
  session: string
  createdAt: number
  unit: string
  worktree: string | null
  branch: string
  database: string
  connection: string
  isDatabaseCreated: boolean
  start?: string
}

export type LedgerRead = { entries: LedgerEntry[] } | { corrupt: string }

export type LedgerCommand =
  | { kind: 'add'; dir: string | undefined; branch: string; path: string; base: string | undefined }
  | { kind: 'remove'; dir: string | undefined; path: string }
  | { kind: 'create'; name: string; connection: string }
  | { kind: 'drop'; name: string; connection: string }
  | { kind: 'branch-delete'; branches: readonly string[] }

export type DeleteFact = { entry: LedgerEntry; tip: string | undefined; tree: 'gone' | 'clean' | 'dirty' }

export type DeleteJudgment = { checks: readonly DeleteFact[]; unplaced: readonly DeleteFact[]; isElsewhere: boolean }

export type DeleteSite = { branches: readonly string[]; dirs: readonly (string | undefined)[] }

export type PlacedEntry = { entry: LedgerEntry; common: string }

type Edit = (entries: readonly LedgerEntry[]) => LedgerEntry[]

export type LedgerPlan = 'pass' | { deny: string } | { before?: Edit; after?: Edit; failed?: Edit; advise?: string; stale: string }

export type LedgerFacts = {
  lane: CallerLane
  home: string | undefined
  project: string
  cwd: string
  session: string
  now: number
  isPathTaken: boolean
  isRealTree: boolean
  database: string | undefined
  names: Readonly<Record<string, string>>
  rootProblem: string | undefined
  start?: string | undefined
  cloneProblem?: string | undefined
  repoMatch?: 'same' | 'other' | 'unread'
  deletes?: DeleteJudgment
  entered?: string | undefined
}

export const LEDGER_RULES =
  `The main session provisions a unit only under ${ROOT_FORM}, where <project> is the name of the session's project folder and <unit> is one folder name. ` +
  `A unit's test database is named ${NAME_FORM}, lowercased, with each run of other characters as one underscore. ` +
  `A name over ${MAX_DATABASE} characters is cut to ${MAX_DATABASE - 9}, then gets an underscore and the first 8 hex digits of the full name's SHA-256. ` +
  "The accepted lines, each alone, run in the project folder or with git -C <project folder>: `git worktree add -b <branch> <path> [<base>]`, `git worktree remove <path>`, " +
  "`createdb <name>` or `psql -c 'CREATE DATABASE \"<name>\"'`, and `psql -c 'DROP DATABASE \"<name>\"'`. " +
  'A database line may also carry -h, -p, -U and -w, and psql -d. A drop must carry the same -h, -p and -U as the create. ' +
  'Create the worktree first: its unit database name is reserved with it. ' +
  'The main session may also add and remove a unit of another local clone, with git -C <absolute clone path> on both lines. The path must be the main checkout of a repository other than the session\'s project, not a linked worktree or a subfolder, and <project> is then the name of that clone\'s folder. A submodule or a clone with a separate git folder counts when the path is its main checkout. ' +
  'The guard reserves no test database for a unit of another clone. ' +
  'A session creates a unit database, removes a unit worktree or drops a unit database only for a unit it recorded itself in the provisioning ledger. Mike cleans up the units of other sessions. ' +
  'Once a unit a session recorded has landed, that session tears it down itself, without asking Mike: it removes the worktree, deletes the branch with git branch -D, then drops the database if it created one. ' +
  'A unit has landed only when its tree is clean and its branch is merged into HEAD, or squash-landed: every file the branch changed matches the tree HEAD has committed, so a squash that waits for its commit has not landed. Never delete a unit branch that has not landed. ' +
  'A review branch never lands. Delete one with git branch -D only when its tree is gone or clean and the branch still points at the commit its add started from, so it holds no commit of its own. ' +
  'The main session deletes a branch with git branch -d or -D, and a sub-agent may not delete a unit branch. For a unit of another clone, the guard checks the delete itself. It finds the repository the delete reaches by its git common folder, however the path is spelled, and judges the newest ledger entry for that branch name in that repository: the unit must be this session\'s, its tree gone or clean, and its branch still at its start. A delete in the session\'s own project is not checked. While the ledger cannot be read, a main-session delete that may reach another repository is refused. ' +
  'The main session may switch into a unit worktree of its own project that it recorded itself, with EnterWorktree and the exact absolute path the add recorded. That switch is for a feature or a pull request the session works on itself, not for a parallel unit or a review worktree of another clone. The guards still treat the project folder as the session\'s project. The switch runs with no permission prompt when the worktree\'s CLAUDE.md and AGENTS.md files, .claude folders, .mcp.json and the files they import match the project checkout, and no folder above the worktree that is not also above the project holds a CLAUDE.md, CLAUDE.local.md, AGENTS.md or .claude. When any compared file can run a command, the worktree\'s HEAD must also hold the same files as the project checkout\'s HEAD, with nothing changed or added in the worktree that git does not ignore. That check does not read uncommitted changes in the project checkout. Otherwise Claude Code asks Mike. Before the session removes that worktree or switches into another, it calls ExitWorktree with action "keep". ' +
  'A sub-agent provisions nothing: it reports the need to its orchestrator. ' +
  'For anything else, stop and ask Mike, who runs the command himself with the ! prefix. ' +
  'Read-only commands still run: git worktree list, psql -c "SELECT ...", mysqladmin status.'

const refusal = (action: string, advice: string): { deny: string } => ({ deny: `Provisioning guard (workbench-core): ${action}. ${advice} ${LEDGER_RULES}` })

const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')

const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

export async function unitDatabaseOf(project: string, unit: string): Promise<string> {
  const full = `wt_${slugOf(baseOf(project))}_${slugOf(unit)}_testing`
  if (full.length <= MAX_DATABASE) return full
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(full)))
  const hex = [...digest.slice(0, 4)].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return `${full.slice(0, MAX_DATABASE - 9)}_${hex}`
}

export const ledgerPathOf = (home: string): string => `${home}/${LEDGER_FILE}`

const isEntry = (value: unknown): value is LedgerEntry => {
  if (typeof value !== 'object' || value === null) return false
  const e = value as Record<string, unknown>
  return (
    typeof e.project === 'string' &&
    typeof e.session === 'string' &&
    typeof e.createdAt === 'number' &&
    typeof e.unit === 'string' &&
    (e.worktree === null || typeof e.worktree === 'string') &&
    typeof e.branch === 'string' &&
    typeof e.database === 'string' &&
    typeof e.connection === 'string' &&
    typeof e.isDatabaseCreated === 'boolean' &&
    (e.start === undefined || typeof e.start === 'string')
  )
}

export function ledgerOf(text: string | undefined): LedgerRead {
  if (text === undefined) return { entries: [] }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { corrupt: 'the file is not valid JSON' }
  }
  const ledger = value as { version?: unknown; entries?: unknown } | null
  if (typeof ledger !== 'object' || ledger === null || ledger.version !== 1 || !Array.isArray(ledger.entries) || !ledger.entries.every(isEntry)) {
    return { corrupt: 'the file does not hold a version 1 ledger of entries' }
  }
  return { entries: ledger.entries }
}

export const ledgerTextOf = (entries: readonly LedgerEntry[]): string => `${JSON.stringify({ version: 1, entries }, null, 2)}\n`

export const corruptRefusal = (path: string, why: string): { deny: string } =>
  refusal(
    `the provisioning ledger at ${path} cannot be read (${why}), so this guard cannot tell what it recorded. Creating and removing a worktree or a database are refused until it reads`,
    'Report this to Mike, who repairs or moves the file.',
  )

export const corruptDeleteRefusal = (path: string, why: string): { deny: string } =>
  refusal(
    `the provisioning ledger at ${path} cannot be read (${why}), and this branch delete may reach a repository other than the session's project, so the guard cannot tell whether it deletes a unit branch of another clone`,
    "Delete nothing outside the project until the ledger reads. A delete in the session's project still runs. Report the ledger to Mike, who repairs or moves the file.",
  )

export const unwrittenRefusal = (path: string): { deny: string } =>
  refusal(`the provisioning ledger at ${path} could not be written, so this line would go unrecorded`, 'Report this to Mike.')

export const lockedRefusal = (path: string): { deny: string } =>
  refusal(
    `another session held the provisioning ledger's lock at ${path}.lock for over ${(LOCK_TRIES * LOCK_WAIT_MS) / 1000} seconds, so this line could not be recorded safely`,
    'Run the line again in a moment. A lock that stays held for over a minute is a crashed holder, and the next try takes it over.',
  )

export const BACKGROUND_REFUSAL = refusal('this provisioning line runs in the background, so the provisioning ledger cannot record how it ended', 'Run it in the foreground.')

export const LEDGER_WRITE_REFUSAL = refusal(
  'this call may write in ~/.claude-workbench/provisioning, where the provisioning ledger and its lock live, and only the guard writes there. A glob or a brace on a ~/.claude-workbench path, or a link to that folder or one above it, counts too, because it can reach the ledger',
  'Read the ledger with the Read tool, or with cat, head, jq or grep alone on the line and a literal path. If an entry looks wrong, report it to Mike instead of changing it.',
)

export const staleNoteOf = (path: string, why: 'locked' | 'failed', stale: string): string =>
  `Provisioning ledger: the line ran, but the ledger at ${path} could not record its result, because ${why === 'locked' ? 'another session held its lock' : 'the file could not be written'}, so its entry is stale. ${stale}.`

const plainStatementOf = (parse: ShellParse): Statement | undefined => {
  const [s] = parse.statements
  if (parse.unknowns.length > 0 || parse.statements.length !== 1 || s === undefined) return undefined
  const isPlain = s.nameAt === 0 && s.isPlaced && s.redirects.length === 0 && s.heredocs.length === 0 && s.escaped.length === 0 && s.depth === 0
  return isPlain && s.words.every(word => !word.includes('$')) ? s : undefined
}

const isOperand = (word: string | undefined): word is string => word !== undefined && word !== '' && !word.startsWith('-')

function gitCommandOf(s: Statement): LedgerCommand | undefined {
  const { args, subcommandAt } = s
  const dir = subcommandAt === 2 && args[0] === '-C' ? args[1] : subcommandAt === 0 ? undefined : null
  if (dir === null) return undefined
  const [sub, ...rest] = args.slice(subcommandAt)
  if (sub === 'worktree' && rest[0] === 'add' && rest[1] === '-b' && (rest.length === 4 || rest.length === 5) && rest.slice(2).every(isOperand)) {
    return { kind: 'add', dir, branch: rest[2] as string, path: rest[3] as string, base: rest[4] }
  }
  if (sub === 'worktree' && rest[0] === 'remove' && rest.length === 2 && isOperand(rest[1])) return { kind: 'remove', dir, path: rest[1] }
  return undefined
}

const CONNECTION: ReadonlySet<string> = new Set(['-h', '-p', '-U', '--host', '--port', '--username'])
const SHORT: Readonly<Record<string, string>> = { '--host': '-h', '--port': '-p', '--username': '-U' }
const SWITCHES: ReadonlySet<string> = new Set(['-w', '--no-password'])
const SQL_CREATE = /^\s*create\s+database\s+("?)([^"\s;]+)\1\s*;?\s*$/i
const SQL_DROP = /^\s*drop\s+database\s+(?:if\s+exists\s+)?("?)([^"\s;]+)\1\s*;?\s*$/i

type Options = { operands: string[]; payloads: string[]; connection: string }

function optionsOf(args: readonly string[], isPsql: boolean): Options | undefined {
  const operands: string[] = []
  const payloads: string[] = []
  const pairs: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    const value = args[i + 1]
    if (isPsql && (arg === '-c' || arg === '--command')) {
      if (value === undefined) return undefined
      payloads.push(value)
      i++
    } else if (CONNECTION.has(arg) || (isPsql && (arg === '-d' || arg === '--dbname'))) {
      if (!isOperand(value)) return undefined
      if (CONNECTION.has(arg)) pairs.push(`${SHORT[arg] ?? arg} ${value}`)
      i++
    } else if (SWITCHES.has(arg) || (isPsql && ['-X', '--no-psqlrc', '-q', '--quiet'].includes(arg))) continue
    else if (arg.startsWith('-')) return undefined
    else operands.push(arg)
  }
  return { operands, payloads, connection: pairs.sort().join(' ') }
}

function databaseCommandOf(s: Statement): LedgerCommand | undefined {
  if (s.name === 'createdb') {
    const options = optionsOf(s.args, false)
    return options?.operands.length === 1 ? { kind: 'create', name: options.operands[0] as string, connection: options.connection } : undefined
  }
  if (s.name !== 'psql') return undefined
  const options = optionsOf(s.args, true)
  if (options === undefined || options.operands.length !== 0 || options.payloads.length !== 1) return undefined
  const create = SQL_CREATE.exec(options.payloads[0] as string)
  if (create) return { kind: 'create', name: create[2] as string, connection: options.connection }
  const drop = SQL_DROP.exec(options.payloads[0] as string)
  return drop ? { kind: 'drop', name: drop[2] as string, connection: options.connection } : undefined
}

const DELETE_CLUSTER = /^-[A-Za-z]*[dD][A-Za-z]*$/

function deletedBranchesOf(s: Statement): string[] {
  if (s.name !== 'git' || s.subcommandAt < 0) return []
  const [sub, ...rest] = s.args.slice(s.subcommandAt)
  const isDelete = rest.some(arg => DELETE_CLUSTER.test(arg) || arg === '--delete')
  if (sub === 'branch' && isDelete) return rest.filter(isOperand)
  if (sub === 'update-ref' && isDelete) return rest.filter(isOperand).slice(0, 1).map(ref => ref.replace(/^refs\/heads\//, ''))
  return []
}

export const branchDeletesOf = (parse: ShellParse): string[] => parse.statements.flatMap(deletedBranchesOf)

const ENV_SETTERS: ReadonlySet<string> = new Set(['export', 'declare', 'typeset'])

const SHELL_TILDE =
  /'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|\\[\s\S]|(?<![^\s;&|()])#[^\n]*|<<<|<<(?<tabbed>-?)[ \t]*(?:'(?<single>[^'\n]*)'|"(?<double>[^"\n]*)"|(?<bare>[^\s;&|<>()'"]+))|(?<lead>^|[\s;&|(])~(?=[\s;&|)/]|$)|\n/g
const PLAIN_HOME = /^\/[A-Za-z0-9._/-]*$/

const isHomeChanged = (parse: ShellParse): boolean => parse.statements.some(s => [...s.assignments, ...s.words].some(word => /^HOME(\+?=|$)/.test(word)))

type Heredoc = { delimiter: string; isTabbed: boolean }

const bodyEndOf = (text: string, from: number, doc: Heredoc): number => {
  for (let at = from; at < text.length; ) {
    const end = text.indexOf('\n', at)
    const row = text.slice(at, end < 0 ? text.length : end)
    if ((doc.isTabbed ? row.replace(/^\t+/, '') : row) === doc.delimiter || end < 0) return end < 0 ? text.length : end + 1
    at = end + 1
  }
  return text.length
}

const homedTextOf = (line: string, home: string): string => {
  const scan = new RegExp(SHELL_TILDE)
  const pending: Heredoc[] = []
  let out = ''
  let from = 0
  for (let match = scan.exec(line); match !== null; match = scan.exec(line)) {
    const { tabbed, single, double, bare, lead } = match.groups ?? {}
    const delimiter = single ?? double ?? bare?.replaceAll('\\', '')
    if (delimiter !== undefined) pending.push({ delimiter, isTabbed: tabbed === '-' })
    const isLineEnd = match[0] === '\n' || lead === '\n'
    if (isLineEnd && pending.length > 0) {
      scan.lastIndex = pending.splice(0).reduce((at, doc) => bodyEndOf(line, at, doc), match.index + 1)
      continue
    }
    if (lead === undefined) continue
    out += `${line.slice(from, match.index)}${lead}${home}`
    from = scan.lastIndex
  }
  return out + line.slice(from)
}

const homedOf = (line: string, parse: ShellParse, home: string | undefined): { line: string; parse: ShellParse } => {
  if (home === undefined || !PLAIN_HOME.test(home) || isHomeChanged(parse)) return { line, parse }
  const homed = homedTextOf(line, home)
  return homed === line ? { line, parse } : { line: homed, parse: parseShell(homed) }
}

export function deleteSitesOf(spelled: string, spelledParse: ShellParse, cwd: string, home: string | undefined, get: FactGetter): DeleteSite[] {
  const { line, parse } = homedOf(spelled, spelledParse, home)
  const isLinear = isLinearLine(line)
  const assigned = parse.statements.flatMap(s => [...s.assignments, ...(ENV_SETTERS.has(s.name) ? s.args : [])])
  const isMoved = parse.unknowns.length > 0 || assigned.some(word => GIT_ENV_MOVES.has(word.split(/\+?=/)[0] as string))
  let cwds: (string | undefined)[] = [cwd]
  const sites: DeleteSite[] = []
  for (const s of parse.statements) {
    if (movesFolder(s)) {
      cwds = cwdsAfter(s, cwds, isLinear, get, undefined)
      continue
    }
    const branches = deletedBranchesOf(s)
    if (branches.length === 0) continue
    const isUnread = isMoved || !s.isPlaced || s.source !== 'line' || s.wrappers.length > 0
    const dirOf = (at: string | undefined): string | undefined => {
      const found = gitDirectory(s.args, at)
      return 'dir' in found ? found.dir : undefined
    }
    const dirs = isUnread ? [undefined] : cwds.map(dirOf)
    sites.push({ branches, dirs: [...new Set(dirs)] })
  }
  return sites
}

export function presentEntriesOf(placed: readonly PlacedEntry[], branch: string, common: string | undefined): LedgerEntry[] {
  const newest = new Map<string, LedgerEntry>()
  for (const { entry, common: at } of placed) {
    if (entry.branch.toLowerCase() !== branch.toLowerCase() || (common !== undefined && at !== common)) continue
    const held = newest.get(at)
    if (held === undefined || entry.createdAt > held.createdAt) newest.set(at, entry)
  }
  return [...newest.values()]
}

export function ledgerCommandOf(parse: ShellParse): LedgerCommand | undefined {
  const s = plainStatementOf(parse)
  const command = s === undefined ? undefined : s.name === 'git' ? gitCommandOf(s) : databaseCommandOf(s)
  if (command !== undefined) return command
  const branches = branchDeletesOf(parse)
  return branches.length === 0 ? undefined : { kind: 'branch-delete', branches }
}

export const isProvisioningLine = (command: LedgerCommand | undefined): boolean => command !== undefined && command.kind !== 'branch-delete'

export function normalPathOf(path: string): string | undefined {
  if (!path.startsWith('/') || /[\s*?[\]{}$`~\\]/.test(path)) return undefined
  const parts = path.split('/').filter(Boolean)
  return parts.some(part => part === '.' || part === '..') ? undefined : `/${parts.join('/')}`
}

const UNIT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export const rootOf = (home: string, project: string): string => `${home.replace(/\/+$/, '')}/Developer/worktrees/${baseOf(project)}`

export function unitOf(path: string, home: string | undefined, project: string): string | undefined {
  const normal = normalPathOf(path)
  if (normal === undefined || home === undefined) return undefined
  const root = `${rootOf(home, project)}/`
  const unit = normal.startsWith(root) ? normal.slice(root.length) : ''
  return UNIT.test(unit) ? unit : undefined
}

const SUBAGENT_ADVICE = 'Report the need to your orchestrator instead.'

export const EXIT_FIRST = 'Call ExitWorktree with action "keep" first,'

const without = (entries: readonly LedgerEntry[], match: (entry: LedgerEntry) => boolean): LedgerEntry[] => entries.filter(entry => !match(entry))
const changing = (entries: readonly LedgerEntry[], match: (entry: LedgerEntry) => boolean, change: Partial<LedgerEntry>): LedgerEntry[] =>
  entries.map(entry => (match(entry) ? { ...entry, ...change } : entry))

export const isCleaned = (entry: LedgerEntry): boolean => entry.worktree === null && !entry.isDatabaseCreated

export const isUnitForm = (entry: LedgerEntry, home: string | undefined, project: string): boolean =>
  entry.project === project && entry.worktree !== null && unitOf(entry.worktree, home, project) === entry.unit

export const isOutsideForm = (entry: LedgerEntry): boolean => entry.database === ''

const gitAtOf = (entry: LedgerEntry): string => `git -C ${entry.project}`
const treeLineOf = (entry: LedgerEntry): string => `${gitAtOf(entry)} worktree remove ${entry.worktree}`
const branchLineOf = (entry: LedgerEntry): string => `${gitAtOf(entry)} branch -D ${entry.branch}`
const databaseLineOf = (entry: LedgerEntry): string => ['psql', entry.connection, `-c 'DROP DATABASE "${entry.database}"'`].filter(Boolean).join(' ')
const treeCleanupOf = (entry: LedgerEntry): string => `! ${treeLineOf(entry)}`
const branchCleanupOf = (entry: LedgerEntry, isAtStart: boolean): string => `! ${gitAtOf(entry)} branch -${isAtStart ? 'D' : 'd'} ${entry.branch}`
const databaseCleanupOf = (entry: LedgerEntry): string => `! ${databaseLineOf(entry)}`

const otherSessionRefusal = (what: string, entry: LedgerEntry, advice: string): { deny: string } =>
  refusal(
    `${what} belongs to a unit that session ${entry.session} recorded in the provisioning ledger, not this session, and a session creates and removes only for the units it recorded itself`,
    advice,
  )

const cleanupAdviceOf = (cleanup: string): string => `Remove nothing. Report it to Mike, who cleans it up himself with the ! prefix: ${cleanup}`

export function placeOf(dir: string | undefined, project: string, cwd: string): string | undefined {
  const place = normalPathOf(dir ?? cwd)
  return place === project ? project : dir === undefined ? undefined : place
}

function deleteRefusalOf({ entry, tip, tree }: DeleteFact, facts: LedgerFacts): { deny: string } | undefined {
  const teardown = `${gitAtOf(entry)} worktree remove ${entry.worktree}`
  if (entry.session !== facts.session) return otherSessionRefusal(`the branch ${entry.branch} in ${entry.project}`, entry, cleanupAdviceOf(branchCleanupOf(entry, tip !== undefined && tip === entry.start)))
  if (entry.worktree !== null && !isUnitForm(entry, facts.home, entry.project)) {
    return refusal(`the provisioning ledger entry for the branch ${entry.branch} names ${entry.worktree}, which is not a unit folder under the worktree root of ${entry.project}`, 'Delete nothing. Report the entry to Mike.')
  }
  if (tree === 'dirty') {
    return refusal(`the unit worktree ${entry.worktree} still holds a change or an untracked file, or its status cannot be read, so deleting ${entry.branch} could lose work`, `Remove the tree first with ${teardown}, which git refuses while the tree holds changes. If it holds work, report it to Mike.`)
  }
  if (entry.start === undefined || tip === undefined) {
    return refusal(`the guard cannot read whether the branch ${entry.branch} in ${entry.project} still points at the commit its add started from`, 'If the branch is already gone, nothing is left to delete. Otherwise delete nothing, and report it to Mike.')
  }
  if (tip !== entry.start) {
    return refusal(`the branch ${entry.branch} in ${entry.project} holds commits of its own: it points at ${tip}, and its add started it at ${entry.start}`, 'Delete nothing. Report the branch to Mike, because those commits may be work.')
  }
  return undefined
}

export function ledgerPlanOf(command: LedgerCommand, facts: LedgerFacts, read: LedgerRead, path: string): LedgerPlan {
  const isMain = facts.lane === 'main'
  if (command.kind === 'branch-delete') {
    if (isMain) {
      const deletes = facts.deletes ?? { checks: [], unplaced: [], isElsewhere: false }
      if ('corrupt' in read) return deletes.isElsewhere ? corruptDeleteRefusal(path, read.corrupt) : 'pass'
      const unplaced = [...new Set(deletes.unplaced.filter(fact => fact.tip !== undefined).map(fact => fact.entry.branch))]
      if (unplaced.length > 0) {
        return refusal(
          `this line deletes ${unplaced.join(', ')}, a branch the provisioning ledger recorded for a unit of another clone, where it still exists, and the guard cannot tell which repository the delete reaches`,
          'Delete it alone on its line, as git -C <absolute clone path> branch -D <branch>, with no variable, wrapper or git directory option.',
        )
      }
      for (const fact of deletes.checks) {
        const denied = deleteRefusalOf(fact, facts)
        if (denied !== undefined) return denied
      }
      return 'pass'
    }
    if ('corrupt' in read) return corruptRefusal(path, read.corrupt)
    const owned = command.branches.filter(branch => read.entries.some(entry => entry.branch === branch))
    return owned.length === 0 ? 'pass' : refusal(`a sub-agent may not delete ${owned.join(', ')}, a unit branch the provisioning ledger recorded`, SUBAGENT_ADVICE)
  }
  if (!isMain) return refusal(`a sub-agent may not ${command.kind === 'add' || command.kind === 'create' ? 'create' : 'remove'} a worktree or a database`, SUBAGENT_ADVICE)
  if ('corrupt' in read) return corruptRefusal(path, read.corrupt)
  const entries = read.entries
  const isProject = (entry: LedgerEntry): boolean => entry.project === facts.project
  if (command.kind === 'add' || command.kind === 'remove') {
    const dir = command.dir ?? facts.cwd
    const owner = placeOf(command.dir, facts.project, facts.cwd)
    if (owner === undefined) {
      return refusal(
        `this git worktree ${command.kind} runs in ${dir}, not in the session's project folder ${facts.project}, and names no other clone by its absolute path`,
        `Run it as git -C ${facts.project} worktree ${command.kind} ..., or as git -C <absolute clone path> worktree ${command.kind} ... for a unit of another clone.`,
      )
    }
    const isOutside = owner !== facts.project
    const root = facts.home === undefined ? ROOT_FORM : rootOf(facts.home, owner)
    const rootName = isOutside ? `the worktree root of the clone ${owner}` : "this project's worktree root"
    if (isOutside && facts.repoMatch !== 'other') {
      return refusal(
        facts.repoMatch === 'same'
          ? `this git worktree ${command.kind} names ${dir}, which is in the session's own repository, so it is no unit of another clone`
          : `the guard cannot read whether ${dir} is in the session's own repository, so it cannot tell whether this is a unit of another clone`,
        `For a unit of this project, run it as git -C ${facts.project} worktree ${command.kind} ...`,
      )
    }
    if (isOutside && command.kind === 'add' && facts.cloneProblem !== undefined) {
      return refusal(facts.cloneProblem, 'Name the main checkout of the clone with git -C: the folder the repository is checked out into, where git rev-parse --show-toplevel prints that same folder and --absolute-git-dir equals --git-common-dir. Do not take the path from git worktree list: for a submodule or a clone with a separate git folder, its first line shows the git folder, not the checkout.')
    }
    if (facts.rootProblem !== undefined) return refusal(facts.rootProblem, 'Point the root link at one of those roots, or ask Mike.')
    if (command.kind === 'add') {
      const unit = unitOf(command.path, facts.home, owner)
      if (unit === undefined || (!isOutside && facts.database === undefined)) return refusal(`${command.path} is not a unit folder directly under ${rootName} ${root}`, 'Pick one new folder under that root.')
      if (isOutside && facts.start === undefined) {
        return refusal(
          `the commit ${command.base ?? 'HEAD'} cannot be read in ${owner}, so the ledger could not later tell whether the branch holds commits of its own`,
          'Fetch the commit into that clone first, or name a base that resolves there.',
        )
      }
      if (!facts.isRealTree) return refusal(`the real path of ${command.path} leaves the worktree root ${root} through a symbolic link`, 'Pick a unit folder whose path holds no link below the root.')
      const worktree = normalPathOf(command.path) as string
      if (facts.isPathTaken) return refusal(`${worktree} already exists, and a tree made by hand may be there`, 'Pick a unit folder that does not exist yet.')
      const database = isOutside ? '' : (facts.database as string)
      const taken = entries.find(entry => !isCleaned(entry) && (entry.worktree === worktree || (database !== '' && entry.database === database)))
      if (taken !== undefined) return refusal(`the provisioning ledger already holds ${taken.worktree === worktree ? worktree : `the database name ${database}`}`, 'Pick another unit folder name.')
      const entry: LedgerEntry = {
        project: owner,
        session: facts.session,
        createdAt: facts.now,
        unit,
        worktree,
        branch: command.branch,
        database,
        connection: '',
        isDatabaseCreated: false,
        ...(facts.start === undefined ? {} : { start: facts.start }),
      }
      const isThis = (other: LedgerEntry): boolean => other.worktree === worktree && other.session === facts.session && other.createdAt === facts.now
      const git = `git -C ${owner}`
      return {
        before: current => [...current, entry],
        failed: current => without(current, isThis),
        advise: isOutside
          ? `Provisioning ledger: recorded the worktree ${worktree} on the branch ${command.branch}, for the clone ${owner}. The main session may dispatch an agent of any type into it, with ${worktree} as the brief's Workdir. Once you are done with it, tear it down yourself, without asking Mike: ${git} worktree remove ${worktree}, then ${git} branch -D ${command.branch}. The guard lets that delete run only while the tree is gone or clean and the branch still points at ${facts.start}, the commit it started from.`
          : `Provisioning ledger: recorded the worktree ${worktree} on the unit branch ${command.branch}. Its unit test database name is ${facts.database}. Create it with createdb ${facts.database} when the unit needs one. Once the unit has landed, tear it down yourself, without asking Mike. If the session switched into it, call ExitWorktree with action "keep" first. Then run git -C ${facts.project} worktree remove ${worktree}, then git -C ${facts.project} branch -D ${command.branch}, then psql -c 'DROP DATABASE "${facts.database}"' with the create's -h, -p and -U, if you created it.`,
        stale: `git failed, so ${worktree} does not exist, yet its entry stays in the ledger. It holds no tree, so the session-start leftover check drops it after ten minutes`,
      }
    }
    const worktree = normalPathOf(command.path)
    const isRecorded = (entry: LedgerEntry): boolean => worktree !== undefined && entry.worktree === worktree && isUnitForm(entry, facts.home, owner)
    const isOwned = (entry: LedgerEntry): boolean => isRecorded(entry) && entry.session === facts.session
    if (!entries.some(isOwned)) {
      const foreign = entries.find(isRecorded)
      return foreign === undefined
        ? refusal(`the provisioning ledger holds no unit worktree ${command.path} for ${isOutside ? `the clone ${owner}` : 'this project'}, so it was not made through the ledger`, 'Leave it in place, and name the exact path and clone the add used if it was.')
        : otherSessionRefusal(`the unit worktree ${worktree}`, foreign, cleanupAdviceOf(treeCleanupOf(foreign)))
    }
    if (!facts.isRealTree) return refusal(`the real path of ${command.path} is no longer the unit folder under ${root}: a symbolic link stands in its place or above it`, 'Leave it in place, and report it to Mike.')
    if (facts.entered !== undefined && facts.entered === worktree) return refusal(`this session is switched into ${worktree}, so removing it would leave the session in a folder that is gone`, `${EXIT_FIRST} which returns the session to ${facts.project}, then run this line again.`)
    return {
      after: current => changing(current, isOwned, { worktree: null }),
      stale: `${command.path} was removed. The entry still names the tree, and the session-start leftover check drops it once nothing of it exists`,
    }
  }
  if (command.name.length > MAX_DATABASE) {
    return refusal(`the database name ${command.name} is ${command.name.length} characters, over the ${MAX_DATABASE}-character limit that leaves room for Laravel's _test_<n> suffix within PostgreSQL's 63 bytes`, 'Use the reserved name the worktree add reported.')
  }
  const isNamed = (entry: LedgerEntry): boolean => isProject(entry) && entry.database === command.name && facts.names[entry.unit] === command.name
  if (command.kind === 'create') {
    const isOpen = (entry: LedgerEntry): boolean => isNamed(entry) && isUnitForm(entry, facts.home, facts.project) && !entry.isDatabaseCreated
    const isReserved = (entry: LedgerEntry): boolean => isOpen(entry) && entry.session === facts.session
    if (!entries.some(isReserved)) {
      const foreign = entries.find(isOpen)
      return foreign === undefined
        ? refusal(`${command.name} is not a unit test database name the provisioning ledger reserved for a worktree of this project`, 'Create the worktree first, then create the name its add reported.')
        : otherSessionRefusal(`the unit database name ${command.name}`, foreign, 'Create nothing. Report it to Mike, who decides what happens to that unit.')
    }
    return {
      after: current => changing(current, isReserved, { isDatabaseCreated: true, connection: command.connection }),
      stale: `${command.name} was created, so the ledger cannot free its drop. Tell Mike, who drops it himself with the ! prefix`,
    }
  }
  const isMade = (entry: LedgerEntry): boolean => isNamed(entry) && entry.isDatabaseCreated
  const isCreated = (entry: LedgerEntry): boolean => isMade(entry) && entry.session === facts.session
  const created = entries.find(isCreated)
  if (created === undefined) {
    const foreign = entries.find(isMade)
    return foreign === undefined
      ? refusal(`the provisioning ledger holds no database ${command.name} created for this project, so it was not made through the ledger`, 'Leave it in place.')
      : otherSessionRefusal(`the unit database ${command.name}`, foreign, cleanupAdviceOf(databaseCleanupOf(foreign)))
  }
  if (created.connection !== command.connection) {
    return refusal(`this drop connects with "${command.connection || 'no -h, -p or -U'}", and the create used "${created.connection || 'no -h, -p or -U'}", so it may reach another server`, 'Drop it with the same -h, -p and -U the create used.')
  }
  return {
    after: current => changing(current, isCreated, { isDatabaseCreated: false }),
    stale: `${command.name} was dropped. The session-start leftover check still lists it, and that line can be ignored`,
  }
}

export type EnterFacts = { lane: CallerLane; home: string | undefined; project: string; session: string; entered: LedgerEntry | undefined }

export function enterPlanOf(path: string, facts: EnterFacts, read: LedgerRead, ledgerPath: string): { deny: string } | { entry: LedgerEntry } {
  if (facts.lane !== 'main') return refusal('a sub-agent may not switch into a worktree', 'Work in the Workdir your brief names, with absolute paths, and report a need to switch to your orchestrator.')
  if ('corrupt' in read) {
    return refusal(
      `the provisioning ledger at ${ledgerPath} cannot be read (${read.corrupt}), so this guard cannot tell whether this session recorded ${path}`,
      'Stay where you are and work there with absolute paths. Report the ledger to Mike, who repairs or moves the file.',
    )
  }
  if (facts.entered !== undefined) {
    return refusal(`this session is already switched into ${facts.entered.worktree}`, `${EXIT_FIRST} which returns the session to ${facts.entered.project}, then call EnterWorktree again.`)
  }
  const worktree = normalPathOf(path)
  if (worktree === undefined) return refusal(`EnterWorktree names ${path}, which is not an absolute path free of ., .., ~, a glob and a variable`, 'Call it again with the exact absolute path the worktree add recorded.')
  const recorded = read.entries.filter(entry => entry.worktree === worktree && isUnitForm(entry, facts.home, entry.project))
  const own = recorded.find(entry => entry.session === facts.session && entry.project === facts.project && !isOutsideForm(entry))
  if (own !== undefined) return { entry: own }
  const clone = recorded.find(entry => entry.project !== facts.project || isOutsideForm(entry))
  if (clone !== undefined) {
    return refusal(
      `${worktree} is a worktree of ${clone.project}, not a unit of this project ${facts.project}, and a session does not switch into a worktree of another clone`,
      `Stay in ${facts.project}, and dispatch an agent with ${worktree} as the brief's Workdir.`,
    )
  }
  const [foreign] = recorded
  if (foreign !== undefined) {
    return refusal(
      `${worktree} belongs to a unit that session ${foreign.session} recorded in the provisioning ledger, not this session, and a session switches only into the worktrees it recorded itself`,
      'Stay where you are. Report it to Mike if you need that worktree.',
    )
  }
  return refusal(
    `the provisioning ledger holds no unit worktree ${worktree} for this project, so it was not made through the ledger`,
    `Make the worktree with git -C ${facts.project} worktree add -b <branch> <path> as below, then call EnterWorktree with that path. Work in a worktree made by hand with absolute paths, without switching into it.`,
  )
}

export const deadEnterRefusal = (entry: LedgerEntry, root: string): { deny: string } =>
  refusal(
    `${entry.worktree} is not a live worktree of ${entry.project}: it is gone, its real path is not the unit folder under ${root}, or git does not read it as a worktree of that repository`,
    `Stay in ${entry.project}. If the tree should be there, report it to Mike.`,
  )

export const enterAdviceOf = (entry: LedgerEntry): string =>
  `Provisioning ledger: this session switched into ${entry.worktree}, the unit ${entry.unit} of ${entry.project}. The guards still treat ${entry.project} as this session's project. ${EXIT_FIRST} before you switch into another worktree or remove this one, then remove it with git -C ${entry.project} worktree remove ${entry.worktree}.`

export const unitBranchesOf = (read: LedgerRead, project: string): string[] | undefined =>
  'corrupt' in read ? undefined : read.entries.filter(entry => entry.project === project).map(entry => entry.branch.toLowerCase())

export function namesUnitBranch(ref: string, branches: readonly string[]): boolean {
  const name = ref.replace(/(?:[~^]\d*)+$/, '').toLowerCase()
  return branches.some(branch => name === branch || name.endsWith(`/${branch}`))
}

export type Leftover = { entry: LedgerEntry; hasTree: boolean; hasBranch: boolean; isAtStart: boolean }

export function leftoverBlockOf(leftovers: readonly Leftover[]): string | undefined {
  if (leftovers.length === 0) return undefined
  const lines = leftovers.map(({ entry, hasTree, hasBranch, isAtStart }) => {
    const parts = [hasTree ? `worktree ${entry.worktree}` : '', hasBranch ? `branch ${entry.branch}` : '', entry.isDatabaseCreated ? `database ${entry.database}` : ''].filter(Boolean)
    const cleanups = [hasTree ? treeCleanupOf(entry) : '', hasBranch ? branchCleanupOf(entry, isAtStart) : '', entry.isDatabaseCreated ? databaseCleanupOf(entry) : ''].filter(Boolean)
    return [
      `- ${parts.join(', ')} (project ${entry.project}, recorded by session ${entry.session} at ${new Date(entry.createdAt).toISOString()}). Mike runs:`,
      ...cleanups.map(line => `  - \`${line}\``),
    ].join('\n')
  })
  return [
    '# Provisioning ledger leftovers',
    '',
    'Other sessions recorded these units, and their trees, branches or databases still exist. Each unit belongs to the session that recorded it, so remove nothing and run none of these commands. Tell Mike about them once in this session, as a plain fact, in one short line for each unit or fewer. Add no offer and no question. Show him the cleanup commands only when he asks for them. He decides when a unit is no longer in use, and cleans it up himself with the ! prefix.',
    '',
    ...lines,
  ].join('\n')
}

export const leftoverCorruptOf = (path: string, why: string): string =>
  `# Provisioning ledger unreadable\n\nThe provisioning ledger at ${path} cannot be read (${why}). Creating and removing a worktree or a database are refused until it reads. Tell Mike, who repairs or moves the file.`

const SAFE_WORD = /^[A-Za-z0-9._:@/-]+$/

const isSafeLine = (entry: LedgerEntry): boolean =>
  [entry.project, entry.branch, ...(entry.worktree === null ? [] : [entry.worktree])].every(word => SAFE_WORD.test(word)) && (entry.connection === '' || entry.connection.split(' ').every(word => SAFE_WORD.test(word)))

export const ownUnitsOf = (entries: readonly LedgerEntry[], home: string | undefined, project: string, session: string, names: Readonly<Record<string, string>>): LedgerEntry[] =>
  entries.filter(
    entry =>
      entry.session === session &&
      entry.project === project &&
      entry.start !== undefined &&
      isSafeLine(entry) &&
      entry.database === names[entry.unit] &&
      (entry.worktree === null || isUnitForm(entry, home, project)),
  )

export type Landed = { entry: LedgerEntry; hasTree: boolean }

export function teardownReasonOf(landed: readonly Landed[], entered?: string): string | undefined {
  if (landed.length === 0) return undefined
  const lines = landed.map(({ entry, hasTree }) => {
    const parts = [hasTree ? `worktree ${entry.worktree}` : '', `branch ${entry.branch}`, entry.isDatabaseCreated ? `database ${entry.database}` : ''].filter(Boolean)
    const cleanups = [hasTree ? treeLineOf(entry) : '', branchLineOf(entry), entry.isDatabaseCreated ? databaseLineOf(entry) : ''].filter(Boolean)
    const exit = hasTree && entry.worktree === entered ? ` This session is switched into that worktree: ${EXIT_FIRST} which returns it to ${entry.project}.` : ''
    return [`- ${parts.join(', ')} (unit ${entry.unit}).${exit} Run:`, ...cleanups.map(line => `  - \`${line}\``)].join('\n')
  })
  return [
    'Provisioning ledger (workbench-core): this session recorded these units, and each one has landed. Each branch is merged into HEAD or squash-landed, with every file it changed matching the tree HEAD has committed, and each tree holds no change. Delete each branch with git branch -D, because git branch -d refuses a squash-landed branch.',
    'Tear each unit down now, without asking Mike. Run each line alone, in the order shown. Then report the teardown in one line.',
    '',
    ...lines,
  ].join('\n')
}
