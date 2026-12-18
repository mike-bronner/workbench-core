// The shell reader (hooks/mods/shell.ts) and $.workbench.parseShell: the one
// reading of a Bash line that core's commit gate and workbench-dev-team's guard
// ports share. The noun is called from a second plugin, the way a dependent
// calls it. The reader is held to shell_parse.py on the differential corpus
// (tests/shell-cases.ts, from hooks/test-shell-parity.sh).

import { describe, expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { WorkbenchShellStatement } from '../types'
import { commandsOf as commitCommandsOf } from '../hooks/mods/commit-approval'
import { WRAPPERS, cdOperandsOf, commandsOf, decodedOf, expandingOf, globbingOf, holdsGlob, isDirectoryAlias, isLiteralAt, movesFolder, parseShell, shellScriptOf } from '../hooks/mods/shell'
import { bench, caller, start } from './bench'
import { CAUGHT, LET_THROUGH, OVER_COUNTED } from './commit-corpus'
import { commandsOf as oracleCommandsOf } from './oracle/commit-approval-77bb2f3'
import { PARSER_CASES } from './shell-cases'

// The stand-in dependent reads the line after `shell:` through the noun, and
// writes the answer to /answers/shell. `shell#number` passes a number.
const DEPENDENT = caller((on: On) => {
  on('prompt.submit', async ($, e, next) => {
    if (e.text.startsWith('shell')) {
      const line = e.text === 'shell#number' ? (7 as never) : e.text.slice('shell:'.length)
      const answer = await $.workbench.parseShell(line).catch((error: unknown) => ({ rejected: String(error).replace(/^\w*Error: /, '') }))
      await $.fs.write('/answers/shell', JSON.stringify(answer))
    }
    return next(e)
  })
})

const ask = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })

const statements = (line: string): readonly WorkbenchShellStatement[] => parseShell(line).statements
const only = (line: string): WorkbenchShellStatement => {
  const all = statements(line)
  expect(all).toHaveLength(1)
  return all[0] as WorkbenchShellStatement
}
const named = (line: string) => statements(line).map(s => ({ name: s.name, args: s.args }))
const real = (line: string) => statements(line).flatMap(s => s.redirects.filter(r => r.isReal))

describe('AC1: $.workbench.parseShell answers a dependent plugin', () => {
  test('it answers the reader\'s reading of the line', { plugins: [DEPENDENT] }, async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    const line = 'sudo -u mike git -C /repo status 2>/dev/null'
    await $.prompt.submit(ask(`shell:${line}`))
    const answer = JSON.parse(b.files.get('/answers/shell') ?? 'null')
    expect(answer).toEqual(JSON.parse(JSON.stringify(parseShell(line))))
    expect(answer.statements[0]).toMatchObject({ name: 'git', args: ['-C', '/repo', 'status'], wrappers: ['sudo'], subcommandAt: 2 })
    expect(answer.unknowns).toEqual([])
  })

  test('it rejects a line that is not a string, so the caller picks its side', { plugins: [DEPENDENT] }, async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit(ask('shell#number'))
    expect(JSON.parse(b.files.get('/answers/shell') ?? 'null')).toEqual({ rejected: 'workbench: parseShell reads a string' })
  })

  test('it answers before the session starts, as it reads nothing but the line', { plugins: [DEPENDENT] }, async ($, on) => {
    const b = bench(on)
    await $.prompt.submit(ask('shell:git push'))
    expect(JSON.parse(b.files.get('/answers/shell') ?? 'null').statements[0].name).toBe('git')
  })
})

describe('AC2: each statement\'s name and arguments, with its prefix stripped', () => {
  const STRIPPED: readonly (readonly [string, string, string[], string[], string[]])[] = [
    // line, name, args, wrappers, assignments
    ['A=1 B+=2 git push', 'git', ['push'], [], ['A=1', 'B+=2']],
    ['sudo -u mike git push', 'git', ['push'], ['sudo'], []],
    ['sudo -nu root rm x', 'rm', ['x'], ['sudo'], []],
    ['sudo --user=mike rm x', 'rm', ['x'], ['sudo'], []],
    ['doas -u mike rm x', 'rm', ['x'], ['doas'], []],
    ['env -i PATH=/bin dropdb app', 'dropdb', ['app'], ['env'], ['PATH=/bin']],
    ['env -u HOME -C /x rm y', 'rm', ['y'], ['env'], []],
    ['env - rm y', 'rm', ['y'], ['env'], []],
    ['nice -n 5 rm x', 'rm', ['x'], ['nice'], []],
    ['nice -n5 rm x', 'rm', ['x'], ['nice'], []],
    ['nice -5 rm x', 'rm', ['x'], ['nice'], []],
    ['ionice -c 3 rm x', 'rm', ['x'], ['ionice'], []],
    ['timeout -s KILL 30 git push', 'git', ['push'], ['timeout'], []],
    ['gtimeout --kill-after 5 30 rm x', 'rm', ['x'], ['gtimeout'], []],
    ['xargs -I{} rm {}', 'rm', ['{}'], ['xargs'], []],
    ['xargs -0 -n 1 rm', 'rm', [], ['xargs'], []],
    ['stdbuf -oL git push', 'git', ['push'], ['stdbuf'], []],
    ['caffeinate -i rm x', 'rm', ['x'], ['caffeinate'], []],
    ['time -p rm x', 'rm', ['x'], ['time'], []],
    ['exec -a name rm x', 'rm', ['x'], ['exec'], []],
    ['flock -w 5 /tmp/lock rm x', 'rm', ['x'], ['flock'], []],
    ['nohup rm x', 'rm', ['x'], ['nohup'], []],
    ['command rm x', 'rm', ['x'], ['command'], []],
    ['builtin cd /x', 'cd', ['/x'], ['builtin'], []],
    ['chronic unbuffer rm x', 'rm', ['x'], ['chronic', 'unbuffer'], []],
    ['sudo -- rm x', 'rm', ['x'], ['sudo'], []],
    ['GIT_DIR=x env A=1 /usr/bin/git push', 'git', ['push'], ['env'], ['GIT_DIR=x', 'A=1']],
    ['! rm x', 'rm', ['x'], [], []],
    ['/usr/local/bin/GIT push', 'git', ['push'], [], []],
    ['./git push', 'git', ['push'], [], []],
    ['SUDO rm x', 'rm', ['x'], ['sudo'], []],
  ]
  for (const [line, name, args, wrappers, assignments] of STRIPPED) {
    test(`stripped: ${JSON.stringify(line)}`, () => {
      expect(only(line)).toMatchObject({ name, args, wrappers, assignments, isPlaced: true })
    })
  }

  test('a name that is also an object property is no wrapper and no git', () => {
    for (const name of ['constructor', '__proto__', 'tostring']) {
      expect(only(`${name} -C x rm y`)).toMatchObject({ name, nameAt: 0, wrappers: [], subcommandAt: -1, isPlaced: true })
    }
  })

  test('nameAt points at the name in the words, and every word stays in words', () => {
    expect(only('sudo -u mike env A=1 git push')).toMatchObject({ words: ['sudo', '-u', 'mike', 'env', 'A=1', 'git', 'push'], nameAt: 5 })
  })

  test('a wrapper that runs no command, or has none after it, is the command', () => {
    expect(only('command -v git')).toMatchObject({ name: 'command', args: ['-v', 'git'], wrappers: [] })
    expect(only('sudo -l')).toMatchObject({ name: 'sudo', args: ['-l'] })
    expect(only('sudo --list')).toMatchObject({ name: 'sudo', args: ['--list'], isPlaced: true })
    expect(only('nohup')).toMatchObject({ name: 'nohup', nameAt: 0 })
    expect(only('env -i')).toMatchObject({ name: 'env', args: ['-i'] })
  })

  test('a zsh = expansion in an assignment value is an expansion, and one inside an argument is text', () => {
    expect(parseShell('A==ls cargo build').unknowns).toEqual(['expansion'])
    expect(parseShell('export A==ls').unknowns).toEqual(['expansion'])
    expect(parseShell('local -x A==ls').unknowns).toEqual(['expansion'])
    expect(parseShell('typeset A==ls').unknowns).toEqual(['expansion'])
    expect(parseShell('A=ls cargo build').unknowns).toEqual([])
    expect(parseShell('echo of==ls --o==ls').unknowns).toEqual([])
  })

  test('keywords stand before the name, and a statement of keywords alone is left out', () => {
    expect(named('if git push; then rm x; else rm y; fi')).toEqual([
      { name: 'git', args: ['push'] },
      { name: 'rm', args: ['x'] },
      { name: 'rm', args: ['y'] },
    ])
    expect(named('while true; do rm x; done')).toEqual([
      { name: 'true', args: [] },
      { name: 'rm', args: ['x'] },
    ])
    expect(named('{ rm x; }')).toEqual([{ name: 'rm', args: ['x'] }])
  })

  test('a statement with no name keeps its assignments and redirects', () => {
    expect(only('x=1')).toMatchObject({ nameAt: -1, name: '', args: [], assignments: ['x=1'] })
    expect(only('> file')).toMatchObject({ nameAt: -1, name: '', redirects: [{ op: '>', fd: '', target: 'file', isReal: true }] })
    expect(statements('{ rm x; } 2>/dev/null')[1]).toMatchObject({ name: '', redirects: [{ op: '>', fd: '2', target: '/dev/null', isReal: true }] })
  })

  test('a wrapper option the reader cannot place leaves the statement unplaced', () => {
    for (const line of ['nice --adj 5 rm x', 'env -S "rm x"', 'sudo -h host rm x', 'xargs -i rm', 'flock -c "rm x" /tmp/l', 'watch rm x', "sudo $'-\\x75' mike rm x"]) {
      const reading = parseShell(line)
      expect(reading.statements[0]?.isPlaced).toBe(false)
      expect(reading.unknowns).toContain('wrapper')
    }
    expect(only("sudo $'-\\x75' mike rm x")).toMatchObject({ name: 'rm', escaped: [1] })
    // Any escape in a wrapper option leaves it unplaced, even where the escape
    // sits in the option's value.
    expect(only("sudo -u$'\\x75' rm x")).toMatchObject({ name: 'rm', isPlaced: false })
    expect(only('watch -x rm x')).toMatchObject({ name: 'rm', isPlaced: true })
    expect(parseShell('watch -x rm x').unknowns).toEqual([])
  })

  // GNU env's --split-string runs its value as the command, as -S does, and
  // getopt_long takes any unambiguous prefix of a long name. A long option the
  // table does not list exactly is unplaced, with or without an `=value`.
  test('env --split-string, and every abbreviation of it, is the -S case', () => {
    for (const line of [
      "env --split-string='rm x' y",
      'env --split-string "rm x" y',
      "env --spl='rm x' y",
      "env --s='rm x' y",
      "env --split='rm x'",
      "env -i --split-strin='rm x' y",
      "env -S'rm x' y",
    ]) {
      const reading = parseShell(line)
      expect(reading.statements[0]?.isPlaced).toBe(false)
      expect(reading.unknowns).toContain('wrapper')
    }
  })

  // Bash ends a word only at a space, a tab or a newline. A no-break space or
  // an ideographic space is part of the word, so `> foo<NBSP>.md` writes to
  // one file named that way, and `tee<NBSP>x` is one command name.
  test('only a space, a tab or a newline ends a word', () => {
    for (const blank of ['\u00a0', '\u3000', '\u2007', '\u202f']) {
      expect(only(`echo a${blank}b`)).toMatchObject({ name: 'echo', args: [`a${blank}b`] })
      expect(only(`tee${blank}out.md`)).toMatchObject({ name: `tee${blank}out.md`, args: [] })
      expect(only(`> foo${blank}.md`).redirects).toEqual([{ op: '>', fd: '', target: `foo${blank}.md`, isReal: true }])
    }
    expect(only('echo a\tb')).toMatchObject({ args: ['a', 'b'] })
  })

  // The audit of every wrapper entry: in each, a long word that only
  // abbreviates a listed name, or names none, is unplaced whether or not it
  // carries `=value`. Only a name listed exactly is placed.
  test('no wrapper places a long option it does not list exactly', () => {
    for (const wrapper of Object.keys(WRAPPERS)) {
      for (const option of ['--zz', '--zz=rm', '--c=rm', '--ch=/x', '--u=x']) {
        const reading = parseShell(`${wrapper} ${option} -x rm y`)
        expect([wrapper, option, reading.statements[0]?.isPlaced]).toEqual([wrapper, option, false])
      }
    }
    // Listed names still place, in both spellings.
    expect(only('env --chdir=/x rm y')).toMatchObject({ name: 'rm', isPlaced: true })
    expect(only('env --chdir /x rm y')).toMatchObject({ name: 'rm', isPlaced: true })
    expect(only('env --ignore-environment rm y')).toMatchObject({ name: 'rm', isPlaced: true })
    expect(only('sudo --user=mike rm y')).toMatchObject({ name: 'rm', isPlaced: true })
    expect(only('timeout --signal=KILL 5 rm y')).toMatchObject({ name: 'rm', isPlaced: true })
  })

  test('a statement is certain until a && or ||, or a branch keyword, comes before it', () => {
    const certain = (line: string) => statements(line).map(s => s.isCertain)
    expect(certain('a; b && c || d; e')).toEqual([true, true, false, false, false])
    expect(certain('a | b; c &')).toEqual([true, true, true])
    expect(certain('echo "a && b"; c')).toEqual([true, true])
    expect(certain("echo 'a || b'; c")).toEqual([true, true])
    expect(certain('if a; then b; else c; fi; d')).toEqual([true, false, false, false])
    expect(certain('while a; do b; done')).toEqual([true, false])
    expect(certain('case x in y) a;; esac')).toEqual([false, false])
    expect(certain('for x in y; do a; done')).toEqual([false, false])
    expect(certain('f() { a; }; b')).toEqual([false, false, false])
    expect(certain('a &&\nb')).toEqual([true, false])
    expect(certain('a; coproc b; c')).toEqual([true, false, false])
    expect(certain('a; coproc { b; c; }; d')).toEqual([true, false, false, false])
    expect(certain('a; coproc {\nb\n}\nc')).toEqual([true, false, false])
    expect(certain('echo coproc; c')).toEqual([true, true])
  })

  test('a nested statement takes the certainty of the one that holds it', () => {
    expect(statements('bash -c "a && b"').map(s => [s.name, s.isCertain])).toEqual([['bash', true], ['a', true], ['b', false]])
    expect(statements('x && bash -c a').map(s => [s.name, s.isCertain])).toEqual([['x', true], ['bash', false], ['a', false]])
    expect(statements('x || echo $(a)').map(s => [s.name, s.isCertain])).toEqual([['x', true], ['a', false], ['echo', false]])
  })

  test('each real redirect carries its operator, file descriptor and target', () => {
    expect(only('cmd >out 2>&1 <in >>log &>all 3<>rw >|clobber 0<&3 <<<"word"').redirects).toEqual([
      { op: '>', fd: '', target: 'out', isReal: true },
      { op: '>&', fd: '2', target: '1', isReal: true },
      { op: '<', fd: '', target: 'in', isReal: true },
      { op: '>>', fd: '', target: 'log', isReal: true },
      { op: '&>', fd: '', target: 'all', isReal: true },
      { op: '<>', fd: '3', target: 'rw', isReal: true },
      { op: '>|', fd: '', target: 'clobber', isReal: true },
      { op: '<&', fd: '0', target: '3', isReal: true },
      { op: '<<<', fd: '', target: 'word', isReal: true },
    ])
    expect(only('2>/dev/null git push > "a b"')).toMatchObject({ name: 'git', args: ['push'], redirects: [{ target: '/dev/null' }, { target: 'a b' }] })
  })

  test('a zsh clobber redirect reads as its bash twin, with its real target', () => {
    expect(only('cmd >!a >>!b &>!c &>>!d >&!e 2>!f >>|g &>|h &>>|i >&|j >! ../k').redirects.map(r => [r.op, r.fd, r.target])).toEqual([
      ['>|', '', 'a'], ['>>', '', 'b'], ['&>', '', 'c'], ['&>>', '', 'd'], ['&>', '', 'e'], ['>|', '2', 'f'], ['>>', '', 'g'], ['&>', '', 'h'], ['&>>', '', 'i'], ['&>', '', 'j'], ['>|', '', '../k'],
    ])
  })

  // workbench-dev-team's commit guard reads these, so no spelling may be
  // joined, split, normalized or dropped.
  test('push flags and refspecs reach args exactly as git sees them', () => {
    const PUSHES: readonly (readonly string[])[] = [
      ['push', '--force'],
      ['push', '-f', 'origin', 'main'],
      ['push', '--force-with-lease', 'origin'],
      ['push', '--force-with-lease=main:abc', 'origin'],
      ['push', '--mirror'],
      ['push', '--delete', 'origin', 'old'],
      ['push', '-d', 'origin', 'old'],
      ['push', '--prune', 'origin'],
      ['push', '-fu', 'origin', 'main'],
      ['push', '-uf', 'origin', 'main'],
      ['push', 'origin', '+main'],
      ['push', 'origin', ':old'],
      ['push', 'origin', '+refs/heads/a:refs/heads/b'],
      ['push', 'origin', 'main:refs/heads/main', '--no-verify'],
    ]
    for (const args of PUSHES) {
      expect(only(`git ${args.join(' ')}`)).toMatchObject({ name: 'git', args, subcommandAt: 0 })
      expect(only(`sudo -u mike /usr/bin/git -C /repo ${args.join(' ')}`)).toMatchObject({ name: 'git', args: ['-C', '/repo', ...args], subcommandAt: 2 })
    }
  })

  test('gh in any spelling is the command gh, with its subcommand placed', () => {
    const GH: readonly (readonly [string, string[], number])[] = [
      ['gh pr merge 5', ['pr', 'merge', '5'], 0],
      ['gh -R o/r pr merge 5 --squash', ['-R', 'o/r', 'pr', 'merge', '5', '--squash'], 2],
      ['gh --repo o/r pr merge', ['--repo', 'o/r', 'pr', 'merge'], 2],
      ['gh --repo=o/r pr merge', ['--repo=o/r', 'pr', 'merge'], 1],
      ['/opt/homebrew/bin/GH pr merge', ['pr', 'merge'], 0],
      ['"gh" pr merge', ['pr', 'merge'], 0],
      ['g\\h pr merge', ['pr', 'merge'], 0],
      ['env GH_TOKEN=x gh api repos/o/r/pulls/5/merge -X PUT', ['api', 'repos/o/r/pulls/5/merge', '-X', 'PUT'], 0],
      ['sudo gh api -X PUT /repos/o/r/pulls/5/merge', ['api', '-X', 'PUT', '/repos/o/r/pulls/5/merge'], 0],
    ]
    for (const [line, args, subcommandAt] of GH) expect(only(line)).toMatchObject({ name: 'gh', args, subcommandAt })
  })

  test('git\'s global options stay in args, and subcommandAt steps past them and their values', () => {
    const git = only('git -C /x -c a.b=c --git-dir=.git --work-tree w --namespace n --no-pager -p push -f')
    expect(git.args).toEqual(['-C', '/x', '-c', 'a.b=c', '--git-dir=.git', '--work-tree', 'w', '--namespace', 'n', '--no-pager', '-p', 'push', '-f'])
    expect(git.args[git.subcommandAt]).toBe('push')
    expect(only('git --exec-path /x --super-prefix p --config-env a=B commit').subcommandAt).toBe(6)
    expect(only('git').subcommandAt).toBe(-1)
    expect(only('git --version').subcommandAt).toBe(-1)
    expect(only('ls -la x').subcommandAt).toBe(-1)
  })

  test('a shell -c script, eval, a heredoc fed to a shell, and a substitution give statements of their own', () => {
    const shape = (line: string) => statements(line).map(s => [s.name, s.args, s.source, s.depth])
    expect(shape('bash -c "git push"')).toEqual([
      ['bash', ['-c', 'git push'], 'line', 0],
      ['git', ['push'], 'script', 1],
    ])
    expect(shape("sh -lc 'sudo -u x env A=1 /usr/bin/git push'")).toEqual([
      ['sh', ['-lc', 'sudo -u x env A=1 /usr/bin/git push'], 'line', 0],
      ['git', ['push'], 'script', 1],
    ])
    expect(shape('eval git push')).toEqual([
      ['eval', ['git', 'push'], 'line', 0],
      ['git', ['push'], 'script', 1],
    ])
    expect(shape('sudo bash -c "eval \\"gh pr merge\\""')).toEqual([
      ['bash', ['-c', 'eval "gh pr merge"'], 'line', 0],
      ['eval', ['gh pr merge'], 'script', 1],
      ['gh', ['pr', 'merge'], 'script', 2],
    ])
    expect(shape('bash <<EOF\nrm -rf /x\nEOF\nls')).toEqual([
      ['bash', [], 'line', 0],
      ['rm', ['-rf', '/x'], 'heredoc', 1],
      ['ls', [], 'line', 0],
    ])
    expect(shape('echo $(git push) `rm x` "$(ls)"; cat <(ls)')).toEqual([
      ['git', ['push'], 'substitution', 1],
      ['rm', ['x'], 'substitution', 1],
      ['ls', [], 'substitution', 1],
      ['echo', ['$_', '$_', '$_'], 'line', 0],
      ['ls', [], 'substitution', 1],
      ['cat', ['$_'], 'line', 0],
    ])
    expect(shape('eval "$(cat <<EOF\ngit push\nEOF\n)"').filter(([name]) => name === 'git')).toEqual([['git', ['push'], 'heredoc', 2]])
    // A shell with no -c runs a file, which the line does not show.
    expect(shape('bash script.sh')).toEqual([['bash', ['script.sh'], 'line', 0]])
  })
})

