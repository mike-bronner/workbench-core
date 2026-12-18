// The outbound prose guard's checks, as pure functions: a port of
// hooks/lib/prose-check.py, retired with its bash guard. It reads prose that leaves this machine
// (a gh body, title or comment, or a board or GitHub MCP argument) and returns one finding per broken rule
// of the Clear output style, each saying how to fix the prose. It reads what a
// body says, never which tool sent it.
//
//   em-dash       no em dash in prose (rule 8)
//   semicolon     no semicolon in prose (rule 8)
//   file-pointer  no path to a plan, a scratchpad file, or a vault note, which
//                 the reader cannot open (rule 11)
//
// The README section "Outbound prose guard" states what each check skips and
// why. Pure functions only: the engine follows `$` into no imported function.

import type { WorkbenchShellParse as ShellParse, WorkbenchShellStatement as Statement } from '../../types'
import { isLiteralAt } from './shell'

const BOT_REGION = /<!--[^>]*auto-generated comment[\s\S]*?-->[\s\S]*?<!--[^>]*end of auto-generated comment[^>]*-->/gi
const FENCED = /^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[ \t]*$/gm
const HTML_COMMENT = /<!--[\s\S]*?-->/g
const INLINE_CODE = /`[^`\n]*`/g
const MD_LINK = /\[([^\]]*)\]\([^)]*\)/g
const CHECKLIST = /^\s*[-*+]\s*\[[ xX]\]/
const URL = /\bhttps?:\/\/\S+/gi

// The first character of a path component after the root.
const NEXT = `[^\\s/\`'")\\]>.,;:!?]`
const W = '[\\p{L}\\p{N}_]'
export const DEFAULT_VAULT = 'Documents/Claude/Memory'
const PLAN_FAMILY = `\\.claude/plans/${NEXT}`
const SCRATCH_FAMILIES = [`(?:Developer/|(?<![\\p{L}\\p{N}_./-]))scratchpad/${NEXT}`, `/tmp/claude-[^\\s/]*/${NEXT}`]
const WRITE_COMMANDS: ReadonlySet<string> = new Set(['mktemp', 'mkdir', 'touch', 'tee', 'cp', 'mv', 'ln', 'cd', 'ls'])
const SHELL_NAMES: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh'])
const VAULT_PROSE = new RegExp(`\\bvault(?:[ -]notes?(?:\\s+(?:at|in|under))?\\s*:?|\\s+(?:at|under)|\\s*:)\\s*[\`'"(]*((?:${W}|[.-])+)/${NEXT}`, 'giu')
export const KNOWN_VAULT_FOLDERS: ReadonlySet<string> = new Set(['decisions', 'dev-team', 'feedback', 'identity', 'insights', 'learnings', 'sessions', 'topics'])

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const families = (list: readonly string[]): RegExp => new RegExp(list.map(f => `(?:${f})`).join('|'), 'iu')
const words = (text: string): string[] => text.split(/\s+/).filter(Boolean)

// Where the vault lives, as the two roots a pointer may name below home.
export type VaultView = { root?: string; home?: string; folders?: ReadonlySet<string> }

function vaultFamilies(vault: VaultView): string[] {
  const roots = new Set([DEFAULT_VAULT])
  let root = vault.root?.replace(/\/+$/, '').replace(/\/{2,}/g, '/')
  if (root !== undefined && vault.home !== undefined && root.startsWith(`${vault.home}/`)) root = root.slice(vault.home.length + 1)
  const trimmed = root?.replace(/^\/+|\/+$/g, '')
  if (trimmed) roots.add(trimmed)
  return [...roots].sort().map(r => `${escape(r)}/${NEXT}`)
}

// Whether an inline-code span is a command that creates or writes the place
// it names, so the reader can act on it.
function isCommandSpan(code: string, vault: VaultView): boolean {
  const parts = words(code)
  const scratch = families(SCRATCH_FAMILIES)
  const [head = '', second = ''] = parts
  if (parts.length < 2) return false
  if (SHELL_NAMES.has(head)) {
    const script = parts.slice(1).find(w => !w.startsWith('-'))
    if (script === undefined || scratch.test(script)) return false
  } else if (head === 'git') {
    if (second !== '-C') return false
  } else if (!WRITE_COMMANDS.has(head)) return false
  if (families([PLAN_FAMILY, ...vaultFamilies(vault)]).test(code)) return false
  return !parts.some(w => scratch.test(w) && /\.(md|markdown)$/i.test(w.replace(/^["'),;:.]+|["'),;:.]+$/g, '')))
}

const excerpt = (text: string, width = 90): string => {
  const flat = words(text).join(' ')
  return [...flat].length <= width ? flat : `${[...flat].slice(0, width - 1).join('')}…`
}

export const unseen = (text: string): string => text.replace(BOT_REGION, '').replace(FENCED, '').replace(HTML_COMMENT, '')

function charFindings(text: string): string[] {
  const lines = unseen(text).replace(INLINE_CODE, 'code').replace(MD_LINK, '$1').split('\n').filter(l => !CHECKLIST.test(l))
  const rules: [string, string, string][] = [
    ['em-dash', '—', 'Use a colon, a parenthesis, or a full stop.'],
    ['semicolon', ';', 'A semicolon means you have two sentences. Split it.'],
  ]
  return rules.flatMap(([kind, char, fix]) => {
    const hits = lines.filter(l => l.includes(char))
    return hits.length === 0 ? [] : [`${kind}: ${hits.length} line(s) contain ${char} (rule 8). ${fix}\n    first: ${excerpt(hits[0] as string)}`]
  })
}

function pointerFindings(text: string, vault: VaultView): string[] {
  const lines = unseen(text)
    .replace(INLINE_CODE, span => (isCommandSpan(span.slice(1, -1), vault) ? 'code' : span))
    .replace(URL, 'url')
    .split('\n')
  const pattern = families([PLAN_FAMILY, ...SCRATCH_FAMILIES, ...vaultFamilies(vault)])
  const folders = vault.folders !== undefined && vault.folders.size > 0 ? vault.folders : KNOWN_VAULT_FOLDERS
  const hits = lines.filter(l => pattern.test(l) || [...l.matchAll(VAULT_PROSE)].some(m => folders.has((m[1] ?? '').toLowerCase())))
  return hits.length === 0
    ? []
    : [
        `file-pointer: ${hits.length} line(s) point at a plan, scratchpad, or vault file the reader cannot open (rule 11). ` +
          'Restate the substance in the body itself. A path may stay only as a location the reader acts on, such as a file the change edits.' +
          `\n    first: ${excerpt(hits[0] as string)}`,
      ]
}

// Every rule the prose breaks, each with how to fix it. Empty when it is clean.
export const proseFindings = (text: string, vault: VaultView = {}): string[] => [...charFindings(text), ...pointerFindings(text, vault)]

// The refusal the model reads as its revision brief.
export const proseRefusal = (findings: readonly string[]): string =>
  [
    'Outbound prose guard (workbench-core): this text breaks the Clear standard, and other people read it.',
    '',
    ...findings,
    '',
    'Rewrite the body, then send it again. The rules are in your output style: the ask or verdict and its one reason first, in plain words, with detail left for a follow-up.',
    'Re-read the WHOLE document after editing. Length is a property of the finished text, not of the paragraph you just appended.',
  ].join('\n')

// ─── where the body comes from ───────────────────────────────────────────────

// The MCP tools that carry prose, by the end of their name: the board's, and
// the GitHub MCP server's comments, issues, pull requests, reviews and merge
// messages.
export const PROSE_TOOL_SUFFIXES = [
  'add_comment',
  'submit_review',
  'create_issue',
  'set_acceptance_criteria',
  'add_issue_comment',
  'update_issue',
  'create_pull_request',
  'update_pull_request',
  'merge_pull_request',
  'pull_request_review',
  'review_comment',
  'pending_review',
  'issue_write',
  'pull_request_review_write',
  'add_reply_to_pull_request_comment',
]
export const isProseTool = (tool: string): boolean => tool.startsWith('mcp__') && PROSE_TOOL_SUFFIXES.some(s => tool.endsWith(s))

// Identifiers, not prose. Every other string argument of an MCP call is read,
// at any depth. A review comment's `path` names the file it is on.
const SKIP_KEYS: ReadonlySet<string> = new Set(['id', 'item_id', 'issue_id', 'pr_id', 'node_id', 'url', 'html_url', 'owner', 'repo', 'repository', 'number', 'sha', 'ref', 'branch', 'state', 'status', 'slug', 'event', 'login', 'assignee', 'path'])

// Every string an MCP call carries, nested objects and arrays included: an
// array's items count under the array's key, so the comments of a review are
// read under `comments`, each by its own keys.
export function mcpBody(input: Record<string, unknown>): string {
  const out: string[] = []
  const walk = (value: unknown, key: string): void => {
    if (SKIP_KEYS.has(key.toLowerCase())) return
    if (typeof value === 'string') {
      if (value.trim() !== '') out.push(value)
    } else if (Array.isArray(value)) value.forEach(item => walk(item, key))
    else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k)
  }
  for (const [key, value] of Object.entries(input)) walk(value, key)
  return out.join('\n\n')
}

// One piece of a body: text from the command, or a file the guard must read.
// A JSON file is a `gh api --input`, whose prose is its body and title keys.
// A query file is a graphql `-F query=@file`, which is prose only when it
// holds a mutation. A variable is a graphql variable whose query is such a
// file: it is prose only when that file holds a mutation.
export type BodyPart = ({ text: string } | { file: string; isJson: boolean; isQuery?: boolean }) & { isVariable?: boolean }

// The bodies a Bash line posts, or `unread` when a prose command's body
// cannot be read from the text: a substitution or an unknown in the line, or
// standard input that is not a heredoc or a here-string in the line.
export type BodyReading = { parts: BodyPart[] } | { unread: string }

const PROSE_COMMANDS: ReadonlySet<string> = new Set([
  'pr create',
  'pr edit',
  'pr comment',
  'pr review',
  'pr merge',
  'pr close',
  'pr reopen',
  'issue create',
  'issue edit',
  'issue comment',
  'issue close',
  'issue reopen',
  'release create',
  'release edit',
])
const INLINE_FLAGS: ReadonlySet<string> = new Set(['--body', '-b', '--notes', '-n', '--message', '-m'])
// The prose flags one command adds to those above. They are its own: `-c` on
// `pr review` is the comment review type, which takes no value, and `-t` on
// `pr merge` is the commit subject.
const TITLE = ['--title', '-t']
const COMMENT = ['--comment', '-c']
const COMMAND_FLAGS: Readonly<Record<string, readonly string[]>> = {
  'pr create': TITLE,
  'pr edit': TITLE,
  'issue create': TITLE,
  'issue edit': TITLE,
  'release create': TITLE,
  'release edit': TITLE,
  'pr merge': ['--subject', '-t'],
  'pr close': COMMENT,
  'pr reopen': COMMENT,
  'issue close': COMMENT,
  'issue reopen': COMMENT,
}
// The flags above that one command uses for a switch with no value, so the
// word after them is not a body: `-m` on `pr merge` is --merge.
const NO_VALUE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  'pr merge': ['-m'],
}
const FILE_FLAGS: ReadonlySet<string> = new Set(['--body-file', '-F', '--notes-file'])
const API_FIELD_FLAGS: ReadonlySet<string> = new Set(['-f', '--raw-field', '-F', '--field'])
const API_PROSE_KEYS: ReadonlySet<string> = new Set(['body', 'title'])

const base = (word: string): string => (word.split('/').pop() ?? '').toLowerCase()
const SUBSTITUTED = '$_'
const SHORT_INLINE = ['-b', '-n', '-m']
const MOVERS: ReadonlySet<string> = new Set(['cd', 'pushd', 'popd'])

// What the shell may expand in a word: a `$`. A live backtick or `$(...)` in a word
// becomes the parse's substitution mark, which holds a `$` too, so a backtick
// left in a word is literal.
const WORD_EXPANDS = /\$/

// What the shell may expand in an unquoted heredoc body, which the parse keeps
// as raw text: a `$` or a backtick.
const BODY_EXPANDS = /[$`]/

// The standard input a statement reads from its own text, and what in it the
// shell expands: a here-string is a word, an unquoted heredoc a raw body, and
// a quoted heredoc is free text.
export type Stdin = { text: string; expands?: RegExp }

// The last heredoc or here-string, as in bash. Undefined when it reads none.
export function stdinOf(st: Statement): Stdin | undefined {
  let stdin: Stdin | undefined
  let heredoc = 0
  for (const r of st.redirects) {
    if (!r.isReal) continue
    if (r.op === '<<<') stdin = { text: r.target, expands: WORD_EXPANDS }
    else if (r.op === '<<' || r.op === '<<-') {
      const d = st.heredocs[heredoc++]
      stdin = d === undefined ? undefined : { text: d.body, ...(d.isQuoted ? {} : { expands: BODY_EXPANDS }) }
    } else if (r.op === '<' || r.op === '<>') stdin = undefined
  }
  return stdin
}

// A body or title word, or a body-file path, read from the command line.
const fromWord = (part: BodyPart): BodyPart | string => {
  const word = 'text' in part ? part.text : part.file
  return word.includes(SUBSTITUTED) ? UNREAD_BODY : WORD_EXPANDS.test(word) ? EXPANDED_BODY : part
}

// A body read from standard input.
const fromStdin = (stdin: Stdin | undefined): BodyPart | string =>
  stdin === undefined ? UNREAD_BODY : stdin.expands?.test(stdin.text) === true ? EXPANDED_BODY : { text: stdin.text }

// The prose command the words after `gh` name (`pr create`), or `api`, read
// two ways: past the global options as the reader places them, and as the
// first two words that are not options, which is how the bash guard read them.
export function proseCommandOf(args: readonly string[], subAt: number): string | undefined {
  const crude = args.filter(a => !a.startsWith('-')).slice(0, 2)
  const placed = subAt >= 0 ? [args[subAt] ?? '', args.slice(subAt + 1).find(a => !a.startsWith('-')) ?? ''] : []
  for (const verbs of [placed, crude]) {
    if (verbs[0]?.toLowerCase() === 'api') return 'api'
    const command = verbs.map(v => v.toLowerCase()).join(' ')
    if (verbs.length === 2 && PROSE_COMMANDS.has(command)) return command
  }
  return undefined
}

export const UNREAD_BODY =
  'Outbound prose guard (workbench-core): this gh call posts a body the guard cannot read from the command, so it is refused. ' +
  "Pass the body as literal text in single quotes, or as a quoted heredoc: --body-file - <<'EOF' ... EOF. " +
  'A body from a command substitution, a variable, a pipe or a redirect cannot be checked. ' +
  'Nor can a gh call in a heredoc fed to a shell (bash <<EOF): run the gh command directly, with its body in a quoted heredoc or a file.'

export const EXPANDED_BODY =
  'Outbound prose guard (workbench-core): this gh body or body-file name holds a $ the shell may expand, or a heredoc body without quotes holds a $ or a backtick, so the guard cannot read what gets posted, and it is refused. ' +
  "A body that needs a literal $ goes in a quoted heredoc (--body-file - <<'EOF' ... EOF) or in a file the command names. " +
  'A $ in single quotes on the command line is refused too. ' +
  'The one exception is a gh api graphql query in single quotes: its $ variables pass, unless it holds a backtick or $(.'

export const MOVED_BODY =
  'Outbound prose guard (workbench-core): this line changes directory before the gh call, so the guard cannot tell which relative body file gets posted, and it is refused. ' +
  'Name the body file by its absolute path, or pass the body in a quoted heredoc.'

// The parts of a `gh api` call. A graphql call's other fields are its
// variables, which carry a mutation's prose under any name: they are read when
// the query is a mutation, left out when it is not, and kept as variables when
// the query is a file the caller has yet to read.
function apiParts(args: readonly string[], stdin: Stdin | undefined, isLiteral: (at: number) => boolean): BodyPart[] | string {
  const parts: BodyPart[] = []
  const variables: (BodyPart | string)[] = []
  let isGraphql = false
  let isMutation: boolean | undefined
  let method = ''
  for (let i = 0; i < args.length; ) {
    const token = args[i] as string
    const following = args[i + 1]
    let name: string
    let value: string | undefined
    let step = 2
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      ;[name, value, step] = eq >= 0 ? [token.slice(0, eq), token.slice(eq + 1), 1] : [token, following, 2]
    } else if (['-f', '-F', '-X'].includes(token.slice(0, 2)) && token.length > 2) {
      ;[name, value, step] = [token.slice(0, 2), token.slice(2), 1]
    } else [name, value] = [token, following]
    let part: BodyPart | string | undefined
    if (name === '-X' || name === '--method') method = (value ?? '').toUpperCase()
    else if (API_FIELD_FLAGS.has(name) && value !== undefined) {
      const eq = value.indexOf('=')
      const key = eq >= 0 ? value.slice(0, eq) : value
      const field = eq >= 0 ? value.slice(eq + 1) : ''
      const leaf = key.match(/[A-Za-z_]+/g)?.pop() ?? ''
      const isTyped = name === '-F' || name === '--field'
      // A typed field's file or standard input is read before the mutation
      // test, as the bash guard read it.
      const mutates = (text: string): boolean => text.trimStart().startsWith('mutation')
      const isQuery = leaf === 'query'
      const isProse = API_PROSE_KEYS.has(leaf)
      if ((isProse || isQuery) && isTyped && field === '@-') {
        part = fromStdin(stdin)
        if (isQuery && typeof part !== 'string' && 'text' in part) {
          isMutation = mutates(part.text)
          if (!isMutation) part = undefined
        }
      } else if ((isProse || isQuery) && isTyped && field.startsWith('@')) part = fromWord({ file: field.slice(1), isJson: false, ...(isProse ? {} : { isQuery: true }) })
      else if (isQuery) {
        isMutation = mutates(field)
        if (isMutation) part = isLiteral(step === 1 ? i : i + 1) && !/`|\$\(/.test(field) ? { text: field } : fromWord({ text: field })
      } else if (isProse) part = fromWord({ text: field })
      else if (!SKIP_KEYS.has(leaf.toLowerCase()))
        variables.push(isTyped && field === '@-' ? fromStdin(stdin) : isTyped && field.startsWith('@') ? fromWord({ file: field.slice(1), isJson: false }) : fromWord({ text: field }))
    } else if (name === '--input' && value !== undefined) {
      if (value !== '-') part = fromWord({ file: value, isJson: true })
      else {
        part = fromStdin(stdin)
        if (typeof part !== 'string' && 'text' in part) part = { text: proseOfJson(part.text) }
      }
    } else {
      if (token.toLowerCase() === 'graphql') isGraphql = true
      step = 1
    }
    if (typeof part === 'string') return part
    if (part !== undefined) parts.push(part)
    i += step
  }
  if (method === 'GET') return []
  if (!isGraphql || isMutation === false) return parts
  for (const variable of variables) {
    if (typeof variable === 'string') return variable
    parts.push(isMutation === true ? variable : { ...variable, isVariable: true })
  }
  return parts
}

// Every string under a body or title key, at any depth of a JSON text. Text
// that is not JSON is refused by the caller, as the guard cannot read it.
export function proseOfJson(text: string): string {
  const out: string[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk)
    else if (node !== null && typeof node === 'object')
      for (const [key, value] of Object.entries(node)) {
        if (API_PROSE_KEYS.has(key) && typeof value === 'string') out.push(value)
        else walk(value)
      }
  }
  walk(JSON.parse(text))
  return out.join('\n\n')
}

