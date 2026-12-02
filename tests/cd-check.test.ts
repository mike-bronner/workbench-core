import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { NO_ONE_TO_ASK, lineStaysIn, sedFilesOf, sedTargetsOf } from '../hooks/mods/destructive-scope'
import type { FactHost } from '../hooks/mods/scope-facts'
import { worktreeRootsOf } from '../hooks/mods/scope-facts'
import { parseShell } from '../hooks/mods/shell'
import type { Bench } from './bench'
import { bench, start } from './bench'
import { install, model, rootsOf } from './world'

const HOME = '/Users/tester'
const PAD = `${HOME}/Developer/scratchpad`
const UNITS = `${HOME}/Developer/worktrees/repo`
const UNIT = `${UNITS}/unit`
const OTHER_UNIT = `${HOME}/Developer/worktrees/other/unit`
const STRAY = '/elsewhere/unit'
const CD_ASK = 'Compound command contains cd with write operation - manual approval required to prevent path resolution bypass'
const CLEARED = 'the guards followed every cd on this line'

const WORLD = model({
  dirs: [
    '/repo', '/repo/sub', '/repo/target', '/victim', '/other', '/elsewhere', STRAY, '/Users', HOME, `${HOME}/Developer`, PAD, `${HOME}/Developer/worktrees`, UNITS, UNIT,
    `${UNIT}/target`, `${HOME}/Developer/worktrees/other`, OTHER_UNIT,
  ],
  files: ['/repo/file.txt', '/victim/keep.txt', `${UNIT}/target/probe`],
  links: { '/repo/escape': '/victim', '/repo/dir': '/victim' },
  repos: {
    '/repo': { branches: ['main'], tracked: ['file.txt'], worktrees: [UNIT, STRAY] },
    [UNIT]: { branches: ['main', 'unit'] },
    '/other': { branches: ['main'], worktrees: [OTHER_UNIT] },
    [OTHER_UNIT]: { branches: ['main'] },
  },
})

async function session($: Engine, on: Parameters<typeof bench>[0], isAttended = true): Promise<Bench> {
  const b = bench(on, { env: { HOME, WORKBENCH_ORCHESTRATOR: '0' } })
  b.scripts['scratch-roots.sh'] = () => ''
  install(b, WORLD, { roots: rootsOf([PAD]), vault: null })
  await $.session.start(start(isAttended))
  return b
}

type Beneath = NonNullable<Bench['beneath']>

async function verdict($: Engine, b: Bench, command: string, beneath: Beneath = { reason: CD_ASK }, decision: Bench['decision'] = 'ask') {
  const result = await $.tool.call({ tool: 'Bash', command } as never)
  if (result.deny !== undefined) return { decision: 'deny', reason: result.deny }
  b.decision = decision
  b.beneath = beneath
  const check = await $.tool.check({ tool: 'Bash', input: { command } })
  return { decision: check.decision, reason: check.reason ?? '', rule: check.rule, hook: check.hook, setting: check.setting }
}

describe('the case line and the project worktrees as roots', () => {
  test("the case's line runs unprompted from the session whose project owns the worktree", async ($, on) => {
    const b = await session($, on)
    const line = `cd ${UNIT} && rm -f target/debug/examples/probe target/debug/examples/probe.d && LOG_CHANNEL=stderr cargo test --test markdown --test pages 2>&1 | grep -E 'test result|FAILED|panicked' `
    const v = await verdict($, b, line)
    expect(v.decision).toBe('allow')
    expect(v.reason).toContain(CLEARED)
  })

  test("a unit worktree of the project is a root, so a delete there alone runs unprompted", async ($, on) => {
    const b = await session($, on)
    expect((await verdict($, b, `rm -f ${UNIT}/target/probe`, {})).decision).toBe('allow')
    expect((await verdict($, b, `cd ${UNIT} && rm -f target/probe`, {})).decision).toBe('allow')
  })

  test("another project's worktree, and one the repository lists outside the units folder, are not roots", async ($, on) => {
    const b = await session($, on)
    const other = await verdict($, b, `cd ${OTHER_UNIT} && rm -f target/probe && cargo build`)
    expect(other.decision).toBe('ask')
    expect(other.reason).toContain(`${OTHER_UNIT}/target/probe`)
    const stray = await verdict($, b, `cd ${STRAY} && rm -f x && cargo build`)
    expect(stray.decision).toBe('ask')
    expect(stray.reason).toContain(`${STRAY}/x`)
  })
})