// workbench-dev-team ports its commit guard onto parseShell, and keeps the
// rules. This stand-in rule reads only the parse's facts: a git statement
// whose subcommand is commit or push, an escaped name, an escaped word among
// git's options or subcommand, or a -c alias naming commit or push.
const runsCommitOrPush = (line: string): boolean =>
  statements(line).some(s => {
    if (s.escaped.includes(s.nameAt)) return true
    if (s.name !== 'git') return false
    const last = s.subcommandAt === -1 ? s.args.length - 1 : s.subcommandAt
    if (s.escaped.some(i => i > s.nameAt && i - s.nameAt - 1 <= last)) return true
    if (/^(commit|push)$/i.test(s.args[s.subcommandAt] ?? '')) return true
    return s.args.some((arg, i) => s.args[i - 1] === '-c' && /^alias\.[^=]*=.*\b(commit|push)\b/is.test(arg))
  })

describe('AC2, AC3: the facts carry the commit corpus', () => {
  // OVER_COUNTED lines run nothing in bash, and the gate counts them anyway.
  for (const [line] of [...CAUGHT, ...OVER_COUNTED]) {
    test(`recognisable: ${JSON.stringify(line)}`, () => {
      expect(runsCommitOrPush(line)).toBe(true)
    })
  }
  for (const line of LET_THROUGH) {
    test(`not a commit: ${JSON.stringify(line)}`, () => {
      expect(runsCommitOrPush(line)).toBe(false)
    })
  }
})

describe('AC3: the escape facts and the heredoc facts', () => {
  test('a word with a $\'…\' escape is marked, wherever it stands', () => {
    expect(only("$'\\x67it' push")).toMatchObject({ name: 'git', escaped: [0] })
    expect(only("git $'\\x70ush'")).toMatchObject({ args: ['push'], escaped: [1] })
    expect(only("env $'\\x67it' push")).toMatchObject({ name: 'git', nameAt: 1, escaped: [1] })
    expect(only("echo $'a\\tb' $'it\\'s'")).toMatchObject({ args: ['a\tb', "it's"], escaped: [1, 2] })
    expect(only("echo $'plain' 'q' \"d\"").escaped).toEqual([])
  })

  test('a heredoc keeps its delimiter, its body, and how bash reads it', () => {
    expect(only("cat <<'EOF' > m\nit's\nEOF").heredocs).toEqual([
      { delimiter: 'EOF', body: "it's", isQuoted: true, stripsTabs: false, feedsShell: false, isTerminated: true },
    ])
    expect(only('cat <<-EOF\n\tx\n\tEOF').heredocs).toEqual([
      { delimiter: 'EOF', body: '\tx', isQuoted: false, stripsTabs: true, feedsShell: false, isTerminated: true },
    ])
    expect(only("cat <<E'OF'\nx\nEOF").heredocs[0]).toMatchObject({ delimiter: 'EOF', isQuoted: true })
    expect(statements('bash <<EOF\nrm -rf /x\nEOF')[0]?.heredocs[0]).toMatchObject({ feedsShell: true, body: 'rm -rf /x' })
    expect(statements('eval "$(cat <<EOF\ngit push\nEOF\n)"')[0]?.heredocs[0]).toMatchObject({ feedsShell: true })
  })

  test('the operator of a heredoc is a redirect whose target is the delimiter', () => {
    expect(only('cat <<EOF\nx\nEOF').redirects).toEqual([{ op: '<<', fd: '', target: 'EOF', isReal: true }])
    expect(only('cat <<-EOF\n\tx\n\tEOF').redirects).toEqual([{ op: '<<-', fd: '', target: 'EOF', isReal: true }])
  })

  test('a body is text: its lines are no statements unless a shell reads it', () => {
    expect(named('cat <<EOF\nrm -rf /\nEOF')).toEqual([{ name: 'cat', args: [] }])
    expect(named("cat <<'EOF'\n$(rm x)\nEOF")).toEqual([{ name: 'cat', args: [] }])
    // An unquoted delimiter expands the body, so its substitutions run.
    expect(statements('cat <<EOF\n$(rm x)\nEOF').map(s => [s.name, s.source])).toEqual([
      ['cat', 'line'],
      ['rm', 'heredoc'],
    ])
  })

  test('two heredocs on one line take their bodies in order, and the line after them is read', () => {
    const all = statements('cat <<A <<B\na\nA\nb\nB\nrm x')
    expect(all[0]?.heredocs.map(h => [h.delimiter, h.body])).toEqual([
      ['A', 'a'],
      ['B', 'b'],
    ])
    expect(all[1]).toMatchObject({ name: 'rm', args: ['x'] })
  })
})

describe('AC4: a > that bash reads as text is never a real redirect', () => {
  test('control: a real > is real', () => {
    expect(real('echo a > b')).toEqual([{ op: '>', fd: '', target: 'b', isReal: true }])
  })

  test('inside a quoted string', () => {
    for (const line of ['echo "a > b"', "echo 'a > b'", 'echo "x 2>&1"', "echo $'a > b'", 'grep -E "git (add|x) > y" f']) {
      expect(real(line)).toEqual([])
      expect(only(line).redirects.some(r => !r.isReal && r.op === '>')).toBe(true)
    }
  })

  test('inside an awk or sed program', () => {
    expect(real("awk '$1 > 2 {print}' f")).toEqual([])
    expect(real("awk 'NR>1 && $2 >= 3' f")).toEqual([])
    expect(real("awk '{ print $0 > \"/dev/stderr\" }' f")).toEqual([])
    expect(real("awk '{print}' f 2>&1 | sort")).toEqual([{ op: '>&', fd: '2', target: '1', isReal: true }])
    expect(real("sed 's/=>/->/' f")).toEqual([])
    expect(real("sed -e 's/a/b/' -e '/x/ { s/>/</ }' f")).toEqual([])
  })

  test('inside a heredoc body', () => {
    const line = 'cat <<EOF\na > b\nc 2>&1\n>- x\nEOF'
    expect(real(line).map(r => r.op)).toEqual(['<<'])
    expect(only(line).redirects.filter(r => !r.isReal).length).toBe(3)
    expect(real("cat <<'EOF' | tee m\n>out\nEOF").map(r => r.op)).toEqual(['<<'])
  })

  test('inside a comment, which is not read at all', () => {
    expect(only('ls # > out 2>&1').redirects).toEqual([])
    expect(real('# >out\nls')).toEqual([])
  })

  test('after a backslash', () => {
    expect(real('echo a\\>b')).toEqual([])
    expect(only('echo a\\>b')).toMatchObject({ args: ['a>b'], redirects: [{ op: '>', fd: '', target: '', isReal: false }] })
  })
})

// The cases where the TS reader and shell_parse.py differ on the differential
// corpus, keyed by command. Each gives the TS reading, and why it is the safer.
const UNTERMINATED =
  'Bash reads every line after an unterminated heredoc as its body and runs none of them. ' +
  'The TS reader reads it so, and sets the heredoc unknown, so a fail-closed caller refuses the whole line. ' +
  'shell_parse.py reads the lines as commands instead.'
const ENV_I =
  "shell_parse.py's strip_noop() leaves env's -i in the name slot (its known gap). The TS reader reads env's options, so the name is the command env runs."
const DIFFERENCES: Readonly<Record<string, { statements: { name: string; args: string[] }[]; bodies: string[]; unknowns: string[]; reason: string }>> = {
  'cat <<EOF\ndropdb app': { statements: [{ name: 'cat', args: [] }], bodies: ['dropdb app'], unknowns: ['heredoc'], reason: UNTERMINATED },
  'cat <<EOF\ncreatedb app': { statements: [{ name: 'cat', args: [] }], bodies: ['createdb app'], unknowns: ['heredoc'], reason: UNTERMINATED },
  'cat <<EOF\nrm -rf /sandbox/outside/keep.txt': {
    statements: [{ name: 'cat', args: [] }],
    bodies: ['rm -rf /sandbox/outside/keep.txt'],
    unknowns: ['heredoc'],
    reason: UNTERMINATED,
  },
  'env -i dropdb app': { statements: [{ name: 'dropdb', args: ['app'] }], bodies: [], unknowns: [], reason: ENV_I },
  'env -i createdb app': { statements: [{ name: 'createdb', args: ['app'] }], bodies: [], unknowns: [], reason: ENV_I },
  'env -i rm -rf /sandbox/outside/keep.txt': { statements: [{ name: 'rm', args: ['-rf', '/sandbox/outside/keep.txt'] }], bodies: [], unknowns: [], reason: ENV_I },
}

const tsReading = (command: string) => {
  const reading = parseShell(command)
  return {
    statements: reading.statements.filter(s => s.source === 'line').map(s => ({ name: s.name, args: [...s.args] })),
    bodies: reading.statements.flatMap(s => s.heredocs.map(h => h.body)).sort(),
    unknowns: [...reading.unknowns],
  }
}

describe('AC5: the TS reader agrees with shell_parse.py on the differential corpus', () => {
  test('the fixture holds the corpus', () => {
    expect(PARSER_CASES.length).toBeGreaterThanOrEqual(25)
  })

  for (const c of PARSER_CASES) {
    const difference = DIFFERENCES[c.command]
    test(`${difference ? 'differs, safer' : 'agrees'}: ${c.label}`, () => {
      const ts = tsReading(c.command)
      if (difference === undefined) {
        expect({ statements: ts.statements, bodies: ts.bodies }).toEqual({ statements: c.statements, bodies: c.bodies })
        // A case shell_parse.py read exactly is read whole here too.
        if (c.exact) expect(ts.unknowns).toEqual([])
      } else {
        expect(ts).toEqual({ statements: difference.statements, bodies: difference.bodies, unknowns: difference.unknowns })
        expect({ statements: ts.statements, bodies: ts.bodies }).not.toEqual({ statements: c.statements, bodies: c.bodies })
      }
    })
  }

  test('every listed difference names a command of the corpus', () => {
    const commands = new Set(PARSER_CASES.map(c => c.command))
    for (const command of Object.keys(DIFFERENCES)) expect(commands.has(command)).toBe(true)
  })
})

