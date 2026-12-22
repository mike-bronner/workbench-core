export const CONFIG_SPECS: readonly string[] = [
  ':(icase).mcp.json',
  ':(glob,icase)**/CLAUDE.md',
  ':(glob,icase)**/CLAUDE.local.md',
  ':(glob,icase)**/AGENTS.md',
  ':(glob,icase)**/.claude/**',
  ':(glob,icase)**/.claude',
]

export const MAX_CONFIG_FILES = 2000

export const MAX_IMPORT_HOPS = 5

export const LIST_TIMEOUT_MS = 2_000

const SWITCH_ASK = /^Enter the worktree at "(.+)"\? This moves the session's working directory and write access there, and loads project configuration \(CLAUDE\.md, settings\) from that location\.$/

export const switchPathOf = (reason: string): string | undefined => SWITCH_ASK.exec(reason)?.[1]

export const SAME_CONFIG =
  'Provisioning guard (workbench-core): this session recorded this unit worktree of its own project. Its CLAUDE.md and AGENTS.md files, .claude folders, .mcp.json and the files they import match the project checkout, and none of them can run a command. So the switch loads no other hook, setting or instruction.'

export const SAME_TREE =
  'Provisioning guard (workbench-core): this session recorded this unit worktree of its own project. Its CLAUDE.md and AGENTS.md files, .claude folders, .mcp.json and the files they import match the project checkout. Some of them can run a command, so the guard also compared the commits: the worktree\'s HEAD holds the same files as the project checkout\'s HEAD, and the worktree has nothing changed or added that git does not ignore. The guard does not read uncommitted changes in the project checkout. So the switch loads no other hook, setting or instruction, and a command it runs finds the files the project checkout has committed.'

export type Side = { kind: 'absent' } | { kind: 'file'; bytes: string } | { kind: 'doubt' }

export function matchOf(tree: Side, project: Side, isTracked: boolean): 'same' | 'differs' | 'doubt' {
  if (tree.kind === 'doubt') return 'doubt'
  if (tree.kind === 'absent') return project.kind === 'absent' || !isTracked ? 'same' : 'differs'
  if (project.kind === 'absent') return 'differs'
  if (project.kind === 'doubt') return 'doubt'
  return tree.bytes === project.bytes ? 'same' : 'differs'
}

export function listedOf(stdout: string): Map<string, boolean> | undefined {
  const listed = new Map<string, boolean>()
  for (const entry of stdout.split('\0').filter(Boolean)) {
    const match = /^(\S) (.+?)\/?$/s.exec(entry)
    if (match === null) return undefined
    listed.set(match[2] as string, match[1] !== '?')
  }
  return listed
}

const INERT_SETTINGS: ReadonlySet<string> = new Set([
  '$schema',
  'permissions',
  'model',
  'includeCoAuthoredBy',
  'cleanupPeriodDays',
  'enableAllProjectMcpServers',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
])

export function runsCommandOf(path: string, text: string): boolean {
  if (!/(^|\/)\.claude\//i.test(path) && !/^\.mcp\.json$/i.test(path)) return false
  if (/^\.claude\/(claude\.md|rules\/.+\.md)$/i.test(path)) return false
  if (!/^\.claude\/settings(\.local)?\.json$/i.test(path)) return true
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || Object.keys(parsed).some(key => !INERT_SETTINGS.has(key))
  } catch {
    return true
  }
}

export const isAncestorConfig = (name: string): boolean => /^(claude(\.local)?\.md|agents\.md|\.claude)$/i.test(name)

export function foreignAncestorsOf(tree: string, project: string): string[] | undefined {
  if (!tree.startsWith('/') || !project.startsWith('/')) return undefined
  const dirs: string[] = []
  for (let dir = tree.replace(/\/+$/, '').replace(/\/[^/]*$/, ''); dir !== '' && project !== dir && !project.startsWith(`${dir}/`); dir = dir.replace(/\/[^/]*$/, '')) dirs.push(dir)
  return dirs
}

function inTreeOf(path: string): string | undefined {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.pop() === undefined) return undefined
  }
  return parts.length === 0 ? undefined : parts.join('/')
}

export function importsOf(path: string, text: string): string[] | undefined {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  const found = new Set<string>()
  for (const [, token = ''] of text.matchAll(/(?:^|\s)@((?:[^\s\\]|\\ )+)/g)) {
    const spelled = token.replaceAll('\\ ', ' ')
    const trimmed = spelled.replace(/[.,;:!?)\]}'"`]+$/, '')
    for (const name of new Set([spelled, trimmed, spelled.replace(/#.*$/, ''), trimmed.replace(/#.*$/, '')])) {
      if (name === '' || name.startsWith('/') || name.startsWith('~')) continue
      const inTree = inTreeOf(`${dir}/${name}`)
      if (inTree === undefined) return undefined
      found.add(inTree)
    }
  }
  return [...found]
}