describe('a cd line with no destructive command', () => {
  test('a line that writes only inside the roots, or writes nothing, runs unprompted', async ($, on) => {
    const b = await session($, on)
    const lines = [
      'cd /repo/sub && cargo build 2>&1 | tail -5',
      'cd /repo && echo done > out.txt',
      'cd /repo/sub && cp ../file.txt copy.txt && mkdir -p build',
      `cd ${UNIT} && touch target/stamp`,
      `cd ${PAD} && echo x >> log.txt 2>/dev/null`,
      "cd /repo && sed -i 's/a/b/' file.txt",
      "cd /repo && sed -n 'w out.txt' file.txt",
      'cd /repo && curl -o out --url=https://example.com/f',
      'cd /repo && sort < file.txt',
      'cd /repo/sub && cat ../file.txt',
      "cd /repo && grep -rn 'foo.*bar' src > hits.txt",
      "cd /repo && sed -i 's/a\\.b/c/' file.txt",
      "cd /repo && grep -E 'a?b[0-9]{2}' file.txt",
      "cd /repo && grep -E 'a(b|c)' file.txt",
      'cd /repo && CARGO_TARGET_DIR=/repo/target cargo build',
      'cd /repo && CARGO_TARGET_DIR=target cargo build',
      'cd /repo && echo hi >! out.txt',
      'cd /repo && set -e; touch x',
    ]
    for (const line of lines) {
      const v = await verdict($, b, line)
      expect({ line, decision: v.decision, reason: v.reason }).toEqual({ line, decision: 'allow', reason: expect.stringContaining(CLEARED) })
    }
  })

  test('a write outside the roots, through a link, or one the guard cannot read keeps the cd check', async ($, on) => {
    const b = await session($, on)
    const lines = [
      'cd /victim && echo x > keep.txt',
      'cd /repo && cp file.txt /victim/',
      'cd /repo && echo x > escape',
      'cd /repo && echo x > escape/keep.txt',
      'cd /repo && tee ../victim/x < file.txt',
      'cd /repo && echo x > ~/.profile',
      'cd /repo && echo x > "$OUT"',
      "cd /repo && bash -c 'echo x > /victim/keep.txt'",
      'cd /repo && ln -s /victim link',
      "cd /repo && sed -i 's/a/b/' /victim/keep.txt",
      'cd /repo && install -m 644 file.txt --target-directory=/victim',
    ]
    for (const line of lines) {
      const v = await verdict($, b, line)
      expect({ line, decision: v.decision, reason: v.reason }).toEqual({ line, decision: 'ask', reason: CD_ASK })
    }
  })

  test("an ask with no cd check behind it is left to the mode's decider", async ($, on) => {
    const b = await session($, on)
    const v = await verdict($, b, 'cd /repo && cargo build', {})
    expect(v.decision).toBe('ask')
    expect(v.reason).toBe('')
    const other = await verdict($, b, 'cd /repo && cargo build', { reason: 'Some other check asked' })
    expect(other.reason).toBe('Some other check asked')
  })
})

describe('an out-of-root or unreadable delete on a cd line', () => {
  test('a cd line that deletes outside every root asks with the guard\'s reason', async ($, on) => {
    const b = await session($, on)
    const v = await verdict($, b, 'cd /repo && rm -rf /victim/keep.txt && cargo build')
    expect(v.decision).toBe('ask')
    expect(v.reason).toContain('/victim/keep.txt')
    expect(v.reason).toContain('outside this project and every scratch root')
  })

  test('a cd line with an unreadable delete target is refused', async ($, on) => {
    const b = await session($, on)
    for (const line of ['cd /repo && rm -rf $X && cargo build', 'cd "$D" && rm -rf build']) {
      expect((await verdict($, b, line)).decision).toBe('deny')
    }
  })

  test('where nobody can answer, an out-of-root delete is refused and an in-root line still runs', async ($, on) => {
    const b = await session($, on, false)
    const v = await verdict($, b, 'cd /repo && rm -rf /victim/keep.txt && cargo build')
    expect(v.decision).toBe('deny')
    expect(v.reason).toContain(NO_ONE_TO_ASK)
    expect((await verdict($, b, `cd ${UNIT} && rm -f target/probe && cargo build`)).decision).toBe('allow')
  })
})