// Holmes's first review of batch P. Each test pins one finding or one class.
describe('AC2, AC3, AC7: the shapes the first review found misread', () => {
  const shape = (line: string) => statements(line).map(s => [s.name, s.args])

  test('1: a redirect takes only a real operator, so | and & after >&- still separate', () => {
    expect(shape('echo x >&-|zap now')).toEqual([['echo', ['x']], ['zap', ['now']]])
    expect(statements('echo x >&-|zap now')[0]?.redirects).toEqual([{ op: '>&', fd: '', target: '-', isReal: true }])
    expect(statements('true >&-&&zap now').map(s => [s.name, s.isCertain])).toEqual([['true', true], ['zap', false]])
    expect(statements('true 2>&-&zap now').map(s => [s.name, s.isCertain])).toEqual([['true', true], ['zap', true]])
    expect(only('cmd >&- arg')).toMatchObject({ args: ['arg'] })
  })

  test('2: a shell reads its options before the -c script, -- and -o values included', () => {
    for (const line of ["bash -c -- 'zap now'", "bash -o pipefail -c 'zap now'", "bash --norc -c 'zap now'", "sh -c -e 'zap now'", "bash -eo pipefail -c 'zap now'"]) {
      expect(statements(line).at(-1)).toMatchObject({ name: 'zap', args: ['now'], source: 'script' })
    }
    expect(shape('bash script.sh -c x')).toEqual([['bash', ['script.sh', '-c', 'x']]])
    expect(shellScriptOf(['-c', '--', 'a'])).toEqual({ script: 'a', readsStdin: false })
    expect(shellScriptOf(['-c', '-', 'a'])).toEqual({ script: 'a', readsStdin: false })
    expect(shellScriptOf(['-c', '--', '--a'])).toEqual({ script: '--a', readsStdin: false })
    expect(shellScriptOf(['-c'])).toEqual({ script: '', readsStdin: false })
    expect(shellScriptOf(['script.sh'])).toEqual({ readsStdin: false })
    expect(shellScriptOf([])).toEqual({ readsStdin: true })
    expect(shellScriptOf(['-s', 'arg'])).toEqual({ readsStdin: true })
    expect(shellScriptOf(['--rcfile', 'f', '-o', 'x'])).toEqual({ readsStdin: true })
  })

  test('3: bash removes \\` \\\\ and \\$ inside backticks before it reads them', () => {
    expect(statements('echo `echo \\`zap now\\``').map(s => [s.name, s.args, s.depth])).toEqual([
      ['zap', ['now'], 2],
      ['echo', ['$_'], 1],
      ['echo', ['$_'], 0],
    ])
    expect(statements('echo `echo \\$x`')[0]).toMatchObject({ name: 'echo', args: ['$x'] })
  })

  test('4: `function f {` ends the definition, and its body is read, not certain', () => {
    expect(statements('function f { zap now; }; f').map(s => [s.name, s.args, s.isCertain])).toEqual([
      ['function', ['f'], false],
      ['zap', ['now'], false],
      ['f', [], false],
    ])
    expect(shape('function f () { zap; }')).toEqual([['function', ['f']], ['zap', []]])
  })

  test('5: coproc is a keyword before the command', () => {
    expect(only('coproc zap now')).toMatchObject({ name: 'zap', args: ['now'], nameAt: 1, isPlaced: true })
  })

  test('6: a case pattern ) does not close a $( )', () => {
    expect(shape('echo $(case x in x) zap now;; esac)')).toEqual([['case', ['x', 'in', 'x']], ['zap', ['now']], ['echo', ['$_']]])
    // A pattern after its opening ( is text, not a statement.
    expect(shape('echo $(case x in (x) zap;; esac; other)').map(([name]) => name)).toEqual(['case', 'zap', 'other', 'echo'])
    expect(parseShell('echo $(case x in (x) zap;; esac; other)').unknowns).toEqual([])
    // A word that only looks like case opens nothing.
    expect(shape('echo $(echo case x) zap)')).toEqual([['echo', ['case', 'x']], ['echo', ['$_', 'zap']]])
  })

  test('a case pattern ) in a subshell or a nested $( ) does not close the outer $( )', () => {
    expect(shape('echo "$( (case x in x) echo hi;; esac) ; zap )"')).toEqual([
      ['case', ['x', 'in', 'x']],
      ['echo', ['hi']],
      ['zap', []],
      ['echo', ['$_']],
    ])
    expect(shape('echo "$(f() (case x in x) :;; esac) ; zap )"')).toEqual([
      ['f', []],
      ['case', ['x', 'in', 'x']],
      [':', []],
      ['zap', []],
      ['echo', ['$_']],
    ])
    expect(shape('echo "$( (case x in x) :;; esac ); zap)"').at(-2)).toEqual(['zap', []])
    expect(shape('echo "$(echo $(case x in x) :;; esac); zap)"').slice(-2)).toEqual([['zap', []], ['echo', ['$_']]])
  })

  test("a pattern's opening ( and closing ) leave the $( ) depth where the case opened it", () => {
    expect(parseShell('echo $(case x in (x) zap;; esac)').unknowns).toEqual([])
    expect(shape('echo $(case x in (x) zap;; esac)').slice(-2)).toEqual([['zap', []], ['echo', ['$_']]])
    const line = 'echo $(case x in (esac) zap;; y) w;; esac; after)'
    expect(parseShell(line).unknowns).toEqual([])
    expect(shape(line).map(([name]) => name)).toEqual(['case', 'zap', 'w', 'after', 'echo'])
  })

  test('only an esac where a command starts closes the case, and a case after a pattern ) opens one', () => {
    for (const line of ['echo "$(case x in x) echo esac;; y) zap;; esac)"', 'echo "$(case x in x) case y in y) :;; esac;; z) zap;; esac)"']) {
      const parse = parseShell(line)
      expect(parse.statements.map(s => [s.name, s.args]).slice(-2)).toEqual([['zap', []], ['echo', ['$_']]])
      expect(parse.unknowns).toEqual([])
    }
  })

  // A pattern is read as words, as the gate of 77bb2f3 read it, so the gate
  // never finds less: a pattern may show as a statement, which errs toward
  // finding a command, and its substitutions are read.
  test('round 2: a case pattern is read as words, and its substitutions run', () => {
    for (const pattern of ['$(zap now)', '`zap now`', '${y:-$(zap now)}', 'y|$(zap now)', '"$(zap now)"']) {
      const zap = statements(`case x in ${pattern}) ;; esac`).find(s => s.name === 'zap')
      expect(zap).toMatchObject({ args: ['now'], source: 'substitution' })
    }
    expect(shape('case $1 in rm) zap a;; esac')).toEqual([['case', ['$1', 'in', 'rm']], ['zap', ['a']]])
  })

  test('round 3: a substitution before a path is never a plain variable', () => {
    for (const line of ['$(echo a b)x/y c', '`echo a`x/y c', '$((1))x/y c', '"$(echo a)x/y" c']) {
      expect(parseShell(line).unknowns).toContain('expansion')
    }
    for (const line of ['"$HOME/bin/x"', '"${CLAUDE_PLUGIN_ROOT}/scripts/x.sh"']) {
      expect(parseShell(line).unknowns).toEqual([])
    }
    // The mark stays out of the words.
    expect(shape('echo $(date)x')).toEqual([['date', []], ['echo', ['$_x']]])
  })

  test('round 3: an array assignment runs no command, only its substitutions', () => {
    for (const line of ['x=(a b)', 'missing+=("$cmd")', 'arr+=(one two)', 'x=(\n  a\n  b\n)']) {
      const parse = parseShell(line)
      expect(parse.unknowns).toEqual([])
      expect(parse.statements).toHaveLength(1)
      expect(parse.statements[0]).toMatchObject({ nameAt: -1, name: '' })
    }
    expect(statements('x=(a b)')[0]?.assignments).toEqual(['x=(a b)'])
    expect(named('x=($(rm -rf /))')).toContainEqual({ name: 'rm', args: ['-rf', '/'] })
    expect(named('x=(a) zap now')).toContainEqual({ name: 'zap', args: ['now'] })
    // A ( after a word that is no assignment still opens a subshell.
    expect(named('echo x=(zap now)').map(s => s.name)).toContain('zap')
  })

  test('an array assignment after a reserved word runs no command, only its substitutions', () => {
    for (const line of ['x || { a+=("no skills/$w/SKILL.md"); }', 'for w in a; do a+=(zap now); done', 'if x; then a=(zap now); fi', '! a=(zap now)', '{ b=1 a=(zap now); }']) {
      const parse = parseShell(line)
      expect([line, parse.unknowns]).toEqual([line, []])
      expect([line, parse.statements.some(s => s.name === 'zap' || s.name.endsWith('skill.md'))]).toEqual([line, false])
    }
    expect(statements('x || { a+=("no skills/$w/SKILL.md"); }').find(s => s.nameAt === -1)?.assignments).toEqual(['a+=(no skills/$w/SKILL.md)'])
    expect(named('{ a+=("$(zap now)"); }')).toContainEqual({ name: 'zap', args: ['now'] })
    expect(named('for w in a; do a=($(zap now)); done')).toContainEqual({ name: 'zap', args: ['now'] })
    expect(named('{ echo x=(zap now); }').map(s => s.name)).toContain('zap')
    for (const line of ['coproc x=(zap now)', '{ coproc x=(zap now); }']) expect([line, named(line).map(s => s.name)]).toEqual([line, expect.arrayContaining(['zap'])])
  })

  test('round 4: an array or case is closed where its script ends', () => {
    // A heredoc body fed to a shell is a script of its own.
    expect(named('bash <<E\nx=(\nE\nzap now')).toContainEqual({ name: 'zap', args: ['now'] })
    expect(named('bash <<E\ncase x in\nE\n(zap now)')).toContainEqual({ name: 'zap', args: ['now'] })
    expect(parseShell('bash <<E\nx=(\nE\nzap now').unknowns).toContain('compound')
    expect(parseShell('bash <<E\ncase x in\nE\n(zap now)').unknowns).toContain('compound')
    // A quote or substitution left open in a body ends with it, and is unknown.
    for (const [open, unknown] of [["'", 'quote'], ['"', 'quote'], ['$(', 'substitution'], ['`', 'substitution']] as const) {
      const parse = parseShell(`bash <<E\n${open}\nE\n(zap now); echo \\${open.at(-1)}`)
      expect(parse.statements.map(s => [s.name, s.args])).toContainEqual(['zap', ['now']])
      expect(parse.unknowns).toContain(unknown)
    }
    // A nested body is a script of its own as well.
    const nested = parseShell("bash <<E\nbash <<F\n'\nF\nzap now\nE\n(zip)")
    expect(nested.statements.map(s => s.name).filter(name => /^[a-z]+$/.test(name))).toEqual(['bash', 'bash', 'zap', 'zip'])
    expect(nested.unknowns).toContain('quote')
    // State from outside a body comes back after it.
    expect(named('case x in\n a) bash <<E\necho hi\nE\n;;\n (zip)) zap;;\nesac').map(s => s.name)).toEqual(['case', 'bash', 'echo', 'zap'])
    expect(parseShell('case x in\n a) bash <<E\necho hi\nE\n;;\nesac').unknowns).toEqual([])
    // Still open at the end of the text.
    for (const line of ['x=(a b', 'case x in\n a) zap;;', 'case x in a) zap', 'bash <<E\nx=(a']) {
      expect(parseShell(line).unknowns).toContain('compound')
    }
    for (const line of ['x=(a b)', 'case x in a) zap;; esac']) {
      expect(parseShell(line).unknowns).toEqual([])
    }
  })

  test('round 3: a case pattern on its own line is no statement', () => {
    for (const pattern of ['*" $PIN_AGENT "*)', 'foo|bar)', '(pat)']) {
      const parse = parseShell(`case "$x" in\n  ${pattern} zap now ;;\n  other) zip ;;\nesac`)
      expect(parse.unknowns).toEqual([])
      expect(parse.statements.map(s => s.name)).toEqual(['case', 'zap', 'zip'])
    }
    // After ;; on the same line, and in a nested case.
    expect(named('case x in a) zap;; b|c) zip;; esac').map(s => s.name)).toEqual(['case', 'zap', 'zip'])
    expect(named('case x in\n a) case y in\n  b) zap;;\n esac;;\n c) zip;;\nesac').map(s => s.name)).toEqual(['case', 'case', 'zap', 'zip'])
    // A substitution in the pattern is still read.
    expect(named('case x in\n $(zap now)) ;;\nesac')).toContainEqual({ name: 'zap', args: ['now'] })
    // Only a reserved case opens one: a quoted or escaped case is a command.
    for (const head of ['"case"', '\\case', 'echo case']) {
      expect(named(`${head} x in\n(zap now)\n;; esac`)).toContainEqual({ name: 'zap', args: ['now'] })
    }
    // A case after a keyword is reserved, and its own-line patterns are text.
    for (const [open, close] of [['if a; then case', 'fi'], ['while a; do case', 'done'], ['{ case', '}'], ['! case', ''], ['time case', '']]) {
      const parse = parseShell(`${open} "$x" in\n  *" $PIN_AGENT "*) zap now ;;\nesac\n${close}`)
      expect([open, parse.unknowns]).toEqual([open, []])
      expect(parse.statements.map(s => s.name)).toContain('zap')
      expect(parse.statements.some(s => s.name.includes('PIN_AGENT'))).toBe(false)
    }
    // A pattern with no ) before its line ends is read as a command.
    expect(named('case x in\n zap now\n zip | zop\nesac').map(s => s.name)).toEqual(['case', 'zap', 'zip', 'zop'])
    // After esac, words are commands again.
    expect(named('case x in\n a) ;;\nesac\nfoo bar)')).toContainEqual({ name: 'foo', args: ['bar'] })
  })

  test('round 2: a ]] right before an operator ends the test', () => {
    expect(statements('[[ a ]]&&zap now').map(s => [s.name, s.args, s.isCertain])).toEqual([
      ['[[', ['a', ']]'], true],
      ['zap', ['now'], false],
    ])
    expect(shape('[[ a ]]||zap now')).toEqual([['[[', ['a', ']]']], ['zap', ['now']]])
    expect(shape('[[ a ]]|zap now')).toEqual([['[[', ['a', ']]']], ['zap', ['now']]])
    expect(real('[[ a ]]>out')).toEqual([{ op: '>', fd: '', target: 'out', isReal: true }])
    expect(real('[[ a ]]<in')).toEqual([{ op: '<', fd: '', target: 'in', isReal: true }])
    expect(real('[[ a > b ]] && [[ c < d ]]')).toEqual([])
    expect(real('[[ a ]]&&zap > out')).toEqual([{ op: '>', fd: '', target: 'out', isReal: true }])
    expect(real('[[ a ]]||zap > out')).toEqual([{ op: '>', fd: '', target: 'out', isReal: true }])
  })

  test('round 2: text that is not arithmetic is read as commands', () => {
    expect(shape('((zap now))')).toEqual([['zap', ['now']]])
    expect(shape('(( a ; zap now ))').map(([name]) => name)).toContain('zap')
    expect(shape('echo $((zap now))').map(([name]) => name)).toContain('zap')
    expect(shape('echo $[ a ; zap now ]').map(([name]) => name)).toContain('zap')
  })

  test('round 2: only a bare word in command position, with no redirect before it, opens a test', () => {
    for (const line of ['\\[[ a > b', '"[[" a > b', '[\\[ a > b', '> f [[ a > b', '<<< x [[ a > b', 'x=1 [[ a > b', 'echo [[ a > b']) {
      expect(real(line).some(r => r.target === 'b')).toBe(true)
    }
    for (const line of ['if [[ a > b ]]', '! [[ a > b ]]', 'time [[ a > b ]]', 'time -p [[ a > b ]]', 'while [[ a > b ]]; do x; done']) {
      expect(real(line)).toEqual([])
    }
  })

  test('round 2: a word that only looks like case or [[ hides no command', () => {
    for (const line of ['\\case x in|zap now', '"case" x in|zap now', 'c\\ase x in|zap now', '> f case x in\nzap now', '<<< x [[ a || zap now']) {
      expect(statements(line).at(-1)).toMatchObject({ name: 'zap', args: ['now'] })
    }
  })

  test('round 2: coproc NAME { … } runs its body', () => {
    expect(shape('coproc NAME { zap now; }')).toEqual([['zap', ['now']]])
    expect(shape('coproc { zap now; }')).toEqual([['zap', ['now']]])
    expect(only('coproc zap now')).toMatchObject({ name: 'zap', args: ['now'] })
  })

  test('round 2: a regex in a test holds no real redirect', () => {
    expect(real('[[ x =~ (a|b > c) ]]')).toEqual([])
  })

  test('round 2: a word after (( )) is a command, and a redirect stays with it', () => {
    expect(shape('(()) zap now')).toEqual([['((', []], ['zap', ['now']]])
    expect(only('(( x )) > out')).toMatchObject({ name: '((', redirects: [{ op: '>', target: 'out', isReal: true }] })
  })

  test('7: a wrapper that hands its command to a shell is not placed', () => {
    for (const line of ["flock /l -c 'zap now'", "flock /l --command 'zap now'", "sudo -s 'zap now'", 'sudo -i zap', 'sudo --shell zap', 'sudo --login zap']) {
      expect(statements(line)[0]?.isPlaced).toBe(false)
      expect(parseShell(line).unknowns).toEqual(['wrapper'])
    }
    expect(only('flock /l zap now')).toMatchObject({ name: 'zap', isPlaced: true })
  })

  test('8: arithmetic and [[ ]] hold no real redirect and no command', () => {
    for (const line of ['[[ a > b ]]', '[[ a<b ]]', '(( a > b ))', 'echo $(( a > b ))', 'echo "$(( a > b ))"', 'echo $[1>2]', 'echo "$[1>2]"', 'x=$(( 1 << 2 ))']) {
      expect(real(line)).toEqual([])
      expect(parseShell(line).unknowns).toEqual([])
    }
    expect(shape('echo $((1))')).toEqual([['echo', ['$_']]])
    expect(shape('echo "$[1>2]" "$((1>2))"')).toEqual([['echo', ['$_', '$_']]])
    expect(parseShell('echo $((1<<2))').unknowns).toEqual([])
    expect(parseShell('echo $[1<<2]\nzap').unknowns).toEqual([])
    expect(shape('echo $(( $(zap now) + 1 ))')).toEqual([['zap', ['now']], ['echo', ['$_']]])
    expect(statements('(( i > 0 )) && zap').map(s => [s.name, s.isCertain])).toEqual([['((', true], ['zap', false]])
    // A && in a test splits the statement, as the old gate read it, and the
    // test goes on, so its < > stay text.
    expect(statements('if [[ a < b && c > d ]]; then zap; fi').map(s => [s.name, s.args, s.isCertain])).toEqual([
      ['[[', ['a', '<', 'b'], true],
      ['c', ['>', 'd', ']]'], false],
      ['zap', [], false],
    ])
    expect(real('if [[ a < b && c > d ]]; then zap; fi')).toEqual([])
    // A subshell that starts with two parentheses is no arithmetic.
    expect(shape('((cd x) )')).toEqual([['cd', ['x']]])
    // A quoted [[ is a command name, so its > is a redirect.
    expect(real('"[[" a > b')).toEqual([{ op: '>', fd: '', target: 'b', isReal: true }])
    expect(real('[[ a ]] > out')).toEqual([{ op: '>', fd: '', target: 'out', isReal: true }])
  })

  test('9: a shell that reads its script from a pipe or a here-string is flagged, and a heredoc piped in is read', () => {
    const piped = parseShell('cat <<EOF | bash\nzap now\nEOF')
    expect(piped.unknowns).toEqual(['stdin'])
    expect(piped.statements[0]?.heredocs[0]).toMatchObject({ feedsShell: true, body: 'zap now' })
    expect(piped.statements.map(s => [s.name, s.source])).toEqual([['cat', 'line'], ['bash', 'line'], ['zap', 'heredoc']])
    expect(parseShell('echo zap | sh').unknowns).toEqual(['stdin'])
    expect(parseShell('echo zap |& sh -x').unknowns).toEqual(['stdin'])
    const string = parseShell("bash <<< 'zap now'")
    expect(string.unknowns).toEqual(['stdin'])
    expect(string.statements.at(-1)).toMatchObject({ name: 'zap', args: ['now'], source: 'script' })
    for (const line of ['bash script.sh | cat', 'echo x | bash -c y', 'bash <<EOF\nzap\nEOF', 'cat <<EOF | tee x\nzap\nEOF', 'echo | sed s/a/b/']) {
      expect(parseShell(line).unknowns).toEqual([])
    }
    expect(statements('cat <<EOF | tee x\nzap\nEOF')[0]?.heredocs[0]?.feedsShell).toBe(false)
  })

  test('a command name from a variable or a substitution is unknown', () => {
    for (const line of ['$X args', '${X} args', '"$(which zap)" now', '`which zap` now', '/usr/bin/$X now', 'sudo $X now']) {
      expect(parseShell(line).unknowns).toContain('expansion')
    }
    expect(parseShell('zap $X "$(y)"').unknowns).toEqual([])
  })

  test('a trap handler is a nested script that may never run', () => {
    expect(statements("trap 'zap now' EXIT").map(s => [s.name, s.args, s.source, s.isCertain])).toEqual([
      ['trap', ['zap now', 'EXIT'], 'line', true],
      ['zap', ['now'], 'script', false],
    ])
    expect(statements("trap -- 'zap' INT TERM").at(-1)).toMatchObject({ name: 'zap', source: 'script' })
    for (const line of ['trap - INT', 'trap -p', 'trap -l', 'trap INT']) expect(statements(line)).toHaveLength(1)
  })

  test('setsid is a wrapper', () => {
    expect(only('setsid -f zap now')).toMatchObject({ name: 'zap', wrappers: ['setsid'], isPlaced: true })
  })
})