function ghParts(args: readonly string[], subAt: number, stdin: Stdin | undefined, isLiteral: (at: number) => boolean): BodyPart[] | string | undefined {
  const kind = proseCommandOf(args, subAt)
  if (kind === undefined) return undefined
  if (kind === 'api') {
    const at = args.findIndex(a => a.toLowerCase() === 'api')
    try {
      return apiParts(args.slice(at + 1), stdin, k => isLiteral(at + 1 + k))
    } catch {
      return UNREAD_BODY
    }
  }
  const extra = COMMAND_FLAGS[kind] ?? []
  const bare = NO_VALUE_FLAGS[kind] ?? []
  const inline: ReadonlySet<string> = new Set([...INLINE_FLAGS, ...extra].filter(flag => !bare.includes(flag)))
  const shortInline = [...SHORT_INLINE, ...extra.filter(flag => !flag.startsWith('--'))].filter(flag => !bare.includes(flag))
  return flagParts(args, inline, shortInline, stdin)
}

export function flagParts(args: readonly string[], inline: ReadonlySet<string>, shortInline: readonly string[], stdin: Stdin | undefined): BodyPart[] | string {
  const parts: BodyPart[] = []
  const fileOrStdin = (val: string): BodyPart | string => (val === '-' ? fromStdin(stdin) : fromWord({ file: val, isJson: false }))
  for (let i = 0; i < args.length; i++) {
    const token = args[i] as string
    const value = args[i + 1] ?? ''
    let part: BodyPart | string | undefined
    if (inline.has(token) && value !== '') part = fromWord({ text: value })
    else if (FILE_FLAGS.has(token) && value !== '') part = fileOrStdin(value)
    else if (token.includes('=') && (inline.has(token.split('=')[0] as string) || FILE_FLAGS.has(token.split('=')[0] as string))) {
      const [flag = '', ...rest] = token.split('=')
      const val = rest.join('=')
      if (inline.has(flag)) part = fromWord({ text: val })
      else if (val !== '') part = fileOrStdin(val)
    } else if (!token.startsWith('--') && token.length > 2 && shortInline.includes(token.slice(0, 2))) part = fromWord({ text: token.slice(2) })
    else if (!token.startsWith('--') && token.length > 2 && token.startsWith('-F')) part = fileOrStdin(token.slice(2))
    if (typeof part === 'string') return part
    if (part !== undefined) parts.push(part)
  }
  return parts
}