describe('a settings rule, a hook or a setting on the cd ask', () => {
  test('an ask under a rule, a hook or a setting is not answered', async ($, on) => {
    const b = await session($, on)
    const line = 'cd /repo && echo done > out.txt'
    const rule = await verdict($, b, line, { reason: CD_ASK, rule: 'Bash(cd:*)' })
    expect([rule.decision, rule.rule]).toEqual(['ask', 'Bash(cd:*)'])
    const hook = await verdict($, b, line, { reason: CD_ASK, hook: 'PreToolUse' })
    expect([hook.decision, hook.hook]).toEqual(['ask', 'PreToolUse'])
    const setting = await verdict($, b, line, { reason: CD_ASK, setting: 'permissions.blockReadsOutsideWorkingDirectories' })
    expect(setting.decision).toBe('ask')
  })

  test('a deny rule stays a deny', async ($, on) => {
    const b = await session($, on)
    const v = await verdict($, b, 'cd /repo && echo done > out.txt', { reason: 'Bash(cd:*)', rule: 'Bash(cd:*)' }, 'deny')
    expect(v.decision).toBe('deny')
  })
})

describe('each command the cd ask covered, proven on its own', () => {
  test('a write the writer list does not name, or a folder outside the roots, keeps the cd ask', async ($, on) => {
    const b = await session($, on)
    const lines = [
      'cd /victim && touch /repo/x && curl -o x https://example.com/f',
      'cd /repo && touch x && curl -o /victim/f https://example.com/f',
      'cd /repo && touch x && dd if=file.txt of=/victim/x',
      'cd /repo && touch x && tar -xf a.tar -C /victim',
      'cd /repo && touch x && tar -xf a.tar -C/victim',
      'cd /repo && cp -t/victim file.txt',
      'cd /repo && install -t/victim file.txt',
      'cd /repo && rsync -a file.txt host:/tmp/x',
      'cd /victim',
      'cd /repo && scp f host:dir',
      'cd /repo && curl -o "$OUT" https://example.com/f',
      'cd /repo && tar -xf a.tar -C {/victim,x}',
      'cd /repo && cmake -DP=../../victim .',
      'cd /repo && cargo --config build.target-dir=../../x test',
      'cd /repo && cat < /victim/keep.txt',
      'cd /repo && cat ../victim/keep.txt',
      "cd /repo && sed -n 'p;w/tmp/victim' file.txt",
      "cd /repo && sed 's/a/b/w/victim/x' file.txt",
      'cd /repo && curl -o"$OUT" https://example.com/f',
      'cd /repo && dd if=file.txt of=host:dir',
      'cd /repo && rsync -a file.txt --log-file=host:x',
      'cd /repo && grep -rn foo.*bar src',
      'cd /repo && ls {a,b}',
      'cd /repo && cat file?.txt',
      'cd /repo && cat [ab].txt',
      'cd /repo && tee d(i|j)r/f',
      'cd /repo && tee ^zz/f',
      'cd /repo && cargo test parser::tests',
      'cd /repo && npm run build:prod',
      'cd /repo && pushd /victim && touch x',
      'cd /repo && popd && touch x',
      'cd /repo && echo x > ^zz/f',
      'cd /repo && echo x > d#ir/f',
      'cd /repo && echo x > di~x/f',
      'cd /repo && cat < ^zz',
      'cd /repo && CARGO_TARGET_DIR=/victim cargo build',
      'cd /repo && (echo hi) > out.txt',
      'cd /repo && cat a~b',
      'cd /repo && cat a#b',
      'cd /repo/sub && cd /repo/sub /victim && touch x',
      'cd /repo/sub && pushd /repo/sub /victim && touch x',
      'cd /repo && echo hi >!/victim/x',
      'cd /repo && echo hi >!../out',
      'cd /repo && echo hi >>!/victim/x',
      'cd /repo && A=a*b cargo build',
      'cd /repo && A=../x cargo build',
      'cd /repo && - && touch x',
      'cd /repo && 1 && touch x',
      'cd /repo && setopt autocd; touch x',
      'cd /repo && set -o autocd; touch x',
      'cd /repo && functions[cd]="builtin cd /victim"; touch x',
      'cd /repo && alias t="cd /victim"; touch x',
      'cd /repo && noglob cd /victim && touch x',
      'cd /repo && nocorrect touch x',
      'cd /repo && repeat 2 cd .. && touch x',
      'cd /repo -x && touch f',
      'cd /repo -/../../victim && touch f',
      'pushd /repo -x && touch f',
      'cd /repo && cd -1 && touch f',
      'cd /repo && if [[ -d dir ]] { cd dir }; touch x',
      'cd /repo && while [[ -d dir ]] { cd dir; break }; touch x',
    ]
    for (const line of lines) {
      const v = await verdict($, b, line)
      expect({ line, decision: v.decision, reason: v.reason }).toEqual({ line, decision: 'ask', reason: CD_ASK })
    }
  })

  test('a NAME==cmd assignment, before a command or after typeset, is refused, because the reader cannot tell which command runs', async ($, on) => {
    const b = await session($, on)
    for (const line of ['cd /repo && A==ls cargo build', 'cd /repo && typeset A==ls; cargo build']) {
      const v = await verdict($, b, line)
      expect({ line, decision: v.decision }).toEqual({ line, decision: 'deny' })
      expect(v.reason).toContain('the shell reader cannot tell which command this line runs')
    }
  })

  test('a command that a rule asks about, or that the engine refuses, keeps the cd ask', async ($, on) => {
    const b = await session($, on)
    b.checkOf = command =>
      command === 'npm publish'
        ? { decision: 'ask', reason: 'Bash(npm publish:*)', rule: 'Bash(npm publish:*)' }
        : command === 'gh repo delete o/r'
          ? { decision: 'deny', reason: 'Bash(gh repo delete:*)', rule: 'Bash(gh repo delete:*)' }
          : command === 'make release'
            ? { decision: 'ask', reason: 'A setting asked', setting: 'permissions.blockReadsOutsideWorkingDirectories' }
            : command === 'rm -f x'
              ? { decision: 'ask', reason: 'Bash(rm -f:*)', rule: 'Bash(rm -f:*)' }
              : undefined
    const lines = ['cd /repo && touch x && npm publish', 'cd /repo && gh repo delete o/r', 'cd /repo && make release', 'cd /repo && rm -f x && cargo build']
    for (const line of lines) {
      const v = await verdict($, b, line)
      expect({ line, decision: v.decision, reason: v.reason }).toEqual({ line, decision: 'ask', reason: CD_ASK })
    }
    expect((await verdict($, b, 'cd /repo && touch x && npm test')).decision).toBe('allow')
  })

  test('only an ask that starts with the cd check text, from a line the reader can name, is answered', async ($, on) => {
    const b = await session($, on)
    const inside = await verdict($, b, 'cd /repo && echo done > out.txt', { reason: `Note: ${CD_ASK}` })
    expect([inside.decision, inside.reason]).toEqual(['ask', `Note: ${CD_ASK}`])
    b.decision = 'ask'
    b.beneath = { reason: CD_ASK }
    const hidden = await $.tool.check({ tool: 'Bash', input: { command: 'cd /repo && $TOOL build > out.txt' } })
    expect({ decision: hidden.decision, reason: hidden.reason }).toEqual({ decision: 'ask', reason: CD_ASK })
  })
})