describe('AC6: the commit gate reads through the shared parser', () => {
  test('commit-approval\'s commandsOf is the shell reader\'s', () => {
    expect(commitCommandsOf).toBe(commandsOf)
  })

  test('commandsOf is the words of parseShell\'s lexer, escape marks kept', () => {
    expect(commandsOf("$'\\x67it' push")).toEqual([['git\uE000', 'push']])
    expect(commandsOf('> out; x')).toEqual([['x']])
  })
})

describe('AC7: what the reader cannot read is named, never left out', () => {
  const UNREAD: readonly (readonly [string, string[]])[] = [
    ['echo "open', ['quote']],
    ["echo 'open", ['quote']],
    ["echo $'open", ['quote']],
    ['echo $(open', ['substitution']],
    ['echo `open', ['substitution']],
    ['cat <(open', ['substitution']],
    ['cat <<EOF\nno end', ['heredoc']],
    ['cat <<EOF', ['heredoc']],
    ["$'\\u0067it' push", ['escape']],
    ["$'\\cG'it push", ['escape']],
    ["$'\\x' push", ['escape']],
    ['nice --adj 5 rm x', ['wrapper']],
    ['eval eval eval eval eval git push', ['depth']],
    ['$cmd x', ['expansion']],
    ['${X:-/bin/rm} x', ['expansion']],
    ['${X#a}/bin/rm x', ['expansion']],
    ['/usr/${X}/rm x', ['expansion']],
    ['$(echo /bin)/rm x', ['expansion']],
    // Unquoted, the expansion is split into words.
    ['$P/x y', ['expansion']],
    ['${P}/x y', ['expansion']],
    ['echo x | bash', ['stdin']],
    ['echo $((1', ['substitution']],
    ['echo $[1', ['substitution']],
    ['(( 1', ['substitution']],
    ['echo "$(open', ['quote', 'substitution']],
    ['echo "`open', ['quote', 'substitution']],
    // A $ or backtick the outer shell expands in a -c script or an eval
    // argument: unquoted, or inside "…". The script word is the one marked.
    ['bash -c "echo $X"', ['expansion']],
    ['bash -c "echo `id`"', ['expansion']],
    ['sh -c "echo ${X}"', ['expansion']],
    ['bash -c echo\\ $X', ['expansion']],
    ['bash -o pipefail -c "echo $X"', ['expansion']],
    ['eval "echo $X"', ['expansion']],
    ['eval echo "$X"', ['expansion']],
    ['trap "rm -f $tmp" EXIT', ['expansion']],
    ['trap -- "rm -f $tmp" EXIT', ['expansion']],
    // The middle shell expands X from its environment.
    ['bash -c \'bash -c "echo $X"\'', ['expansion']],
    // A line that takes in outside data and has any arithmetic context.
    ['X=$(cat f); echo $((Y))', ['expansion']],
    ['echo $(( $(cat f) ))', ['expansion']],
    ['read X < f; [[ -n y && X -eq 1 ]]', ['expansion']],
    ['read X < f; [[ -n y && ( X -eq 1 ) ]]', ['expansion']],
    ['read X < f; echo "${s:X}"', ['expansion']],
    ['read X < f; echo "${a[@]:X}"', ['expansion']],
    ['printf -v X %s "$(cat f)"; ((X))', ['expansion']],
    ['read X < f; for ((i=0;i<X;i++)); do :; done', ['expansion']],
    // A name taken from a value: bash evaluates a subscript in it.
    ['read X < f; echo "${!X}"', ['expansion']],
    ['read X < f; read "$X" < g', ['expansion']],
    ['read X < f; printf -v "$X" 1', ['expansion']],
    ['read X < f; unset "$X"', ['expansion']],
    ['read X < f; [[ -v $X ]]', ['expansion']],
    ['read X < f; [ -v "$X" ]', ['expansion']],
    ['read X < f; test -v "$X"', ['expansion']],
    ['read X < f; printf -v"$X" 1', ['expansion']],
    ['read X < f; getopts ab "$X"', ['expansion']],
    ['read X < f; wait -p "$X"', ['expansion']],
    ['read X < f; declare -n R=$X', ['expansion']],
    ['select X in a; do ((REPLY)); done', ['expansion']],
    ['X=$(<f); ((X))', ['expansion']],
    ['echo "${X:-$(cat f)}"; ((Y))', ['expansion']],
    ['X=$(cat f); echo $((X))', ['expansion']],
    ['X=$(cat f); echo "$((X+1))"', ['expansion']],
    ['read X < f; ((X))', ['expansion']],
    ['read -r X < f; echo $[X]', ['expansion']],
    ['X=`cat f`; let X', ['expansion']],
    ['mapfile -t A < f; echo $((A))', ['expansion']],
    ['readarray A < f; echo ${b[A]}', ['expansion']],
    ['read < f; ((REPLY))', ['expansion']],
    ['local X=$(cat f); [[ $X -eq 1 ]]', ['expansion']],
    ['X=$(cat f); declare -i Y=X', ['expansion']],
    ['for X in $(cat f); do echo $((X)); done', ['expansion']],
    // A [ ] subscript bash evaluates: in an expansion, in an assignment name,
    // and in a name argument, quoted or not.
    ['read X < f; echo "${a[X]}"', ['expansion']],
    ['read X < f; a[X]=1', ['expansion']],
    ['read X < f; a[X]+=1', ['expansion']],
    ['read X < f; Y=1 a[X]=1', ['expansion']],
    ['read X < f; declare a[X]=1', ['expansion']],
    ["read X < f; unset 'a[$X]'", ['expansion']],
    ["read X < f; read 'a[$X]' < g", ['expansion']],
    ["read X < f; mapfile -t 'a[$X]' < g", ['expansion']],
    ["read X < f; printf -v 'a[$X]' 1", ['expansion']],
    ["read X < f; printf -v'a[$X]' 1", ['expansion']],
    ["read X < f; test -v 'a[$X]'", ['expansion']],
    ["read X < f; [[ -v 'a[$X]' ]]", ['expansion']],
    ["read X < f; wait -p 'a[$X]'", ['expansion']],
    ["read X < f; getopts ab 'a[$X]'", ['expansion']],
    ['N=$(cat f); echo $((N + 1))', ['expansion']],
    ["read X < f; a=([X]=1)", ['expansion']],
    ["read X < f; a+=([X]=1)", ['expansion']],
    ["read X < f; echo \"${#a[X]}\"", ['expansion']],
    ["read X < f; export 'a[$X]'", ['expansion']],
    ["read X < f; [[ -R 'a[$X]' ]]", ['expansion']],
  ]
  for (const [line, unknowns] of UNREAD) {
    test(`unread: ${JSON.stringify(line)}`, () => {
      expect(parseShell(line).unknowns).toEqual(unknowns)
    })
  }

  test('a whole line has no unknown', () => {
    for (const line of [
      'git status && echo "ok" > out',
      "cat <<'EOF'\nit's\nEOF",
      "echo $'\\x67\\n\\101'",
      'eval eval eval eval git push',
      'bash -c "sudo -u x rm y"',
      // A '…' script, or an escaped $, reaches the inner shell as written.
      "bash -c 'echo $HOME'",
      "bash -c 'for f in *; do echo \"$f\"; done'",
      "eval 'echo $HOME'",
      'bash -c "echo \\$HOME"',
      // A $ outside the script word is not the script's.
      'X=$Y bash -c "ls"',
      "trap 'rm -f \"$tmp\"' EXIT",
      // Arithmetic with no outside data, and outside data with no arithmetic:
      // a test with no numeric operator, and a default that is no offset.
      'i=0; i=$((i+1)); echo $i',
      'n=$(wc -l < f); echo $n',
      'n=$(wc -l < f); [[ -z $n ]]',
      'n=$(wc -l < f); echo "${n:-0}"',
      'read X < f; [ "$X" -eq 1 ]',
      'echo $((2+3))',
      'for ((i=0;i<3;i++)); do echo $i; done',
      'read X < f; [[ $X == y ]]',
      'read X < f; echo "${#X}"',
      // A [ ] bash never evaluates as a subscript: a quoted argument, a
      // glob, or a case pattern.
      "X=$(echo a); echo '[x]'",
      "X=$(gh pr list --jq '.[0].number')",
      "X=$(echo a); tr '[:upper:]' '[:lower:]'",
      'X=$(echo a); case "$X" in [0-9]*) ;; esac',
      "X=$(echo a); grep -E '^[a-z]+$' f",
      "X=$(echo a); sed 's/[ab]/c/' f",
      "X=$(echo a); awk '{print $1}' f",
      'X=$(cat f); ls [abc]*',
      'X=$(cat f); a=(one two)',
      "X=$(echo a); echo '${s:X}'",
      'unset X',
      "read X < f; printf '%s\\n' \"$X\"",
      // A plain variable in front of a literal path names a known command.
      '"$HOME/bin/x" y',
      '"${CLAUDE_PLUGIN_ROOT}/scripts/x.sh" y',
      '"$P"/x y',
      '"${P}"/bin/x y',
    ]) {
      expect(parseShell(line).unknowns).toEqual([])
    }
  })

  test('scripts are read to the depth limit, and not past it', () => {
    expect(statements('eval eval eval eval git push').at(-1)).toMatchObject({ name: 'git', depth: 4 })
    expect(statements('eval eval eval eval eval git push').some(s => s.name === 'git')).toBe(false)
  })

  test("a $'…' delimiter is decoded, and counts as quoted", () => {
    expect(only("cat <<$'EOF'\nhi\nEOF").heredocs[0]).toMatchObject({ delimiter: 'EOF', isQuoted: true, isTerminated: true })
    expect(parseShell("cat <<$'EOF'\nhi\nEOF").unknowns).toEqual([])
    expect(statements("cat <<$'EOF'\nhi\nEOF\nls").map(s => s.name)).toEqual(['cat', 'ls'])
    // An escape the reader keeps undecoded leaves the heredoc open.
    expect(parseShell("cat <<$'E\\qOF'\nhi\nE\\qOF").unknowns).toContain('heredoc')
  })

  test('a substitution in an unquoted body fed to a shell is read, inside quotes too', () => {
    expect(statements("bash <<EOF\necho '`rm -rf /x`'\nEOF").map(s => s.name)).toContain('rm')
    expect(statements("bash <<EOF\necho '$(rm -rf /x)'\nEOF").map(s => s.name)).toContain('rm')
    expect(statements("bash <<'EOF'\necho '`rm -rf /x`'\nEOF").map(s => s.name)).not.toContain('rm')
  })

  test('a $X in an unquoted body fed to a shell is an expansion unknown', () => {
    expect(parseShell("bash <<EOF\necho '$X'\nEOF").unknowns).toContain('expansion')
    expect(parseShell('bash <<EOF\necho ${X}\nEOF').unknowns).toContain('expansion')
    // $((X)) evaluates X, whose array subscript can run a $( ).
    expect(parseShell('bash <<EOF\necho $((X))\nEOF').unknowns).toContain('expansion')
    expect(parseShell('bash <<EOF\necho $(date)\nEOF').unknowns).toContain('expansion')
    expect(parseShell('bash <<EOF\necho hi\nEOF').unknowns).not.toContain('expansion')
    // The outer shell's backslash pass and backticks change the body too.
    expect(parseShell('bash <<EOF\nls re\\set --hard\nEOF').unknowns).toContain('expansion')
    expect(parseShell('bash <<EOF\necho \\`ls\\`\nEOF').unknowns).toContain('expansion')
    expect(parseShell('bash <<EOF\necho `ls`\nEOF').unknowns).toContain('expansion')
    expect(parseShell('bash <<EOF\nl\\\ns\nEOF').unknowns).toContain('expansion')
    expect(parseShell("bash <<'EOF'\necho $X\nEOF").unknowns).not.toContain('expansion')
    expect(parseShell('cat <<EOF\necho $X\nEOF').unknowns).not.toContain('expansion')
  })

  test('source and . with a stdin path, and an escaped shell name, feed a shell', () => {
    for (const line of [
      "source /dev/stdin <<'EOF'\nrm -rf /x\nEOF",
      ". /dev/stdin <<'EOF'\nrm -rf /x\nEOF",
      ". /proc/self/fd/0 <<'EOF'\nrm -rf /x\nEOF",
      "b\\ash <<'EOF'\nrm -rf /x\nEOF",
      "'ba'sh <<'EOF'\nrm -rf /x\nEOF",
    ]) {
      expect(statements(line).map(s => s.name)).toContain('rm')
    }
    expect(statements("source ./x.sh <<'EOF'\nrm -rf /x\nEOF").map(s => s.name)).not.toContain('rm')
    expect(statements("cat /dev/stdin <<'EOF'\nrm -rf /x\nEOF").map(s => s.name)).not.toContain('rm')
  })

  test('an unterminated heredoc is reported unterminated', () => {
    expect(only('cat <<EOF\nno end').heredocs[0]).toMatchObject({ isTerminated: false, body: 'no end' })
    expect(only('cat <<EOF').heredocs[0]).toMatchObject({ isTerminated: false, body: '' })
  })
})

