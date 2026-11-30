export const dryRunArgvOf = (dir: string, remote: string, specs: readonly string[]): string[] => ['git', '-C', dir, 'push', '--dry-run', '--porcelain', '--no-verify', '--follow-tags', '--recurse-submodules=no', '--', remote, ...specs]

export function followedTagsOf(porcelain: string, specs: readonly string[]): string[] | undefined {
  const lines = porcelain
    .split('\n')
    .map(line => line.split('\t'))
    .filter(([flag = '', spec]) => flag.length === 1 && spec !== undefined)
  if (specs.length === 0 || !specs.every(own => lines.some(([, spec]) => spec === own))) return undefined
  const tags = lines
    .filter(([flag, spec = '']) => flag !== '=' && spec.includes(':refs/tags/'))
    .map(([, spec = '']) => spec.slice(spec.indexOf(':refs/tags/') + ':refs/tags/'.length))
  return [...new Set(tags)]
}
