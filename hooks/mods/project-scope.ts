import { HOOKS_OFF } from './ledger'

const WS = ' \\t\\r\\v\\f'
const WORKDIR = new RegExp(`^[${WS}]*Workdir:(.*)$`, 'i')
const PATH = /(?:^|[\s`'"(<[,])(~?\/[^\s`'"()<>[\],;]*|~(?=$|[\s`'")>\],;]))/g

export const READ_ONLY_TYPES: ReadonlySet<string> = new Set(['Explore', 'Plan'])

export const isWorkType = (type: unknown): boolean => !(typeof type === 'string' && READ_ONLY_TYPES.has(type))

export function workdirPathsOf(prompt: unknown, home: string | undefined): string[] | undefined {
  if (typeof prompt !== 'string') return undefined
  const values = prompt.split('\n').flatMap(line => {
    const match = WORKDIR.exec(line)
    return match ? [match[1] ?? ''] : []
  })
  if (values.length === 0) return undefined
  return values.flatMap(value =>
    [...value.matchAll(PATH)].flatMap(([, raw = '']) => {
      const path = raw.replace(/[.:]+$/, '')
      if (!path.startsWith('~')) return path === '' ? [] : [path]
      return home?.startsWith('/') ? [`${home.replace(/\/+$/, '')}${path.slice(1)}`] : []
    }),
  )
}

export const isInScope = (path: string, roots: readonly string[]): boolean =>
  roots.some(root => {
    const [p, r] = [path.toLowerCase(), root.replace(/\/+$/, '').toLowerCase()]
    return r !== '' && (p === r || p.startsWith(`${r}/`))
  })

const HEAD = '🛑 Blocked: a work dispatch into another project. Project scope guard (workbench-core).'

const HAND_OFF =
  'Run ListAgents and find the live session named after that project. Send it the finding and the acceptance criteria with SendMessage, as /workbench-core:cross-session-messaging describes, and let that session do the work. ' +
  'If no session for that project is live, stop and ask Mike. Explore and Plan dispatches may still read other projects.'

export type LedgerHold = { kind: 'none' } | { kind: 'unreadable' } | { kind: 'other'; session: string; worktree: string } | { kind: 'stale'; worktree: string; clone: string }

const ADD_FORM = `git -C <absolute clone path> -c ${HOOKS_OFF} worktree add -b <branch> ~/Developer/worktrees/<clone folder name>/<unit> [<base>]`

const ADD_ADVICE = `To work in another local clone, such as for a review, add a worktree of it with ${ADD_FORM}, and name that worktree as the Workdir.`

function holdNoteOf(hold: LedgerHold): string {
  if (hold.kind === 'other') {
    return `It lies in the worktree ${hold.worktree}, which session ${hold.session} recorded in the provisioning ledger, not this session. Dispatch nothing there, and leave that worktree to its session. ${ADD_ADVICE}`
  }
  if (hold.kind === 'stale') {
    return `This session recorded the worktree ${hold.worktree} of ${hold.clone} in the provisioning ledger, but it is no longer a live worktree of that clone in its unit folder: it is gone, a link stands in its place, or git does not read it as a tree of that clone. Dispatch nothing there, and report it to Mike. ${ADD_ADVICE}`
  }
  if (hold.kind === 'unreadable') return 'The provisioning ledger cannot be read, so it grants no worktree of another clone. Report the ledger to Mike, and do not edit it.'
  return `No worktree that this session recorded in the provisioning ledger holds it. ${ADD_ADVICE}`
}

export function outsideDenyOf(project: string, workdir: string, target: string, hold: LedgerHold): string {
  return [
    HEAD,
    `This session works only for its own project, ${project}, and dispatches into another clone only inside a live worktree of it that this session recorded in the provisioning ledger.`,
    `The brief's Workdir, ${workdir}, is outside the project, outside every git worktree of its repository, and outside every scratch root. It belongs to ${target}.`,
    holdNoteOf(hold),
    `If the work belongs to that project's own session, hand it off. ${HAND_OFF}`,
  ].join(' ')
}

export function unreadableDenyOf(project: string): string {
  return [
    HEAD,
    `This session works only for its own project, ${project}, and the brief's Workdir line names no absolute path this guard can resolve.`,
    'Write the Workdir as an absolute path, with no `..` below a folder that does not exist yet, and dispatch again.',
    `If the work belongs to another project, do not dispatch it. ${HAND_OFF}`,
  ].join(' ')
}