describe('expandingOf: which words of a statement the shell expands', () => {
  const marks = (line: string, at = 0): readonly number[] | undefined => {
    const statement = parseShell(line).statements.at(at)
    return statement === undefined ? undefined : expandingOf(statement)
  }

  test('single quotes, a backslash and $\'…\' expand nothing', () => {
    expect(marks("echo 'a $X' b")).toEqual([])
    expect(marks('echo \\$X')).toEqual([])
    expect(marks("echo $'a $X\\n'")).toEqual([])
  })

  test('an unquoted or double-quoted $, ${…}, $(…) and a backtick expand', () => {
    expect(marks('echo $X "$Y" plain')).toEqual([1, 2])
    expect(marks('echo "${X}" x')).toEqual([1])
    expect(marks('echo "$(date)" `date` x', -1)).toEqual([1, 2])
    expect(marks("echo 'q($o)' \"$O\"")).toEqual([2])
  })

  test('a heredoc body is not a word of the command, quoted or not', () => {
    expect(marks("cat <<'EOF' a\n$X\nEOF")).toEqual([])
    expect(marks('cat <<EOF "$A"\n$X\nEOF')).toEqual([1])
  })

  test('each statement keeps its own marks, and the shape parseShell returns is unchanged', () => {
    expect(marks('a $X; b c', 1)).toEqual([])
    expect(marks('a $X; b "$C"', 1)).toEqual([1])
    expect(Object.keys(parseShell('echo $X').statements[0] ?? {}).sort()).toEqual(
      ['args', 'assignments', 'depth', 'escaped', 'heredocs', 'isCertain', 'isPlaced', 'name', 'nameAt', 'redirects', 'source', 'subcommandAt', 'words', 'wrappers'].sort(),
    )
  })

  test('an index counts from the first word, past assignments, and holds in nested statements', () => {
    expect(marks('A=1 echo $X')).toEqual([2])
    expect(marks('A="$Y" echo x')).toEqual([0])
    const nested = parseShell("bash -c 'A=1 echo plain $X'").statements
    expect(nested.map(st => st.name)).toEqual(['bash', 'echo'])
    expect(nested.map(st => expandingOf(st))).toEqual([[], [3]])
    const substituted = parseShell('echo "$(printf %s $Y)" plain').statements
    expect(substituted.map(st => st.name)).toEqual(['printf', 'echo'])
    expect(substituted.map(st => expandingOf(st))).toEqual([[2], [1]])
  })

  test('decodedOf marks a word with a backslash escape or a $\'…\' string, and nothing else', () => {
    const decoded = (line: string) => decodedOf(parseShell(line).statements[0] as WorkbenchShellStatement)
    expect(decoded("g\\h $'gh' 'q' \"d\" plain")).toEqual([0, 1])
    expect(decoded('echo a\\\nb')).toEqual([])
    expect(decoded("A=\\x echo $'\\x41'")).toEqual([0, 2])
    expect(decodedOf({ ...(parseShell('echo x').statements[0] as WorkbenchShellStatement) })).toBeUndefined()
  })

  test('isLiteralAt holds for a word whose every $ and backtick stands in plain single quotes', () => {
    const literal = (line: string) => {
      const st = parseShell(line).statements.at(-1) as WorkbenchShellStatement
      return st.words.map((_, at) => isLiteralAt(st, at))
    }
    expect(literal("echo 'a $x `y`' q='$id' plain 'it''s $z' \"no dollar\"")).toEqual([true, true, true, true, true, true])
    expect(literal(`echo "$x" "\\$x" \\$x $x $'\\x24x' $"x" '$x'"$y" '$x'$y a\`b\` $(c) "\`d\`"`)).toEqual([true, false, false, false, false, false, false, false, false, false, false, false])
    expect(literal("echo '$(x)' 'a`b`'")).toEqual([true, true, true])
    expect(literal("echo \"'\"$x\"'\"")).toEqual([true, false])
    expect(isLiteralAt({ ...(parseShell("echo 'x'").statements[0] as WorkbenchShellStatement) }, 1)).toBe(false)
  })

  test('globbingOf marks a word with an unquoted glob, brace or zsh pattern character, and nothing else', () => {
    const globbing = (line: string, at = 0) => globbingOf(parseShell(line).statements[at] as WorkbenchShellStatement)
    expect(globbing("ls *.txt 'a*b' \"c?d\" e\\*f {a,b} x^y HEAD~1 ab#c 'p<q' r")).toEqual([1, 5, 6, 7, 8])
    expect(globbing('cat < *.txt > out')).toEqual([])
    expect(globbing('echo a; ls *.c', 1)).toEqual([1])
    expect(globbingOf({ ...(parseShell('ls *').statements[0] as WorkbenchShellStatement) })).toBeUndefined()
  })

  test('holdsGlob finds every glob mark but a leading ~, which is a home folder', () => {
    const words = ['~', '~/x', '~other/x', 'a~b', 'x^y', 'a#b', '*.txt', '{a,b}', 'p<q', 'plain/path']
    expect(words.map(holdsGlob)).toEqual([false, false, false, true, true, true, true, true, true, false])
  })

  test('isDirectoryAlias names the oh-my-zsh aliases that run cd - and cd -N', () => {
    expect(['-', '1', '9', '12', 'cd', '-1', 'a1', ''].map(isDirectoryAlias)).toEqual([true, true, true, true, false, false, false, false])
  })

  test('cdOperandsOf stops reading options at the first operand or --, and leaves an unknown option or a stack entry unread', () => {
    const cases: [string[], string[] | undefined][] = [
      [['/x'], ['/x']], [['-P', '/x'], ['/x']], [['-qL', '/x'], ['/x']], [['--', '-x'], ['-x']], [['-'], ['-']], [[], []],
      [['/repo', '-x'], ['/repo', '-x']], [['/repo', '-/../..'], ['/repo', '-/../..']], [['-x', '/x'], undefined], [['-1'], undefined], [['+2'], undefined],
    ]
    expect(cases.map(([args]) => cdOperandsOf(args))).toEqual(cases.map(([, operands]) => operands))
  })

  test('a { after a closed [[ ]] opens a group, and the statements after a repeat head are not certain', () => {
    const shape = (line: string) => parseShell(line).statements.map(s => [s.name, s.args, s.isCertain])
    expect(shape('if [[ -d a ]] { cd a }; rm -f x')).toEqual([['[[', ['-d', 'a', ']]'], true], ['cd', ['a', '}'], false], ['rm', ['-f', 'x'], false]])
    expect(shape('repeat 0 do\ncd /x\ndone\nrm -f y')).toEqual([['repeat', ['0', 'do'], true], ['cd', ['/x'], false], ['rm', ['-f', 'y'], false]])
  })

  test('movesFolder finds cd, pushd, popd, a cd alias, and a cd behind a zsh precommand modifier', () => {
    const lines = ['cd /x', 'pushd /x', 'popd', '-', '3', 'noglob cd /x', 'repeat 2 cd ..', 'nocorrect pushd /x', 'noglob touch x', 'echo cd', 'touch x']
    expect(lines.map(line => movesFolder(only(line)))).toEqual([true, true, true, true, true, true, true, true, false, false, false])
  })

  test('a statement the reader did not make has no marks', () => {
    const copy = { ...(parseShell('echo $X').statements[0] as WorkbenchShellStatement) }
    expect(expandingOf(copy)).toBeUndefined()
  })
})

describe('a ${…} parameter expansion is one part of its word', () => {
  const shape = (line: string) => statements(line).map(s => [s.name, s.args])

  test('& ; | > and < inside it are text, never a background, separator, pipe or redirect', () => {
    for (const [line, arg] of [
      ['echo ${x//&/and}', '${x//&/and}'],
      ['echo ${x/;/,}', '${x/;/,}'],
      ['echo ${x/|/:}', '${x/|/:}'],
      ['echo ${x/>/}', '${x/>/}'],
      ['echo ${x/</}', '${x/</}'],
    ] as const) {
      const parse = parseShell(line)
      expect(parse.unknowns).toEqual([])
      expect(only(line)).toMatchObject({ name: 'echo', args: [arg], isCertain: true })
      expect(real(line)).toEqual([])
    }
    const assignment = parseShell('out=${v/a/&}')
    expect(assignment.unknowns).toEqual([])
    expect(only('out=${v/a/&}')).toMatchObject({ nameAt: -1, name: '', assignments: ['out=${v/a/&}'], isCertain: true })
    expect(only('echo ${x/>/}').redirects).toEqual([{ op: '>', fd: '', target: '', isReal: false }])
  })

  test('a blank, a newline, a # and a ( ) inside it stay in the word, as bash reads them', () => {
    expect(shape('echo ${x:-a b} c')).toEqual([['echo', ['${x:-a b}', 'c']]])
    expect(shape('echo ${x:-a\nb} c')).toEqual([['echo', ['${x:-a\nb}', 'c']]])
    expect(shape('echo ${x:-a # b} c')).toEqual([['echo', ['${x:-a # b}', 'c']]])
    expect(shape('x=(${a/)/;})')).toEqual([['', []]])
  })

  test('an unclosed ( inside it stays in the word, and a ; after it ends nothing', () => {
    expect(parseShell('echo ${x:-(a;b} c').unknowns).toEqual([])
    expect(only('echo ${x:-(a;b} c')).toMatchObject({ name: 'echo', args: ['${x:-(a;b}', 'c'] })
  })

  test('a <( ) or >( ) inside it is a nested statement, as it is outside one', () => {
    const outside = statements('echo <(zap) c')
    expect(outside.map(s => s.name)).toEqual(['zap', 'echo'])
    for (const [line, name] of [['echo ${x:-<(zap)} c', 'echo'], ['echo ${x:->(zap)} c', 'echo'], ['[[ -n ${x:-<(zap)} ]]', '[[']] as const) {
      const parse = parseShell(line)
      expect(parse.unknowns).toEqual([])
      expect(parse.statements.map(s => s.name)).toEqual(['zap', name])
      expect(parse.statements[0]).toEqual(outside[0])
      expect(real(line)).toEqual([])
    }
    expect(shape('echo ${x:-<(zap)} c')).toEqual([['zap', []], ['echo', ['${x:-$_}', 'c']]])
    expect(shape('echo ${x:-a<b} c')).toEqual([['echo', ['${x:-a<b}', 'c']]])
    expect(shape('echo "${x:-<(zap)}" c')).toEqual([['echo', ['${x:-<(zap)}', 'c']]])
  })

  test('it ends at its own }, past quotes, a backslash and a nested ${…}', () => {
    expect(shape("echo ${x:-'}';y} z")).toEqual([['echo', ['${x:-};y}', 'z']]])
    expect(shape('echo ${x:-"};"} z')).toEqual([['echo', ['${x:-};}', 'z']]])
    expect(shape('echo ${x:-\\};y} z')).toEqual([['echo', ['${x:-};y}', 'z']]])
    expect(shape('echo ${x:-${y}&} z')).toEqual([['echo', ['${x:-${y}&}', 'z']]])
    expect(shape('echo ${x:-${y:-a;b}};zap')).toEqual([['echo', ['${x:-${y:-a;b}}']], ['zap', []]])
  })

  test('a bare { inside it, in double quotes or not, is a substitution unknown, because zsh nests one outside double quotes', () => {
    expect(shape('echo ${x:-{};zap')).toEqual([['echo', ['${x:-{}']], ['zap', []]])
    expect(parseShell('echo ${x:-{};zap').unknowns).toEqual(['substitution'])
    for (const line of [
      'echo ${x:-{} #}; zap',
      'echo "${x:-{} #}"; zap',
      'echo ${x:-a{b}c}',
      'echo "${x:-a{b}c}"',
      'echo ${x:-${y:-{}}}',
      'echo "${x:-${y:-{}}}"',
      'echo $(a ${x:-{}) ; zap',
      'echo ${x:-"a"{}',
      'x=${y:-{}',
    ]) {
      expect(parseShell(line).unknowns).toEqual(['substitution'])
    }
  })

  test('a { that is quoted, escaped, outside it or the one that opens it sets no unknown', () => {
    expect(shape('echo ${x}&zap')).toEqual([['echo', ['${x}']], ['zap', []]])
    for (const line of [
      'echo ${x}&zap',
      'echo ${x:-${y}} z',
      'echo "${x:-${y}}" z',
      'echo ${x:-"{"} z',
      "echo ${x:-'{'} z",
      'echo ${x:-\\{} z',
      'echo "${x:-"{"}" z',
      'echo "${x:-\\{}" z',
      'echo { ${x} }',
      'echo "{${x}}"',
      '{ echo ${x}; }',
    ]) {
      expect(parseShell(line).unknowns).toEqual([])
    }
  })

  test('inside double quotes, a nested quote or \'…\' inside it does not end the string', () => {
    expect(shape('echo "${x:-"a;b"}" c')).toEqual([['echo', ['${x:-a;b}', 'c']]])
    expect(shape('echo "${x:-"}"}" c')).toEqual([['echo', ['${x:-}}', 'c']]])
    expect(shape('echo "${x:-\'}\'}" c')).toEqual([['echo', ["${x:-'}'}", 'c']]])
    expect(shape('echo "${x:-\\}}" c')).toEqual([['echo', ['${x:-\\}}', 'c']]])
    expect(parseShell('echo "${x:-"a b"}" c').unknowns).toEqual([])
  })

  test('a substitution inside it is a nested statement, as it is outside one', () => {
    const outside = statements('echo $(rm -rf y)')
    for (const line of ['echo ${x:-$(rm -rf y)}', 'echo "${x:-$(rm -rf y)}"', 'echo ${x:-`rm -rf y`}', 'echo ${x:-${z:-$(rm -rf y)}}']) {
      const all = statements(line)
      expect(all.map(s => s.name)).toEqual(['rm', 'echo'])
      expect(all[0]).toEqual(outside[0])
      expect(all[1]?.args).toHaveLength(1)
    }
    expect(shape('echo ${x:-$(rm a;zap b)};c')).toEqual([['rm', ['a']], ['zap', ['b']], ['echo', ['${x:-$_}']], ['c', []]])
  })

  test('a } or ) inside it does not close a $( ) around it', () => {
    expect(shape('echo $(a ${x/)/;} b) c')).toEqual([['a', ['${x/)/;}', 'b']], ['echo', ['$_', 'c']]])
    expect(parseShell('echo $(a ${x/)/;} b) c').unknowns).toEqual([])
  })

  test('a << inside it is no heredoc', () => {
    const parse = parseShell('cat <<E ${x/<<F/}\nbody\nE')
    expect(parse.unknowns).toEqual([])
    expect(parse.statements).toHaveLength(1)
    expect(parse.statements[0]?.heredocs.map(doc => [doc.delimiter, doc.body])).toEqual([['E', 'body']])
    expect(parse.statements[0]?.args).toEqual(['${x/<<F/}'])
  })

  test('an unclosed ${ is an unknown, as an unclosed $( is, and never throws', () => {
    expect(parseShell('echo $(x').unknowns).toEqual(['substitution'])
    for (const line of ['echo ${x', 'echo ${x;zap', 'echo ${x:-${y}', 'echo $(a ${x)', 'echo ${', '${']) {
      expect(parseShell(line).unknowns).toContain('substitution')
    }
    expect(shape('echo ${x;zap')).toEqual([['echo', ['${x;zap']]])
    for (const [line, unknowns] of [
      ['echo "${x', ['quote']],
      ['echo "${x:-"a}"', ['quote']],
      ["echo ${x:-'a", ['quote', 'substitution']],
      ["echo \"${x:-'a", ['quote']],
    ] as const) {
      expect(parseShell(line).unknowns).toEqual(unknowns)
    }
    expect(() => commandsOf('echo ${x:-$(', true)).not.toThrow()
  })

  test('on a heredoc line, an unclosed ${ is an unknown beside the unclosed $( form', () => {
    expect(parseShell('cat <<E $(x\nbody\nE').unknowns).toEqual(['substitution'])
    const parse = parseShell('cat <<E ${x\nbody\nE')
    expect(parse.unknowns).toEqual(['heredoc', 'substitution'])
    expect(shape('cat <<E ${x\nbody\nE')).toEqual([['cat', ['${x\nbody\nE']]])
    expect(parse.statements[0]?.heredocs.map(doc => [doc.delimiter, doc.isTerminated])).toEqual([['E', false]])
  })

  test('the frozen compat reading still reads it as the gate of 77bb2f3 did', () => {
    expect(commandsOf('echo ${x/;/ git push}', true)).toEqual([['echo', '${x/'], ['/', 'git', 'push}']])
    expect(commandsOf('echo ${x/;/ git push}')).toEqual([['echo', '${x/;/ git push}']])
    expect(commandsOf('echo $(a ${x/)/;} git push)', true).some(words => words.includes('git'))).toBe(true)
  })

  test("the frozen compat reading's heredoc scanner reads a << inside ${…} as the gate of 77bb2f3 did", () => {
    for (const line of ['cat <<E ${x/<<F/}\nbody\nE', 'cat <<E ${x/<<F/}\nbody\nE\nzap\nF']) {
      expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    }
    expect(commandsOf('cat <<E ${x/<<F/}\nbody\nE\nzap\nF', true)).toEqual([['cat', '${x/']])
  })

  test('the word keeps its expansion marks, so a ${…} command name stays unknown', () => {
    expect(parseShell('${X:-/bin/rm;x} y').unknowns).toEqual(['expansion'])
    expect(expandingOf(only('echo ${x//&/and} plain'))).toEqual([1])
    expect(parseShell('"${P}"/bin/x y').unknowns).toEqual([])
  })
})