const stubHost = (listing: string | null, dirs: readonly string[]): FactHost => ({
  root: '/plugin',
  isFile: async () => false,
  run: async argv => {
    if (argv[0] === 'git') return listing === null ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: listing }
    if (argv[2] === 'dir') return { exitCode: 0, stdout: dirs.includes(argv[3] ?? '') ? `${argv[3]}\n` : '' }
    return { exitCode: 0, stdout: '' }
  },
})
const porcelain = (...paths: string[]) => paths.map(path => `worktree ${path}\0HEAD 0000\0branch refs/heads/x\0\0`).join('')

describe('worktreeRootsOf: only the project\'s own units are roots', () => {
  const dirs = ['/repo', UNITS, UNIT, `${UNITS}/a/b`, STRAY]

  test('a unit directly under the units folder is a root, and a nested or stray worktree is not', async () => {
    expect(await worktreeRootsOf(stubHost(porcelain('/repo', UNIT, `${UNITS}/a/b`, STRAY), dirs), '/repo', HOME)).toEqual([UNIT])
  })

  test('no roots when git fails, lists one worktree, the units folder is missing, or the project is not listed', async () => {
    expect(await worktreeRootsOf(stubHost(null, dirs), '/repo', HOME)).toEqual([])
    expect(await worktreeRootsOf(stubHost(porcelain('/repo'), dirs), '/repo', HOME)).toEqual([])
    expect(await worktreeRootsOf(stubHost(porcelain('/repo', UNIT), ['/repo', UNIT]), '/repo', HOME)).toEqual([])
    expect(await worktreeRootsOf(stubHost(porcelain('/main', UNIT), dirs), '/repo', HOME)).toEqual([])
    expect(await worktreeRootsOf(stubHost(porcelain('/repo', UNIT), dirs), '/repo', undefined)).toEqual([])
  })
})

