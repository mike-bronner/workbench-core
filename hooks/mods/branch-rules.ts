export const PULL_REQUEST_ROUTE_REFUSAL =
  'This landing was refused: GitHub requires a pull request for the branch it lands on, so work lands there only ' +
  'through a pull request. A local merge into that branch, and a push of another branch onto it, do not run, with a ' +
  'request or pick or without one. Push the feature branch to its own name, open a pull request with gh pr create, ' +
  'and ask Mike before you merge it. A catch-up of the default branch from its own upstream still runs.'

export type BranchRules = 'direct' | 'pull-request' | 'unknown'

export type ApiRead = { exitCode: number; stdout: string } | undefined

export const RULES_PAGE = 100

const PULL_REQUEST_RULES: ReadonlySet<string> = new Set(['pull_request', 'merge_queue'])

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/

export const isReadableRepo = (repo: string): boolean => REPO.test(repo) && !repo.split('/').some(part => part === '.' || part === '..')

export const isReadableBranch = (branch: string): boolean => BRANCH.test(branch) && !branch.split('/').some(part => part === '' || part === '.' || part === '..')

const jsonOf = (read: ApiRead): unknown => {
  try {
    return read === undefined ? undefined : JSON.parse(read.stdout)
  } catch {
    return undefined
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function rulesBeforeClassicOf(branch: ApiRead, rules: ApiRead): BranchRules | 'classic' {
  if (branch?.exitCode !== 0 || rules?.exitCode !== 0) return 'unknown'
  const shown = jsonOf(branch)
  const listed = jsonOf(rules)
  if (!isRecord(shown) || typeof shown.protected !== 'boolean' || !Array.isArray(listed)) return 'unknown'
  if (!listed.every(rule => isRecord(rule) && typeof rule.type === 'string')) return 'unknown'
  if (listed.some(rule => PULL_REQUEST_RULES.has(rule.type as string))) return 'pull-request'
  if (listed.length >= RULES_PAGE) return 'unknown'
  return shown.protected ? 'classic' : 'direct'
}

export function classicRulesOf(classic: ApiRead): BranchRules {
  if (classic === undefined) return 'unknown'
  const body = jsonOf(classic)
  if (!isRecord(body)) return 'unknown'
  if (classic.exitCode !== 0) return body.message === 'Branch not protected' && String(body.status) === '404' ? 'direct' : 'unknown'
  if (typeof body.url !== 'string') return 'unknown'
  return body.required_pull_request_reviews === undefined || body.required_pull_request_reviews === null ? 'direct' : 'pull-request'
}

export function combinedRulesOf(all: readonly BranchRules[]): BranchRules {
  if (all.includes('pull-request')) return 'pull-request'
  return all.length > 0 && all.every(rules => rules === 'direct') ? 'direct' : 'unknown'
}