describe('$$ is one pair, so a { after it opens no ${…}', () => {
  const shape = (line: string) => statements(line).map(s => [s.name, s.args])

  test('a command after a separator past $${ is a statement of its own', () => {
    for (const line of ['echo $${x; zap; echo }', 'echo "$${x"; zap; echo "}"']) {
      expect(parseShell(line).unknowns).toEqual([])
      expect(shape(line)).toEqual([['echo', ['$${x']], ['zap', []], ['echo', ['}']]])
    }
    expect(parseShell('echo $${x').unknowns).toEqual([])
  })

  test('inside $( ), a $${ does not run the substitution past its )', () => {
    const line = 'echo $(a $${x) ; zap; echo }'
    expect(parseShell(line).unknowns).toEqual([])
    expect(shape(line)).toEqual([['a', ['$${x']], ['echo', ['$_']], ['zap', []], ['echo', ['}']]])
  })

  test('inside ${…}, a $${ opens no nested expansion, so the first } closes it', () => {
    expect(shape('echo ${y:-$${z};zap}')).toEqual([['echo', ['${y:-$${z}']], ['zap}', []]])
    expect(shape('echo $(a ${y:-$${z}) ; zap }')).toEqual([['a', ['${y:-$${z}']], ['echo', ['$_']], ['zap', ['}']]])
    expect(parseShell('echo $(a ${y:-$${z}) ; zap }').unknowns).toEqual(['substitution'])
    expect(parseShell('echo $(a ${y:-$$}) ; zap }').unknowns).toEqual([])
  })

  test('inside a quoted string in ${…} in $( ), a $${ does not hide what follows', () => {
    const line = 'echo $(a ${y:-"$${"};zap) c'
    expect(parseShell(line).unknowns).toEqual([])
    expect(shape(line)).toEqual([['a', ['${y:-$${}']], ['zap', []], ['echo', ['$_', 'c']]])
  })

  test('on a heredoc line, a $${ does not hide the heredoc after it', () => {
    for (const line of ['echo $${x; cat <<E; echo }\nbody\nE', 'echo "$${x"; cat <<E; echo "}"\nbody\nE']) {
      const parse = parseShell(line)
      expect(parse.unknowns).toEqual([])
      expect(parse.statements.map(s => [s.name, s.args])).toEqual([['echo', ['$${x']], ['cat', []], ['echo', ['}']]])
      expect(parse.statements[1]?.heredocs.map(doc => [doc.delimiter, doc.body])).toEqual([['E', 'body']])
    }
  })

  test('a ${…} after a $$ pair is still one expansion', () => {
    expect(shape('echo $$${x;y} c')).toEqual([['echo', ['$$${x;y}', 'c']]])
    expect(shape('echo "$$${x:-"a;b"}" c')).toEqual([['echo', ['$$${x:-a;b}', 'c']]])
    expect(shape('echo $(a $$${x/)/;} b) c')).toEqual([['a', ['$$${x/)/;}', 'b']], ['echo', ['$_', 'c']]])
    expect(shape('echo ${y:-$$${x}};zap')).toEqual([['echo', ['${y:-$$${x}}']], ['zap', []]])
    for (const line of ['echo $$${x;y} c', 'echo "$$${x:-"a;b"}" c', 'echo $(a $$${x/)/;} b) c']) expect(parseShell(line).unknowns).toEqual([])
    const heredoc = parseShell('cat <<E $$${x/<<F/}\nbody\nE')
    expect(heredoc.unknowns).toEqual([])
    expect(heredoc.statements[0]?.heredocs.map(doc => [doc.delimiter, doc.body])).toEqual([['E', 'body']])
    expect(heredoc.statements[0]?.args).toEqual(['$$${x/<<F/}'])
  })

  test('the frozen compat reading is unchanged', () => {
    expect(commandsOf('echo $$(zap)', true).some(words => words.includes('zap'))).toBe(true)
    expect(commandsOf("echo $$'a;b'", true)).toEqual(commandsOf("echo $'a;b'", true).map(words => words.map(w => (w === 'echo' ? w : `$${w}`))))
  })

  test("the frozen compat reading's heredoc scanner reads a $$ and a $${ as the gate of 77bb2f3 did", () => {
    for (const line of ['echo $${x; cat <<E; echo }\nbody\nE', "echo $$'a\\' ; cat <<E\nbody\nE"]) {
      expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    }
    expect(commandsOf('echo $${x; cat <<E; echo }\nbody\nE', true)).toEqual([['echo', '$${x'], ['cat'], ['echo', '}']])
    expect(commandsOf("echo $$'a\\' ; cat <<E\nbody\nE", true)).toEqual([['echo', "$a' ; cat <<E\nbody\nE\uE000"]])
  })

  test("the frozen compat reading's $( ) end reads a $$ as the gate of 77bb2f3 did", () => {
    for (const line of ['echo $(a $${x) ; zap; echo }', "echo $(a $$'\\')'; zap) c"]) {
      expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    }
    expect(commandsOf("echo $(a $$'\\')'; zap) c", true)).toEqual([['a', "$')\uE000"], ['zap'], ['echo', '$_', 'c']])
  })

  test("the frozen compat reading's \"…\" reader reads a $$ and a $${ as the gate of 77bb2f3 did", () => {
    for (const line of ['echo "$${x"; zap', 'echo "$$(zap)"']) {
      expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    }
    expect(commandsOf('echo "$${x"; zap', true)).toEqual([['echo', '$${x'], ['zap']])
    expect(commandsOf('echo "$$(zap)"', true)).toEqual([['zap'], ['echo', '$$_']])
    expect(commandsOf('echo "$$(zap)"')).toEqual([['echo', '$$(zap)']])
  })

  test('an unquoted $$ word stays expanding', () => {
    expect(expandingOf(only('echo $$ a'))).toEqual([1])
  })
})

describe("a ' inside a double-quoted ${…} is an unknown, because bash and zsh read it differently", () => {
  test('the line that zsh runs a hidden command in sets the quote unknown', () => {
    expect(parseShell(`echo "\${x:-'}"; zap; echo "'}"`).unknowns).toEqual(['quote'])
  })

  test('inside $( ), the same shape sets the quote unknown', () => {
    expect(parseShell(`echo $(echo "\${x:-'}"; zap; echo "'}")`).unknowns).toEqual(['quote'])
    expect(parseShell(`echo "$(echo "\${x:-'}"; zap; echo "'}")"`).unknowns).toEqual(['quote'])
  })

  test('on a heredoc line, the same shape sets the quote unknown', () => {
    const parse = parseShell(`cat <<E; echo "\${x:-'}"; zap; echo "'}"\nbody\nE`)
    expect(parse.unknowns).toEqual(['quote'])
    expect(parse.statements[0]?.heredocs.map(doc => [doc.delimiter, doc.body])).toEqual([['E', 'body']])
  })

  test('a nested ${…} in double quotes, or one reached through an unquoted ${…} in $( ), sets it too', () => {
    expect(parseShell(`echo "\${y:-\${x:-'}}"; zap; echo "'}}"`).unknowns).toEqual(['quote'])
    expect(parseShell(`echo "\${y:-"\${x:-'}"}"; zap; echo "'}"`).unknowns).toEqual(['quote'])
    expect(parseShell(`echo $(echo \${y:-"\${x:-'}"}; zap; echo "'}"})`).unknowns).toEqual(['quote'])
  })

  test('a balanced pair sets it too, because zsh still reads the quotes as text', () => {
    expect(parseShell(`echo "\${x:-'a'}" c`).unknowns).toEqual(['quote'])
  })

  test("a > or < inside the '…' sets only the quote unknown, and is no real redirect", () => {
    for (const [line, op] of [[`echo "\${x:-'>f'}"`, '>'], [`echo "\${x:-'<f'}"`, '<']] as const) {
      expect(parseShell(line).unknowns).toEqual(['quote'])
      expect(only(line).redirects).toEqual([{ op, fd: '', target: '', isReal: false }])
    }
  })

  test('a quote that bash and zsh both read the same way sets no unknown', () => {
    for (const line of [`echo \${x:-'}"; zap; echo "'}`, `echo $(echo \${x:-'}'} c)`, `echo "\${x:-"'"}" c`, `echo "a'b" c`, `echo "$(echo \${x:-'a'})"`]) {
      expect(parseShell(line).unknowns).toEqual([])
    }
    expect(statements(`echo \${x:-'}"; zap; echo "'}`).map(s => s.name)).toEqual(['echo'])
  })

  test('the frozen compat reading is unchanged', () => {
    expect(commandsOf(`echo "\${x:-'}"; zap; echo "'}"`, true)).toEqual([['echo', "${x:-'}"], ['zap'], ['echo', "'}"]])
  })
})

describe('a separator inside ${…} or quotes does not end the text a heredoc feeds a shell from', () => {
  const fed = (line: string) => statements(line).flatMap(s => s.heredocs).at(-1)?.feedsShell
  const read = (line: string) => statements(line).map(s => [s.name, s.source])

  test('a ; inside ${…} before a heredoc to bash still feeds bash, as bash <<EOF does', () => {
    expect(fed('bash ${x/;/} <<EOF\nzap\nEOF')).toBe(true)
    expect(read('bash ${x/;/} <<EOF\nzap\nEOF')).toEqual(read('bash <<EOF\nzap\nEOF'))
    expect(read('bash <<EOF\nzap\nEOF')).toEqual([['bash', 'line'], ['zap', 'heredoc']])
  })

  test('an & or | inside ${…}, or a separator inside quotes, does not end it either', () => {
    for (const line of ['bash ${x/&/} <<EOF\nzap\nEOF', 'bash ${x/|/} <<EOF\nzap\nEOF', 'bash "${x/;/}" <<EOF\nzap\nEOF', 'bash "a;b" <<EOF\nzap\nEOF', "bash 'a|b' <<EOF\nzap\nEOF", 'eval "$(a; cat <<EOF\nzap\nEOF\n)"']) {
      expect(fed(line)).toBe(true)
      expect(read(line).map(([name]) => name)).toContain('zap')
    }
  })

  test('a separator outside quotes and ${…} still ends it', () => {
    expect(fed('echo a | bash <<EOF\nzap\nEOF')).toBe(true)
    for (const line of ['cat <<EOF; bash\nzap\nEOF', 'bash x; cat <<EOF\nzap\nEOF', 'bash x & cat <<EOF\nzap\nEOF', 'bash x | cat <<EOF\nzap\nEOF', 'echo ${x/;/}; cat <<EOF\nzap\nEOF', 'bash <<A\nA\ncat <<B\nzap\nB']) {
      expect(fed(line)).toBe(false)
      expect(read(line).map(([name]) => name)).not.toContain('zap')
    }
  })

  test('the frozen compat reading is unchanged', () => {
    expect(commandsOf('bash "a;b" <<EOF\nzap\nEOF', true)).toEqual(commandsOf('bash "a;b" <<EOF\nEOF', true))
  })
})

describe("a heredoc's text starts at a separator that ends the command at its own level", () => {
  const fed = (line: string) => statements(line).flatMap(s => s.heredocs).at(-1)?.feedsShell
  const names = (line: string) => statements(line).map(s => s.name)

  test('the & or | of a redirect does not end it', () => {
    for (const line of ['bash 2>&1 <<EOF\nzap\nEOF', 'bash >&2 <<EOF\nzap\nEOF', 'bash <&0 <<EOF\nzap\nEOF', 'bash &>/dev/null <<EOF\nzap\nEOF', 'bash &>>log <<EOF\nzap\nEOF', 'bash >|out <<EOF\nzap\nEOF']) {
      expect(fed(line)).toBe(true)
      expect(names(line)).toContain('zap')
    }
  })

  test('a separator inside a $( ) or backtick that closed before the operator does not end it', () => {
    for (const line of ['bash $(true;true) <<EOF\nzap\nEOF', 'bash `true;true` <<EOF\nzap\nEOF', 'bash "$(true;true)" <<EOF\nzap\nEOF', 'bash ${x:-$(true;true)} <<EOF\nzap\nEOF']) {
      expect(fed(line)).toBe(true)
      expect(names(line)).toContain('zap')
    }
  })

  test('a heredoc on a group or subshell with a shell inside feeds that shell', () => {
    for (const line of ['{ bash; } <<EOF\nzap\nEOF', '(bash) <<EOF\nzap\nEOF', '(true; bash) <<EOF\nzap\nEOF', '{ true; bash; } <<EOF\nzap\nEOF', '{\nbash\n} <<EOF\nzap\nEOF', '( (bash) ) <<EOF\nzap\nEOF']) {
      expect(fed(line)).toBe(true)
      expect(names(line)).toContain('zap')
    }
  })

  test('a } with a < or ) right after it still closes the group, so the heredoc feeds the shell in it', () => {
    for (const line of ['{ bash; }<<EOF\nzap\nEOF', '( { bash; })<<EOF\nzap\nEOF']) {
      expect(fed(line)).toBe(true)
      expect(names(line)).toEqual(['bash', '', 'zap'])
      expect(parseShell(line).unknowns).toEqual(['stdin'])
    }
    for (const line of ['{ cat; }<<EOF\nzap\nEOF', '( { cat; })<<EOF\nzap\nEOF']) {
      expect(fed(line)).toBe(false)
      expect(names(line)).toEqual(['cat', ''])
      expect(parseShell(line).unknowns).toEqual([])
    }
  })

  test('a separator at its own level still ends it', () => {
    for (const line of ['cat <<EOF; bash\nzap\nEOF', 'bash x; cat <<EOF\nzap\nEOF', 'echo a & cat <<EOF\nzap\nEOF', 'bash x |& cat <<EOF\nzap\nEOF', 'bash x 2>&1; cat <<EOF\nzap\nEOF', '{ bash; }; cat <<EOF\nzap\nEOF', '(bash); cat <<EOF\nzap\nEOF', 'bash {a,b}; cat <<EOF\nzap\nEOF', 'echo }; bash x; cat <<EOF\nzap\nEOF', 'echo "$(bash x; cat <<EOF\nzap\nEOF\n)"', '{ cat; } <<EOF\nzap\nEOF', '(cat) <<EOF\nzap\nEOF']) {
      expect(fed(line)).toBe(false)
      expect(names(line)).not.toContain('zap')
    }
  })

  test('the frozen compat reading is unchanged', () => {
    for (const shape of ['bash 2>&1 <<EOF', 'bash $(true;true) <<EOF', '(bash) <<EOF', '{ bash; } <<EOF']) {
      expect(commandsOf(`${shape}\nzap\nEOF`, true)).toEqual(commandsOf(`${shape}\nEOF`, true))
    }
  })
})

describe('a shell that reads stdin inside a compound is flagged when the line feeds stdin', () => {
  const unknowns = (line: string) => parseShell(line).unknowns
  const heredocs = [
    'for i in 1; do bash; done <<EOF\nrm -rf y\nEOF',
    'if true; then bash; fi <<EOF\nrm -rf y\nEOF',
    'while read l; do bash; done <<EOF\nrm -rf y\nEOF',
    'until false; do bash; done <<EOF\nrm -rf y\nEOF',
    'select x in a; do bash; done <<EOF\nrm -rf y\nEOF',
    'case a in a) bash;; esac <<EOF\nrm -rf y\nEOF',
    '(case a in a) bash;; esac) <<EOF\nrm -rf y\nEOF',
  ]
  const strings = [
    "(bash) <<<'rm -rf y'",
    "{ bash; } <<<'rm -rf y'",
    "if true; then bash; fi <<<'rm -rf y'",
    "if true; then :; else sh -s; fi <<<'rm -rf y'",
    "( { bash; } ) <<<'rm -rf y'",
    "(true; sudo bash) <<<'rm -rf y'",
    "(x=$(bash)) <<<'rm -rf y'",
    "(f() { :; }; bash) <<<'rm -rf y'",
    "(case a in a) :;; esac; bash) <<<'rm -rf y'",
  ]
  const pipes = [
    "printf 'rm -rf y' | (bash)",
    'cat <<EOF | (bash)\nrm -rf y\nEOF',
    "printf 'rm -rf y' | if true; then bash; fi",
    "printf 'rm -rf y' | { true; bash; }",
    "printf 'rm -rf y' | while true; do zsh; done",
  ]

  test('a heredoc on a keyword compound with a shell inside sets the stdin unknown', () => {
    for (const line of heredocs) expect(unknowns(line)).toContain('stdin')
  })

  test('a here-string on a compound with a shell inside sets the stdin unknown', () => {
    for (const line of strings) expect(unknowns(line)).toContain('stdin')
  })

  test('a pipe into a compound with a shell inside sets the stdin unknown', () => {
    for (const line of pipes) expect(unknowns(line)).toContain('stdin')
  })

  test('a heredoc on a group or subshell is still read as the script of the shell in it', () => {
    for (const line of ['(bash) <<EOF\nzap\nEOF', '{ bash; } <<EOF\nzap\nEOF']) {
      expect(unknowns(line)).toEqual(['stdin'])
      expect(statements(line).map(s => s.name)).toContain('zap')
    }
  })

  test('a shell outside any compound keeps its reading', () => {
    expect(unknowns('bash <<EOF\nzap\nEOF')).toEqual([])
    expect(statements('bash <<EOF\nzap\nEOF').map(s => s.name)).toContain('zap')
    expect(unknowns('printf x | bash')).toEqual(['stdin'])
    expect(unknowns('bash <<<x')).toEqual(['stdin'])
  })

  test('a compound with no shell that reads stdin sets no unknown', () => {
    for (const line of ['for i in 1; do cat; done <<EOF\nzap\nEOF', '(cat) <<<x', '{ cat; } <<<x', 'printf x | (cat)', 'printf x | if true; then cat; fi', 'if true; then bash -c y; fi <<<x', '(bash script.sh) <<<x']) {
      expect(unknowns(line)).toEqual([])
    }
  })

  test("a shell with its own heredoc on stdin reads that heredoc, not the compound's stdin", () => {
    for (const line of ['(bash <<EOF\nzap\nEOF\n) <<<x', 'if true; then bash <<-EOF\nzap\nEOF\nfi <<<x', 'printf x | (bash 0<<EOF\nzap\nEOF\n)']) {
      expect(unknowns(line)).toEqual([])
      expect(statements(line).map(s => s.name)).toContain('zap')
    }
    expect(unknowns("(bash 3<<EOF\nzap\nEOF\n) <<<'rm -rf y'")).toContain('stdin')
  })

  test('a compound with a shell inside sets no unknown when nothing on the line feeds stdin', () => {
    for (const line of ['(bash)', '{ bash; }', 'if true; then bash; fi', 'for i in 1; do bash; done', '(bash) > out', '(bash) 2>&1']) {
      expect(unknowns(line)).toEqual([])
    }
  })

  test('a feed on a closed compound still flags a shell after it that reads stdin', () => {
    for (const line of ['(:) <<<x; bash', '{ :; } <<<x; bash', 'if :; then :; fi <<<x; bash', 'for i in 1; do :; done <<<x; bash', 'while :; do :; done <<<x; bash', 'until :; do :; done <<<x; bash', 'select x in a; do :; done <<<x; bash', 'case a in a) :;; esac <<<x; bash', '(case a in a) :;; esac ) <<<x; bash', 'f() { :; }; printf x | cat; bash']) {
      expect(unknowns(line)).toEqual(['stdin'])
    }
  })

  test('a case, a subshell with a case, or an array before a group leaves the shell inside flagged', () => {
    for (const line of ['case a in (a) bash;; esac <<<x', '( case x in a) bash;; esac ) | cat', 'x=(1 2); { bash; } | cat']) {
      expect(unknowns(line)).toEqual(['stdin'])
    }
  })

  test('the frozen compat reading is unchanged', () => {
    for (const line of [...heredocs, ...strings, ...pipes]) {
      expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    }
  })
})