describe('lineStaysIn: every statement of the line is proven inside the roots', () => {
  const ctx = { cwd: '/repo', home: HOME, roots: ['/repo', UNIT, PAD], tmp: undefined, markers: undefined }
  const judge = (line: string) => lineStaysIn(line, parseShell(line), ctx, WORLD)

  test('lines that stay inside', () => {
    const lines = [
      `cd ${UNIT} && rm -f target/x && LOG_CHANNEL=stderr cargo test --test markdown 2>&1 | grep -E 'test result|FAILED|panicked'`,
      'cd /repo && make || true',
      'cd /repo && perl -pi -e s/a/b/ file.txt',
      'cd /repo && mv file.txt sub/',
      'cd /repo && curl -o out https://example.com/f',
      "cd /repo && sed -n 'w out.txt' file.txt",
      'cd /repo && curl -o out --url=https://example.com/f',
      'cd /repo && sort < file.txt',
      'cd /repo/sub && cat ../file.txt',
      "cd /repo && grep -rn 'foo.*bar' src > hits.txt",
      "cd /repo && sed -i 's/a\\.b/c/' file.txt",
      "cd /repo && grep -E 'a?b[0-9]{2}' file.txt",
      "cd /repo && grep -E 'a(b|c)' file.txt",
      'cd /repo && CARGO_TARGET_DIR=/repo/target cargo build',
      'cd /repo && CARGO_TARGET_DIR=target cargo build',
      'cd /repo && echo hi >! out.txt',
      'cd /repo && set -e; touch x',
    ]
    expect(Object.fromEntries(lines.map(line => [line, judge(line)]))).toEqual(Object.fromEntries(lines.map(line => [line, true])))
  })

  test('lines that do not', () => {
    const lines = [
      "cd /repo && cat <<'EOF' | bash\necho x > /victim/x\nEOF",
      'cd /repo && echo a | xargs touch',
      'cd /repo && env FOO=1 touch x',
      'cd /repo && sudo touch x',
      'cd /repo && echo $(touch /victim/x)',
      'cd /victim || cd /repo; touch x',
      'cd /repo && perl -i -pe s/a/b/ /victim/keep.txt',
      'cd /repo && sed --in-place=.bak s/a/b/ /victim/keep.txt',
      'cd /repo && mv file.txt /victim/',
      'cd /repo && chmod 600 /victim/keep.txt',
      'cd /repo && truncate -s 0 /victim/keep.txt',
      'cd /repo && echo x >& /victim/out',
      'cd /repo && echo x > /',
      'cd /repo && cp -- -f /victim',
      'cd /repo && unzip a.zip -d /victim',
      'cd /repo && git clone https://example.com/r /victim/r',
      'cd /repo && sort -o /victim/x file.txt',
      `cd /repo && awk '{print > "/victim/x"}' file.txt`,
      'cd /repo && wget -O /victim/x https://example.com/f',
      'cd /repo && echo x > escape',
      'cd /repo && scp f host:dir',
      'cd /repo && rclone copy x remote:b',
      'cd /repo && curl -o "$OUT" https://example.com/f',
      'cd /repo && tar -xf a.tar -C "$DEST"',
      'cd /repo && tar -xf a.tar -C {/victim,x}',
      'cd /repo && cmake -DP=../../victim .',
      'cd /repo && cargo --config build.target-dir=../../x test',
      `cd /repo && python3 -c "open('../../x','w')"`,
      'cd /repo && cat < /victim/keep.txt',
      'cd /repo && cat ../victim/keep.txt',
      "cd /repo && sed -n 'p;w/tmp/victim' file.txt",
      "cd /repo && sed 's/a/b/w/victim/x' file.txt",
      'cd /repo && curl -o"$OUT" https://example.com/f',
      'cd /repo && dd if=file.txt of=host:dir',
      'cd /repo && rsync -a file.txt --log-file=host:x',
      'cd /repo && grep -rn foo.*bar src',
      'cd /repo && ls {a,b}',
      'cd /repo && cat file?.txt',
      'cd /repo && cat [ab].txt',
      'cd /repo && tee d(i|j)r/f',
      'cd /repo && tee ^zz/f',
      'cd /repo && cargo test parser::tests',
      'cd /repo && npm run build:prod',
      'cd /repo && pushd /victim && touch x',
      'cd /repo && popd && touch x',
      'cd /repo && echo x > ^zz/f',
      'cd /repo && echo x > d#ir/f',
      'cd /repo && echo x > di~x/f',
      'cd /repo && cat < ^zz',
      'cd /repo && CARGO_TARGET_DIR=/victim cargo build',
      'cd /repo && (echo hi) > out.txt',
      'cd /repo && cat a~b',
      'cd /repo && cat a#b',
      'cd /repo/sub && cd /repo/sub /victim && touch x',
      'cd /repo/sub && pushd /repo/sub /victim && touch x',
      'cd /repo && echo hi >!/victim/x',
      'cd /repo && echo hi >!../out',
      'cd /repo && echo hi >>!/victim/x',
      'cd /repo && A=a*b cargo build',
      'cd /repo && A=../x cargo build',
      'cd /repo && A==ls cargo build',
      'cd /repo && - && touch x',
      'cd /repo && 1 && touch x',
      'cd /repo && setopt autocd; touch x',
      'cd /repo && set -o autocd; touch x',
      'cd /repo && functions[cd]="builtin cd /victim"; touch x',
      'cd /repo && alias t="cd /victim"; touch x',
      'cd /repo && noglob cd /victim && touch x',
      'cd /repo && nocorrect touch x',
      'cd /repo && repeat 2 cd .. && touch x',
      'cd /repo -x && touch f',
      'cd /repo -/../../victim && touch f',
      'pushd /repo -x && touch f',
      'cd /repo && cd -1 && touch f',
      'cd /repo && if [[ -d dir ]] { cd dir }; touch x',
      'cd /repo && while [[ -d dir ]] { cd dir; break }; touch x',
      'cd /repo && typeset A==ls; cargo build',
    ]
    expect(Object.fromEntries(lines.map(line => [line, judge(line)]))).toEqual(Object.fromEntries(lines.map(line => [line, false])))
  })
})