// The bodies a Bash line posts through gh. A gh word anywhere in a statement
// counts, as the bash guard read it: a retry that merged two lines puts the
// call after the first.
// A gh call nested in a line that feeds a heredoc to a shell is refused
// unread, quoted heredoc or not: an unquoted one is expanded by the outer
// shell before the inner shell reads it, so the parse sees other text than
// what gets posted.
export function bashBodies(parse: ShellParse): BodyReading {
  const parts: BodyPart[] = []
  let isProse = false
  let hasMoved = false
  const feedsShell = parse.statements.some(st => st.heredocs.some(doc => doc.feedsShell))
  for (const st of parse.statements) {
    if (MOVERS.has(st.name)) hasMoved = true
    const at = st.name === 'gh' ? st.nameAt : st.words.findIndex(w => base(w) === 'gh')
    if (at < 0) continue
    const args = st.name === 'gh' ? st.args : st.words.slice(at + 1)
    const found = ghParts(args, st.name === 'gh' ? st.subcommandAt : -1, stdinOf(st), k => isLiteralAt(st, at + 1 + k))
    if (found === undefined) continue
    isProse = true
    if (feedsShell && st.depth > 0) return { unread: UNREAD_BODY }
    if (typeof found === 'string') return { unread: found }
    if (hasMoved && found.some(p => 'file' in p && !/^[/~]/.test(p.file))) return { unread: MOVED_BODY }
    parts.push(...found)
  }
  if (isProse && parse.unknowns.length > 0) return { unread: UNREAD_BODY }
  return { parts }
}