describe('the ${…} end readers reach each branch, and each changes where a $( ) ends', () => {
  const shape = (line: string) => statements(line).map(s => [s.name, s.args])
  const docs = (line: string) => statements(line).flatMap(s => s.heredocs.map(doc => [doc.delimiter, doc.body]))

  test("closingBrace steps past a '…', a \"…\", a backslash, a $'…', a nested ${…}, a $( ) and a backtick", () => {
    for (const [line, expected] of [
      ["echo $(a ${x:-'}'} b) c", [['a', ['${x:-}}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-"}"} b) c', [['a', ['${x:-}}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-\\}} b) c', [['a', ['${x:-}}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-\\})} b) c', [['a', ['${x:-})}', 'b']], ['echo', ['$_', 'c']]]],
      ["echo $(a ${x:-$'}'} b) c", [['a', ['${x:-}}', 'b']], ['echo', ['$_', 'c']]]],
      ["echo $(a ${x:-$'\\'}'} b) c", [['a', ["${x:-'}}", 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-${y}} b) c', [['a', ['${x:-${y}}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-${y})} b) c', [['a', ['${x:-${y})}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-$(zap })} b) c', [['zap', ['}']], ['a', ['${x:-$_}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-`zap }`} b) c', [['zap', ['}']], ['a', ['${x:-$_}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-`zap } \\\\)`} b) c', [['zap', ['}', ')']], ['a', ['${x:-$_}', 'b']], ['echo', ['$_', 'c']]]],
    ] as const) {
      expect(parseShell(line).unknowns).toEqual([])
      expect(shape(line)).toEqual(expected)
    }
  })

  test('closingQuote steps past a backslash, a $$ and a nested ${…}, and ends at its own "', () => {
    for (const [line, expected] of [
      ['echo $(a ${x:-"\\"}"} b) c', [['a', ['${x:-"}}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-"$${"} b) c', [['a', ['${x:-$${}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-"${y:-}}"} b) c', [['a', ['${x:-${y:-}}}', 'b']], ['echo', ['$_', 'c']]]],
      ['echo $(a ${x:-"${y:-"})"}"} b) c', [['a', ['${x:-${y:-})}}', 'b']], ['echo', ['$_', 'c']]]],
    ] as const) {
      expect(parseShell(line).unknowns).toEqual([])
      expect(shape(line)).toEqual(expected)
    }
  })

  test('closingParen reads a ${…} inside a "…", so a ) in it does not end the $( )', () => {
    const line = 'echo $(echo "${x:-")"}"); id'
    expect(parseShell(line).unknowns).toEqual([])
    expect(shape(line)).toEqual([['echo', ['${x:-)}']], ['echo', ['$_']], ['id', []]])
  })

  test("the frozen compat reading's $( ) end reads a ${…} inside a \"…\" as the gate of 77bb2f3 did", () => {
    const line = 'echo $(echo "${x:-")"}"); id'
    expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    expect(commandsOf(line, true)).not.toEqual(commandsOf(line))
  })

  test("the frozen compat reading's $( ) end lets a ) inside a ${…} end the $( ), as the gate of 77bb2f3 did", () => {
    const line = 'echo $(a ${x:-)} b) c'
    expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    expect(commandsOf(line, true)).toEqual([['a', '${x:-'], ['echo', '$_}', 'b'], ['c']])
    expect(commandsOf(line)).toEqual([['a', '${x:-)}', 'b'], ['echo', '$_', 'c']])
  })

  test('a quote left open inside it runs to the end of the text, and is an unknown', () => {
    for (const line of ['echo $(a ${x:-"a} b) c', 'echo $(a ${x:-"a']) {
      expect(parseShell(line).unknowns).toEqual(['quote', 'substitution'])
    }
    expect(shape('echo $(a ${x:-"a} b) c')).toEqual([['a', ['${x:-a} b) c']], ['echo', ['$_']]])
  })

  test("on a heredoc line, a $'…', '…', \"…\" or backtick inside it hides a << from the scanner", () => {
    for (const [line, arg] of [
      ["cat <<E ${x:-$'}<<F'}\nbody\nE", '${x:-}<<F}'],
      ["cat <<E ${x:-$'\\'}<<F'}\nbody\nE", "${x:-'}<<F}"],
      ["cat <<E ${x:-'}<<F'}\nbody\nE", '${x:-}<<F}'],
      ['cat <<E ${x:-"}<<F"}\nbody\nE', '${x:-}<<F}'],
    ] as const) {
      expect(parseShell(line).unknowns).toEqual([])
      expect(shape(line)).toEqual([['cat', [arg]]])
      expect(docs(line)).toEqual([['E', 'body']])
    }
    const tick = 'cat <<E ${x:-`echo }`<<F}\nbody\nE'
    expect(parseShell(tick).unknowns).toEqual([])
    expect(shape(tick)).toEqual([['echo', ['}']], ['cat', ['${x:-$_<<F}']]])
    expect(docs(tick)).toEqual([['E', 'body']])
  })

  test('a ) inside it in an array assignment leaves no unknown', () => {
    expect(parseShell('x=(${a/)/;})').unknowns).toEqual([])
  })
})

describe('a shell that reads its script from stdin is flagged when anything on the line feeds stdin, at any depth', () => {
  const unknowns = (line: string) => parseShell(line).unknowns
  const names = (line: string) => statements(line).map(s => s.name)

  test('a pipe into an outer shell whose -c script runs a shell feeds the inner shell', () => {
    for (const line of ['echo zap | bash -c bash', 'bash -c bash <<<zap']) expect(unknowns(line)).toEqual(['stdin'])
  })

  test('an exec with an input redirect feeds a later shell', () => {
    for (const line of ['exec <<<zap; bash', 'exec 3<<<zap; bash <&3', 'exec 3<f; bash', 'exec -a n cat 3<f; bash']) expect(unknowns(line)).toEqual(['stdin'])
  })

  test('a < from a process substitution feeds the shell or group it stands on', () => {
    for (const line of ['bash < <(echo zap)', 'bash 0< <(echo zap)', '{ bash; } < <(echo zap)']) {
      expect(unknowns(line)).toEqual(['stdin'])
      expect(names(line)).toContain('bash')
    }
  })

  test('a coproc feeds the shell it runs, and any shell after it', () => {
    for (const line of ['coproc bash; echo zap >&"${COPROC[1]}"', 'coproc bash', 'coproc cat; bash', 'if coproc cat; then bash; fi']) {
      expect(unknowns(line)).toContain('stdin')
    }
  })

  test('a pipe on the line feeds a shell inside a $( )', () => {
    expect(unknowns('printf zap | echo $(bash)')).toEqual(['stdin'])
    expect(unknowns('echo $(printf zap | cat); bash')).toEqual(['stdin'])
  })

  test('each input redirect on fd 0 feeds a shell elsewhere on the line', () => {
    for (const line of ['cat <<EOF\nx\nEOF\nbash', 'cat <<-EOF\nx\nEOF\nbash', 'cat <<<x; bash', 'cat < in.txt; bash', 'cat 0<in.txt; bash', 'cat <&3; bash', 'cat <> f; bash', 'cat <&-; bash', "bash -c 'cat <<<x'; bash", "bash -c 'cat <<<x; bash'"]) {
      expect(unknowns(line)).toEqual(['stdin'])
    }
  })

  test('an input redirect on fd 0 written with leading zeros feeds the shell or group it stands on', () => {
    for (const fd of ['00', '000']) {
      for (const line of [`{ bash; } ${fd}<<<'zap'`, `( bash ) ${fd}< <(printf zap)`, `cat ${fd}<in.txt; bash`]) {
        expect(unknowns(line)).toEqual(['stdin'])
        expect(names(line)).toContain('bash')
      }
    }
  })

  test('a shell whose own fd-0 heredoc or plain-file < is written with leading zeros reads it', () => {
    for (const fd of ['00', '000']) {
      expect(unknowns(`cat <<<x; bash ${fd}<<EOF\nzap\nEOF`)).toEqual([])
      expect(names(`cat <<<x; bash ${fd}<<EOF\nzap\nEOF`)).toContain('zap')
      expect(unknowns(`cat <<<x; bash ${fd}< run.sh`)).toEqual([])
      expect(unknowns(`cat <<<x; bash < run.sh ${fd}< /dev/stdin`)).toEqual(['stdin'])
    }
  })

  test('an input redirect on an fd that holds a zero but is not 0 feeds nothing', () => {
    for (const line of ["{ bash; } 01<<<'zap'", "{ bash; } 10<<<'zap'", 'cat 100<in.txt; bash']) {
      expect(unknowns(line)).toEqual([])
    }
  })

  test('an output redirect, an input redirect on another fd, or a shell with a script file feeds nothing', () => {
    for (const line of ['cat > out; bash', 'cat 3<f; bash', 'cat 2>&1; bash', 'exec >out; bash', 'exec 2>&1; bash', 'bash script.sh < in.txt', 'echo x | bash script.sh', 'cat <<<x; bash -c y', 'bash']) {
      expect(unknowns(line)).toEqual([])
    }
  })

  test('a < that bash reads as text inside a ${…} feeds nothing', () => {
    const textual = { op: '<', fd: '', target: '', isReal: false }
    expect(statements('echo ${x/</}; bash').flatMap(s => s.redirects)).toContainEqual(textual)
    expect(unknowns('echo ${x/</}; bash')).toEqual([])
    expect(statements(`echo "\${x:-'<f'}"; bash`).flatMap(s => s.redirects)).toContainEqual(textual)
    expect(unknowns(`echo "\${x:-'<f'}"; bash`)).toEqual(['quote'])
  })

  test('a shell with its own heredoc on fd 0 reads it, on a line that feeds stdin elsewhere too', () => {
    for (const line of ['bash <<EOF\nzap\nEOF', 'bash 0<<-EOF\n\tzap\n\tEOF', 'printf x | cat; bash <<EOF\nzap\nEOF', 'cat <<<x; bash 0<<EOF\nzap\nEOF']) {
      expect(unknowns(line)).toEqual([])
      expect(names(line)).toContain('zap')
    }
  })

  test('a shell whose last fd-0 input is a < from a plain file reads that file, on a line that feeds stdin elsewhere too', () => {
    for (const line of ['bash < run.sh', 'bash 0< run.sh', "bash < 'run.sh'", 'sh <scripts/run.sh', 'bash <&3 < run.sh', 'cat <<<x; bash < run.sh']) {
      expect(unknowns(line)).toEqual([])
    }
  })

  test('a < from a plain file spelled with // or /./, or under a folder that only starts like dev or proc, reads that file', () => {
    for (const line of ['bash < ./run.sh', 'cat <<<x; bash < /tmp/run.sh', 'cat <<<x; bash < //tmp/./run.sh', 'cat <<<x; bash < /devices/run.sh', 'cat <<<x; bash < /tmp/dev/stdin', 'cat <<<x; bash < /procs/0']) {
      expect(unknowns(line)).toEqual([])
    }
  })

  test('a < from any other spelling of a stdin path sets the stdin unknown', () => {
    for (const line of [
      "{ bash < /./dev/stdin; } <<<'x'",
      'printf x | { :; bash < //dev/stdin; }',
      'cat <<<x; bash < /tmp/../dev/stdin',
      'cat <<<x; bash < /d[e]v/stdin',
      'cat <<<x; bash < /proc/thread-self/fd/0',
      'cat <<<x; bash < /dev//stdin',
      'cat <<<x; bash < ///proc/self/fd/0',
    ]) {
      expect(unknowns(line)).toEqual(['stdin'])
    }
  })

  test('a < from a path the reader cannot pin to a plain file sets the stdin unknown', () => {
    for (const target of ['/dev/s*', '/dev/stdi?', '/{dev,x}/stdin', '~/run.sh', '~', '../run.sh', 'a/../../dev/stdin', '/x/link/../run.sh', '/..']) {
      expect(unknowns(`cat <<<x; bash < ${target}`)).toEqual(['stdin'])
    }
  })

  test('a < from a stdin path, a device, a substitution or a variable, or a later fd-0 input, still sets the stdin unknown', () => {
    for (const line of ['bash < /dev/stdin', 'bash < /dev/fd/3', 'bash < /proc/self/fd/0', 'bash < <(echo zap)', 'bash < $(echo run.sh)', 'bash < "$F"', 'bash < `echo run.sh`', 'bash < run.sh <&3', 'bash < run.sh <> f', 'printf x | bash < run.sh', 'bash < run.sh <<<x', 'exec <<<x; bash', 'exec < run.sh; bash']) {
      expect(unknowns(line)).toContain('stdin')
    }
  })

  test('a < with an empty target sets the stdin unknown and does not throw', () => {
    expect(() => parseShell('cat <<<x; bash <')).not.toThrow()
    expect(unknowns('cat <<<x; bash <')).toEqual(['stdin'])
  })

  test('a < on another fd neither replaces the fd-0 file as the script nor stands in for one', () => {
    expect(unknowns('cat <<<x; bash < run.sh 3<f')).toEqual([])
    expect(unknowns('cat <<<x; bash 3< run.sh')).toEqual(['stdin'])
  })

  test('a here-string on the shell is no own heredoc, though a heredoc stands on the subshell around it', () => {
    expect(unknowns('(bash 0<<<x) <<EOF\nzap\nEOF')).toContain('stdin')
  })

  test('the frozen compat reading is unchanged', () => {
    for (const line of ['echo zap | bash -c bash', 'exec 3<<<zap; bash <&3', 'bash < <(echo zap)', 'coproc bash; echo zap >&"${COPROC[1]}"', 'printf zap | echo $(bash)', "{ bash; } 00<<<'zap'", '( bash ) 000< <(printf zap)', 'cat <<<x; bash < /{dev,x}/stdin']) {
      expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    }
  })
})

describe('a shell, source or . whose script operand names stdin reads its script from stdin', () => {
  const unknowns = (line: string) => parseShell(line).unknowns
  const names = (line: string) => statements(line).map(s => s.name)
  const paths = ['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']
  const spellings = ['//dev/stdin', '/./dev/stdin', '/tmp/../dev/stdin', '/d[e]v/stdin', '/dev//fd/0', '/proc/thread-self/fd/0', '/{dev,x}/stdin']
  const fed = [
    "printf 'zap' | bash /dev/stdin",
    "bash /dev/fd/0 <<<'zap'",
    "cat <<'EOF' | sh /proc/self/fd/0\nzap\nEOF",
    "printf 'zap' | source /dev/stdin",
  ]

  test('a shell given a stdin path as its script file reads stdin', () => {
    for (const path of paths) {
      expect(shellScriptOf([path])).toEqual({ readsStdin: true })
      expect(shellScriptOf(['-x', '--', path, 'arg'])).toEqual({ readsStdin: true })
    }
  })

  test('each line that feeds a stdin path sets the stdin unknown', () => {
    for (const line of fed) expect(unknowns(line)).toEqual(['stdin'])
  })

  test('a here-string or a piped heredoc on a shell given a stdin path is read as its script', () => {
    for (const line of fed.slice(1, 3)) expect(names(line)).toContain('zap')
  })

  test('a pipe into each shell, source or . given each stdin path sets the stdin unknown', () => {
    for (const name of ['bash', 'sh -x', 'zsh --', 'source', 'source --', '.']) {
      for (const path of paths) expect(unknowns(`printf zap | ${name} ${path}`)).toEqual(['stdin'])
    }
  })

  test('a source of a stdin path is flagged when a feed stands elsewhere on the line', () => {
    for (const line of ['cat <<<x; source /dev/stdin', 'exec 3<f; . /dev/fd/0', 'source /dev/stdin <<<zap']) expect(unknowns(line)).toEqual(['stdin'])
  })

  test('a stdin path with nothing on the line feeding stdin sets no unknown', () => {
    for (const line of ['bash /dev/stdin', 'source /dev/stdin', '. /proc/self/fd/0']) expect(unknowns(line)).toEqual([])
  })

  test('a pipe into each shell, source or . given any other spelling of a stdin path sets the stdin unknown', () => {
    for (const name of ['bash', 'sh -x', 'source', 'source --', '.']) {
      for (const path of spellings) expect(unknowns(`printf x | { :; ${name} ${path}; }`)).toEqual(['stdin'])
    }
  })

  test('a shell given any other spelling of a stdin path, or a path the reader cannot pin to a plain file, reads stdin', () => {
    for (const path of [...spellings, '/dev/s*', '/dev/stdi?', '~/run.sh', '../run.sh', '/x/link/../run.sh']) {
      expect(shellScriptOf([path])).toEqual({ readsStdin: true })
      expect(shellScriptOf(['-x', '--', path, 'arg'])).toEqual({ readsStdin: true })
    }
  })

  test('a heredoc into a source or a shell given another spelling of a stdin path is read as its script', () => {
    for (const path of spellings) {
      expect(names(`source ${path} <<'EOF'\nrm -rf /x\nEOF`)).toContain('rm')
      expect(names(`cat <<'EOF' | sh ${path}\nzap\nEOF`)).toContain('zap')
    }
    expect(names("source /tmp/dev/stdin <<'EOF'\nrm -rf /x\nEOF")).not.toContain('rm')
  })

  test('a pipe into a shell whose script operand is a brace expansion sets the stdin unknown', () => {
    expect(unknowns('printf x | bash /{dev,x}/stdin')).toEqual(['stdin'])
    expect(unknowns('printf x | bash /tmp/{a,b}.sh')).toEqual(['stdin'])
  })

  test('source - still reads stdin', () => {
    for (const line of ['printf x | source -', 'printf x | . -', 'printf x | source -- -', 'cat <<<x; bash -- -']) expect(unknowns(line)).toEqual(['stdin'])
    expect(names("source - <<'EOF'\nrm -rf /x\nEOF")).toContain('rm')
  })

  test('a script file or a sourced file that is no stdin path keeps its reading', () => {
    for (const line of ['bash script.sh < in.txt', 'source ./env.sh', '. ./env.sh', 'printf x | source ./env.sh', 'printf x | bash ./dev/stdin', 'printf x | bash //tmp/./run.sh', 'printf x | source /devices/env.sh', 'printf x | . /tmp/dev/stdin']) {
      expect(unknowns(line)).toEqual([])
    }
    expect(names('source ./env.sh')).toEqual(['source'])
    expect(names('. ./env.sh')).toEqual(['.'])
  })

  test('the frozen compat reading is unchanged', () => {
    for (const line of [...fed, 'source ./env.sh', '. ./env.sh', 'bash script.sh < in.txt', "source /./dev/stdin <<'EOF'\nrm -rf /x\nEOF", 'printf x | { :; bash //dev/stdin; }', 'printf x | bash /{dev,x}/stdin']) {
      expect(commandsOf(line, true)).toEqual(oracleCommandsOf(line))
    }
  })
})

describe('a ${…} that runs code held in its variable is the expansion unknown', () => {
  test("bash's @P and zsh's (e), (%) and (%%) set the expansion unknown, quoted or not", () => {
    for (const line of [': "${x@P}"', ': "${(e)x}"', ': ${x@P}', ': ${(e)x}', ': "${arr[@]@P}"', ': "${(Pe)x}"', ': ${y:-${x@P}}', ': ${(%%)x}', ': "${(%)x}"', ': ${(%)x}', ': "${(%%)x}"', ': "${(U%)x}"']) {
      expect(parseShell(line).unknowns).toEqual(['expansion'])
    }
  })

  test('an unquoted heredoc body with @P, (e) or (%) sets the expansion unknown, and a quoted one does not', () => {
    expect(parseShell('cat <<EOF\n${x@P}\nEOF').unknowns).toEqual(['expansion'])
    expect(parseShell('cat <<EOF\n${(e)x}\nEOF').unknowns).toEqual(['expansion'])
    expect(parseShell('cat <<EOF\n${(%%)x}\nEOF').unknowns).toEqual(['expansion'])
    expect(parseShell('cat <<EOF\n${(%)x}\nEOF').unknowns).toEqual(['expansion'])
    expect(parseShell("cat <<'EOF'\n${(%%)x}\nEOF").unknowns).toEqual([])
    expect(parseShell("cat <<'EOF'\n${x@P}\nEOF").unknowns).toEqual([])
  })

  test('an @P past a } held in quotes or after a backslash sets the expansion unknown', () => {
    expect(parseShell(`: "\${a['}']@P}"`).unknowns).toEqual(['expansion', 'quote'])
    for (const line of [': ${a[\\}]@P}', `cat <<EOF\n\${a['}']@P}\nEOF`, 'cat <<EOF\n${a[\\}]@P}\nEOF']) {
      expect(parseShell(line).unknowns).toEqual(['expansion'])
      expect(parseShell(line.replace('@P', '')).unknowns).toEqual([])
    }
  })

  test('an @P, (e) or (%) inside arithmetic sets the expansion unknown, and a plain ${…} there does not', () => {
    for (const form of ['echo $(( X ))', '(( X ))', 'echo $[ X ]', 'echo "$(( X ))"']) {
      for (const runs of ['${x@P}', '${(e)x}', '${(%%)x}', '${(%)x}']) expect(parseShell(form.replace('X', runs)).unknowns).toEqual(['expansion'])
      expect(parseShell(form.replace('X', '${x}')).unknowns).toEqual([])
    }
  })

  test('other operators, single quotes and a plain ${…} set no unknown', () => {
    for (const line of [': "${x@Q}"', ': "${x@U}"', ": '${x@P}'", ': "${x}"', ': "${x}"@P}', ': "${e}"', ': ${(U)x}', ': "${(U)x}"', ": '${(%%)x}'", ': ${x%%y}', ': "${x%y}"', 'cat <<EOF\n${(U)x}\nEOF', 'echo $(( ${(U)x} ))']) {
      expect(parseShell(line).unknowns).toEqual([])
    }
  })
})

describe('a word that starts with an unquoted = is the expansion unknown, because zsh reads =tool as the path of the command tool', () => {
  test('a leading = word anywhere in the line, a redirect target and a substitution included', () => {
    for (const line of ['rm -f =git', 'cat =ls', 'echo x =y', '=git push', 'echo ""=ls', "echo ''=ls", 'echo =""ls', 'echo ="ls"', 'echo =\\ls', 'echo \\\n=ls', 'echo x >=ls', 'echo $(rm -f =git)', '[[ /bin/ls == =ls ]]', '[ a == b ]', 'echo ==ls', 'echo =~']) {
      expect([line, parseShell(line).unknowns]).toEqual([line, ['expansion']])
    }
  })

  test('a quoted, escaped or later =, an assignment, a lone = and the = operators of a [[ ]] test read as before', () => {
    const words: readonly (readonly [string, string[]])[] = [
      ["echo '=x'", ['echo', '=x']],
      ['echo "=x"', ['echo', '=x']],
      ['echo \\=x', ['echo', '=x']],
      ['echo a=b', ['echo', 'a=b']],
      ['cmd --opt=x', ['cmd', '--opt=x']],
      ['X=1 cmd', ['X=1', 'cmd']],
      ['[ a = b ]', ['[', 'a', '=', 'b', ']']],
      ['[[ a = b ]]', ['[[', 'a', '=', 'b', ']]']],
      ['[[ a == b ]]', ['[[', 'a', '==', 'b', ']]']],
      ['[[ a =~ b ]]', ['[[', 'a', '=~', 'b', ']]']],
    ]
    for (const [line, command] of words) {
      expect([line, parseShell(line).unknowns, commandsOf(line)]).toEqual([line, [], [command]])
    }
  })
})

describe('a # comment inside a $( ) or a backtick leaves the line with the substitution unknown, because bash and zsh read on past a ) in the comment', () => {
  const SHAPES: readonly ((hidden: string) => string)[] = [
    hidden => `cat <<E\n$(echo # )\n${hidden}\n)\nE`,
    hidden => `cat <<-E\n\t$(echo # )\n\t${hidden}\n\t)\n\tE`,
    hidden => `echo "$(echo # )\n${hidden})"`,
    hidden => `echo $(echo # )\n${hidden})`,
    hidden => `echo $[ $(echo # )\n${hidden}) ]`,
  ]

  test('each confirmed shape, with zap and with git push hidden after the comment', () => {
    for (const shape of SHAPES) {
      for (const hidden of ['zap', 'git push']) {
        const line = shape(hidden)
        expect([line, parseShell(line).unknowns]).toEqual([line, ['substitution']])
      }
    }
  })

  test('control: in the heredoc shapes the reader names no hidden command, so the unknown is all that refuses them', () => {
    for (const shape of SHAPES.slice(0, 2)) expect(commandsOf(shape('git push'))).toEqual([['cat'], ['echo']])
  })

  test('a comment at the start, after an operator or a redirect, in a backtick, a <( ) or a ${…} default, and in a backtick heredoc body', () => {
    for (const line of ['echo $(#)', 'echo $(echo ;#)', 'echo $(cat >#)\nzap)', 'echo `echo # `', 'echo <(echo # )\nzap)', 'echo ${x:-$(echo # )\nzap)}', 'cat <<E\n`echo # `\nE']) {
      expect([line, parseShell(line).unknowns]).toEqual([line, ['substitution']])
    }
  })

  test('the shapes caught before stay caught, and now carry the substitution unknown too', () => {
    for (const line of ['echo $(( $(echo # )\n) + 1 ))', '(( $(echo # )\n) ))', 'echo "$(( $(echo # )\n) ))"', 'bash <<E\n$(echo # )\nzap\n)\nE']) {
      expect([line, parseShell(line).unknowns]).toEqual([line, ['expansion', 'substitution']])
    }
  })

  test('a # after a backslash-newline starts a word, because bash and zsh delete the backslash-newline before they read', () => {
    for (const hidden of ['zap', 'git push']) {
      for (const line of [
        `cat <<E\n$(echo \\\n# )\n${hidden}\n)\nE`,
        `echo "$(echo \\\n# )\n${hidden})"`,
        `echo $(\\\n# )\n${hidden})`,
        `echo $(echo ;\\\n# )\n${hidden})`,
        `echo \`echo \\\n# \``,
        `cat <<E\n\`echo \\\n# \`\nE`,
        `echo <(echo \\\n# )\n${hidden})`,
        `echo $[ $(echo \\\n# )\n${hidden}) ]`,
      ]) {
        expect([line, parseShell(line).unknowns]).toEqual([line, ['substitution']])
      }
    }
  })

  test('control: in the backslash-newline heredoc and double-quote lines the reader names no hidden git push, so the unknown is all that refuses them', () => {
    expect(commandsOf('cat <<E\n$(echo \\\n# )\ngit push\n)\nE')).toEqual([['cat'], ['echo']])
    expect(commandsOf('echo "$(echo \\\n# )\ngit push)"').some(words => words[0] === 'git')).toBe(false)
  })

  test('a # after a backslash-newline inside a word, or after an escaped character, starts no comment and leaves the unknowns as they were', () => {
    const lines: readonly (readonly [string, string[]])[] = [
      ['echo $(echo a\\\n#b)', []],
      ['echo $(echo a\\#b)', []],
      ['echo $(echo x\\ #y)', []],
      ['echo $(echo \\;#y)', []],
      ['echo `echo a\\\n#b`', []],
      ['cat <<E\n$(echo a\\\n#b)\nE', []],
    ]
    for (const [line, unknowns] of lines) expect([line, parseShell(line).unknowns]).toEqual([line, unknowns])
  })

  test('a # that starts no comment leaves the unknowns as they were', () => {
    const lines: readonly (readonly [string, string[]])[] = [
      ['echo $(echo ${#x} $# a#b "#" \'#\' " # " $\'#\' \\#)', []],
      ['echo `echo ${#x} $# a#b "#" \'#\' " # "`', []],
      ['cat <<E\n$(echo "#" ${#x} $# a#b)\nE', []],
      ['echo $(echo $(date)#x) $(echo "$(date)"#y)', []],
      ['echo $(( $(echo $# ${#x}) + 1 ))', ['expansion']],
      ["gh pr create --body \"$(cat <<'EOF'\n## Summary\n- x)\nEOF\n)\"", []],
      ['echo hi # $(\ngit log', []],
    ]
    for (const [line, unknowns] of lines) expect([line, parseShell(line).unknowns]).toEqual([line, unknowns])
  })
})

const BOARD_APPS_BLOCK = [
  '# >>> board-apps >>>',
  'BA_OWNER="${BOARD_OWNER:-}"',
  'BA_MANIFEST="${PLUGIN_MANIFEST:-}"',
  'case "$BA_OWNER" in',
  '  \'\'|-*|*-|*[!A-Za-z0-9-]*) BA_LOGIN=no ;;',
  '  *) BA_LOGIN=yes ;;',
  'esac',
  'if test "$BA_LOGIN" != yes || test "${#BA_OWNER}" -gt 39; then',
  '  echo "❌ \'$BA_OWNER\' is not a GitHub login. No App was checked."',
  '  exit 1',
  'fi',
  'BA_PKG=$(jq -r \'.mcpServers["workbench-board"].args[-1] // "" | ((capture("^\\\\$\\\\{WORKBENCH_BOARD_PACKAGE:-(?<p>.+)\\\\}$") | .p) // .)\' "$BA_MANIFEST" 2>/dev/null)',
  'BA_PKG="${WORKBENCH_BOARD_PACKAGE:-$BA_PKG}"',
  'BA_REF="${BA_PKG#"github:mike-bronner/workbench-board#"}"',
  'case "$BA_PKG" in',
  '  "github:mike-bronner/workbench-board#"*) BA_PINNED=yes ;;',
  '  *) BA_PINNED=no ;;',
  'esac',
  'case "$BA_REF" in',
  '  \'\'|*[!A-Za-z0-9._-]*) BA_PINNED=no ;;',
  'esac',
  'if test "$BA_PINNED" != yes; then',
  '  echo "❌ The plugin does not start workbench-board from a pinned GitHub ref. No App was checked. Update or re-install the plugin."',
  '  exit 1',
  'fi',
  'if ! command -v security >/dev/null 2>&1; then',
  '  echo "❌ security is missing, so the App keys could not be checked."',
  '  exit 1',
  'fi',
  'for BA_APP in build review; do',
  '  security find-generic-password -s workbench-board -a "$BA_APP-app" >/dev/null 2>&1',
  '  BA_RC=$?',
  '  if test "$BA_RC" -eq 0; then',
  '    echo "BOARD_APP $BA_APP present"',
  '  elif test "$BA_RC" -eq 44; then',
  '    echo "BOARD_APP $BA_APP missing: npx -y $BA_PKG init $BA_APP --org $BA_OWNER"',
  '  else',
  '    echo "❌ The Keychain could not be read for the $BA_APP App\'s key. Unlock it, then re-run setup."',
  '    exit 1',
  '  fi',
  'done',
  '# <<< board-apps <<<',
].join('\n')

describe('a : in ${…} is a substring offset only right after the parameter name', () => {
  const OUTSIDE = 'X=$(cat f); P=$X; echo '
  const OFFSETS = ['"${P:1}"', '"${P:1:2}"', '"${P: -1}"', '"${P:(-1)}"', '"${P:$n}"', '"${a[0]:1}"', '"${@:2}"', '"${!P:1}"', '"${!a[0]:1}"', '"${P:-${Q:1}}"', '"${P#${Q:1}}"']
  const PATTERNS = ['"${P#"a:b"}"', '"${P##*:}"', '"${P%:*}"', '"${P%%:*}"', '"${P/:/x}"', '"${P//a:b/c}"']
  const DEFAULTS = ['"${P:-a:b}"', '"${P:=a:b}"', '"${P:+a:b}"', '"${P:?a:b}"', '"${P-a:b}"']

  test('a : in a #, ##, %, %%, / or // pattern or replacement is no arithmetic', () => {
    for (const word of PATTERNS) expect([word, parseShell(OUTSIDE + word).unknowns]).toEqual([word, []])
  })

  test('a : in the value of a :-, :=, :+, :? or - default is no arithmetic', () => {
    for (const word of DEFAULTS) expect([word, parseShell(OUTSIDE + word).unknowns]).toEqual([word, []])
  })

  test('a substring offset on a line that takes in outside data is still refused', () => {
    for (const word of OFFSETS) expect([word, parseShell(OUTSIDE + word).unknowns]).toEqual([word, ['expansion']])
  })

  test('a length ${#P} has no offset, and an indirect ${!P} stays refused by its own rule', () => {
    expect(parseShell(OUTSIDE + '"${#P}"').unknowns).toEqual([])
    expect(parseShell(OUTSIDE + '"${!P}"').unknowns).toEqual(['expansion'])
  })

  test('control: a substring offset with no outside data passes, so the refusal comes from the outside data', () => {
    for (const word of OFFSETS) expect([word, parseShell('P=a; echo ' + word).unknowns]).toEqual([word, []])
  })

  test("the board-apps block of workbench-dev-team's /setup passes", () => {
    expect(parseShell(BOARD_APPS_BLOCK).unknowns).toEqual([])
  })

  test('control: the board-apps block takes in outside data, so an offset added to it is refused', () => {
    expect(parseShell(BOARD_APPS_BLOCK + '\necho "${BA_PKG:1}"').unknowns).toEqual(['expansion'])
  })
})
