export const CONFIG_SPECS: readonly string[] = [':(icase)CLAUDE.md', ':(icase)CLAUDE.local.md', ':(icase).mcp.json', ':(icase).claude']

export const NESTED_SPECS: readonly string[] = [':(glob,icase)**/CLAUDE.md', ':(glob,icase)**/CLAUDE.local.md']

export const MAX_CONFIG_FILES = 2000

export const MAX_IMPORT_HOPS = 5

export const RELOCATION = /\bpermission-root relocation to\b/

export const SAME_CONFIG =
  'Provisioning guard (workbench-core): this session recorded this unit worktree of its own project, and its CLAUDE.md files, .claude folder and .mcp.json match the project checkout, so the switch loads no other hook, setting or instruction.'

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

export const isMemoryFile = (path: string): boolean => /(^|\/)claude(\.local)?\.md$/i.test(path) || /^\.claude\/rules\/.+\.md$/i.test(path)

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
    for (const name of new Set([spelled, spelled.replace(/[.,;:!?)\]}'"`]+$/, '')])) {
      if (name === '' || name.startsWith('/') || name.startsWith('~')) continue
      const inTree = inTreeOf(`${dir}/${name}`)
      if (inTree === undefined) return undefined
      found.add(inTree)
    }
  }
  return [...found]
}