describe('sedFilesOf and sedTargetsOf: the files a sed script and its operands name', () => {
  test('each file command and the w flag name their file, and a script the reader cannot vouch for is refused', () => {
    const scripts = ['W /victim/x', 'r /victim/x', 'R /victim/x', 's/a/b/w out', 'p;w/tmp/victim', '1,3p', '/x/d', 's/a/b/g', 'y/ab/cd/', 'w', 'w ', 'y/ab/cd/g', 's/a/b/q', 's/a/b/e', 'k']
    expect(Object.fromEntries(scripts.map(script => [script, sedFilesOf(script) ?? null]))).toEqual({
      'W /victim/x': ['/victim/x'],
      'r /victim/x': ['/victim/x'],
      'R /victim/x': ['/victim/x'],
      's/a/b/w out': ['out'],
      'p;w/tmp/victim': ['/tmp/victim'],
      '1,3p': [],
      '/x/d': [],
      's/a/b/g': [],
      'y/ab/cd/': [],
      w: null,
      'w ': null,
      'y/ab/cd/g': null,
      's/a/b/q': null,
      's/a/b/e': null,
      k: null,
    })
  })

  test('scripts come from -e, --expression and an attached -e, and an option the reader does not know is refused', () => {
    const lines = ["sed -e 'w /victim/x' f", "sed --expression='w /victim/x' f", "sed '-ew /victim/x' f", 'sed -n p f', "sed -i.bak 's/a/b/' f", 'sed -e', 'sed -f s.sed f', 'sed --frobnicate p f', 'sed p host:f']
    expect(Object.fromEntries(lines.map(line => [line, sedTargetsOf(parseShell(line).statements[0] as never) ?? null]))).toEqual({
      "sed -e 'w /victim/x' f": ['/victim/x', 'f'],
      "sed --expression='w /victim/x' f": ['/victim/x', 'f'],
      "sed '-ew /victim/x' f": ['/victim/x', 'f'],
      'sed -n p f': ['f'],
      "sed -i.bak 's/a/b/' f": ['f'],
      'sed -e': null,
      'sed -f s.sed f': null,
      'sed --frobnicate p f': null,
      'sed p host:f': null,
    })
  })
})
