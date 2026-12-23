import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { AGENT_MERGE_REFUSAL, AGENT_RELEASE_REFUSAL, mergesOf } from '../hooks/mods/commit-approval'
import type { Caller } from '../hooks/mods/commit-guard'
import { BUILT_REFUSAL, FAILED_REFUSAL, FORCE_REFUSAL, MERGE_REFUSAL, PLAIN_REFUSAL, SUBAGENT_REFUSAL, TURN_MERGE_REFUSAL, commitVerdict, findOps, isReadOnlyPipeline } from '../hooks/mods/commit-guard'
import { subjectVerdict } from '../hooks/mods/commit-subject'
import { parseShell } from '../hooks/mods/shell'
import type { WorkbenchShellParse } from '../types'
import type { Bench } from './bench'
import { HOME, PERSON, bench, start } from './bench'
import {
  COMMIT_MAIN_PASSES,
  COMMIT_PASSES,
  COMMIT_REFUSALS,
  FED_GH,
  FED_PRINTERS,
  GREP_READS,
  GREP_WRITES,
  QUOTED_GIT,
  RELEASE_SEARCHES,
  REPORTED_SEARCH,
  RUNNER_PUSHES,
  SEARCH_BESIDE_RUNNER,
  SEARCH_THEN_ACTION,
  SEND_LINE_RUNS,
  SENT_TEXT_RUNS,
} from './commit-guard-cases'
import type { CommitLane } from './commit-guard-cases'
import type { Kind } from './commit-guard-parity'
import { CORE_REFUSES, DEV_TEAM_VERDICTS, INTENDED_DIFFERENCES, SOURCE } from './commit-guard-parity'

const CALLERS: Readonly<Record<CommitLane, Caller>> = {
  main: { lane: 'main', isUnattended: false },
  'sub-agent': { lane: 'sub-agent', isUnattended: false },
  pipeline: { lane: 'top-level-agent', isUnattended: true },
}
const LANES: readonly CommitLane[] = ['main', 'sub-agent', 'pipeline']

const verdictOf = (line: string, caller: Caller) => {
  const parse = parseShell(line)
  return commitVerdict(parse, line, caller) ?? subjectVerdict(parse)
}

const KINDS: readonly [Exclude<Kind, 'subject' | 'pass'>, { deny: string }][] = [
  ['force', FORCE_REFUSAL],
  ['merge', MERGE_REFUSAL],
  ['subagent', SUBAGENT_REFUSAL],
  ['plain', PLAIN_REFUSAL],
  ['built', BUILT_REFUSAL],
]

const kindOf = (line: string, caller: Caller): Kind | 'other' => {
  const parse = parseShell(line)
  const verdict = commitVerdict(parse, line, caller)
  if (verdict === undefined) return subjectVerdict(parse) === undefined ? 'pass' : 'subject'
  return KINDS.find(([, refusal]) => refusal.deny === verdict.deny)?.[0] ?? 'other'
}

describe('the commit guard, ported from workbench-dev-team: the spellings review rounds found stay refused', () => {
  for (const [line, lanes] of COMMIT_REFUSALS) {
    test(JSON.stringify(line), () => {
      for (const lane of LANES) {
        const verdict = verdictOf(line, CALLERS[lane])
        const isRefused = verdict?.deny.includes('Commit guard (workbench-core)') ?? false
        expect([lane, isRefused]).toEqual([lane, lanes.includes(lane)])
      }
    })
  }
})

describe('the commit guard: the false positives pass', () => {
  for (const line of [...COMMIT_PASSES, ...GREP_READS]) {
    test(`every lane: ${JSON.stringify(line)}`, () => {
      for (const lane of LANES) expect([lane, verdictOf(line, CALLERS[lane])]).toEqual([lane, undefined])
    })
  }
  for (const line of COMMIT_MAIN_PASSES) {
    test(`the main loop: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS.main)).toBeUndefined()
    })
  }
  for (const line of GREP_WRITES) {
    test(`a search whose output can run is refused for a sub-agent: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toBeDefined()
    })
  }
})

describe('the commit guard: a search beside cd and a printing sed reads its pattern as data', () => {
  test('the line a sub-agent was refused on 2026-11-18 passes in every lane', () => {
    for (const lane of LANES) expect([lane, verdictOf(REPORTED_SEARCH, CALLERS[lane])]).toEqual([lane, undefined])
  })

  test('the line and a search for a release run in the hooks module, which holds the release gate, in the main loop and for a sub-agent', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'look around', wait: false, origin: PERSON })
    expect(await refusalOf($, b, REPORTED_SEARCH)).toBeUndefined()
    expect(await refusalOf($, b, REPORTED_SEARCH, 'a1')).toBeUndefined()
    for (const line of [...GREP_READS, ...RELEASE_SEARCHES]) expect(await refusalOf($, b, line, 'a1')).toBeUndefined()
    expect(await refusalOf($, b, `${RELEASE_SEARCHES[1]}; gh release create v1`, 'a1')).toBe(AGENT_RELEASE_REFUSAL)
  })

  test('the line and a search for a release run in the hooks module, which holds the release gate, for the pipeline', async ($, on) => {
    const b = bench(on, { env: { HOME, WORKBENCH_DEV_TEAM_PIPELINE: '1', CLAUDE_CODE_AGENT: 'watson' } })
    await $.session.start(start(false))
    await $.prompt.submit({ text: 'Item ID: 12', wait: false, origin: { kind: 'sdk' } })
    expect(await refusalOf($, b, REPORTED_SEARCH)).toBeUndefined()
    for (const line of [...GREP_READS, ...RELEASE_SEARCHES]) expect(await refusalOf($, b, line)).toBeUndefined()
    expect(await refusalOf($, b, `${RELEASE_SEARCHES[1]}; gh release create v1`)).toBe(AGENT_RELEASE_REFUSAL)
  })

  for (const [line, action] of SEARCH_THEN_ACTION) {
    test(`a real ${action} after the search stays refused: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(action === 'merge' ? MERGE_REFUSAL : SUBAGENT_REFUSAL)
      if (action === 'merge') expect(verdictOf(line, CALLERS.pipeline)).toEqual(MERGE_REFUSAL)
    })
  }

  test('a real merge or push after the search is refused in the hooks module when nobody asked for it', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'look around', wait: false, origin: PERSON })
    for (const [line] of SEARCH_THEN_ACTION) {
      expect(await refusalOf($, b, line)).toBeDefined()
      expect(await refusalOf($, b, line, 'a1')).toBeDefined()
    }
  })

  test('rg with a zip search runs programs, so its pattern is read as code', () => {
    expect(verdictOf("rg -nz 'git push' f | sed -n 1p", CALLERS['sub-agent'])).toEqual(SUBAGENT_REFUSAL)
    expect(verdictOf("rg --search-zip 'gh pr merge' f", CALLERS['sub-agent'])).toEqual(MERGE_REFUSAL)
    expect(verdictOf("rg -n 'gh pr merge' f", CALLERS['sub-agent'])).toBeUndefined()
  })
})

describe('the commit guard: a printing sed or awk is a reader only as a plain word, and nothing behind xargs is', () => {
  for (const line of FED_PRINTERS) {
    test(`refused for a sub-agent and the pipeline: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(MERGE_REFUSAL)
      expect(verdictOf(line, CALLERS.pipeline)).toEqual(MERGE_REFUSAL)
      expect(verdictOf(line.replaceAll('gh pr merge 5', 'git push'), CALLERS['sub-agent'])).toEqual(SUBAGENT_REFUSAL)
    })
  }

  test('control: the same text fed to a search with no xargs passes', () => {
    expect(verdictOf("echo 'gh pr merge 5' | grep -n x", CALLERS['sub-agent'])).toBeUndefined()
    expect(verdictOf("grep -n 'gh pr merge 5' f; sed -n 1p g", CALLERS['sub-agent'])).toBeUndefined()
  })
})

describe('the commit guard: a gh behind xargs takes words from its input, so it is read as unknown', () => {
  for (const line of FED_GH) {
    test(`refused for a sub-agent and the pipeline: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(MERGE_REFUSAL)
      expect(verdictOf(line, CALLERS.pipeline)).toEqual(MERGE_REFUSAL)
      expect(verdictOf(line, CALLERS.main)).toEqual(PLAIN_REFUSAL)
    })
  }

  test('control: a git behind xargs keeps its verdict, and a gh with no xargs reads as before', () => {
    expect(verdictOf('echo push | xargs git', CALLERS['sub-agent'])).toEqual(MERGE_REFUSAL)
    expect(verdictOf('echo push | xargs git', CALLERS.main)).toEqual(PLAIN_REFUSAL)
    expect(verdictOf('echo 5 | grep 5; gh pr view 5', CALLERS['sub-agent'])).toBeUndefined()
  })
})

describe('the commit guard: a search beside a sed or awk that runs or writes reads its pattern as code', () => {
  for (const line of SEARCH_BESIDE_RUNNER) {
    test(`refused for a sub-agent and the pipeline: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(MERGE_REFUSAL)
      expect(verdictOf(line, CALLERS.pipeline)).toEqual(MERGE_REFUSAL)
      expect(verdictOf(line.replaceAll('gh pr merge 5', 'git push'), CALLERS['sub-agent'])).toEqual(SUBAGENT_REFUSAL)
    })
  }
})

describe('the commit guard gives workbench-dev-team 0.55.0\'s verdict on its corpus and core\'s, in four lanes', () => {
  const FOUR: readonly Caller[] = [CALLERS.main, CALLERS['sub-agent'], CALLERS.pipeline, { lane: 'sub-agent', isUnattended: true }]
  test('the record covers the hostile corpus and the bash suite', () => {
    expect(DEV_TEAM_VERDICTS.length).toBe(450)
    expect(SOURCE).toBe('workbench-dev-team a4ccfc5b (0.55.0)')
    expect(DEV_TEAM_VERDICTS.some(([, ...kinds]) => kinds.includes('plain'))).toBe(true)
    expect(DEV_TEAM_VERDICTS.some(([, ...kinds]) => kinds.includes('subagent'))).toBe(true)
  })
  for (const [line, ...kinds] of DEV_TEAM_VERDICTS) {
    test(JSON.stringify(line), () => {
      expect(INTENDED_DIFFERENCES.some(([named]) => named === line)).toBe(false)
      const core = CORE_REFUSES.find(([named]) => named === line)
      expect(FOUR.map(caller => kindOf(line, caller))).toEqual(core === undefined ? kinds : core.slice(1))
    })
  }
  for (const [line, ...kinds] of CORE_REFUSES) {
    test(`a word with an unquoted leading =, which zsh reads as a command's path, that dev-team passes and core refuses: ${JSON.stringify(line)}`, () => {
      expect(DEV_TEAM_VERDICTS.find(([named]) => named === line)?.slice(1)).toEqual(['pass', 'pass', 'pass', 'pass'])
      expect(kinds.some(kind => kind !== 'pass')).toBe(true)
    })
  }
  for (const [line, ...kinds] of INTENDED_DIFFERENCES) {
    test(`an intended difference, a read-only search dev-team refuses and core passes: ${JSON.stringify(line)}`, () => {
      expect(kinds.some(kind => kind !== 'pass')).toBe(true)
      expect(FOUR.map(caller => kindOf(line, caller))).toEqual(['pass', 'pass', 'pass', 'pass'])
    })
  }
})

describe('the commit guard leaves a local merge it can read to the landing gate, and refuses one in program code', () => {
  for (const line of [
    'git merge --no-ff unit/a',
    'git -C /repo merge --no-ff unit/a',
    'git merge origin/main',
    'git merge --continue',
    'git pull --no-ff . unit/a',
    'git -c alias.m=merge m --no-ff unit/a',
    'git merge-base main x',
    'git log --merges',
    'git branch --merged',
  ]) {
    test(`every lane passes it here: ${JSON.stringify(line)}`, () => {
      for (const lane of LANES) expect([lane, verdictOf(line, CALLERS[lane])]).toEqual([lane, undefined])
    })
  }
  for (const line of ["git -c alias.m='!git merge unit/a' m", 'python3 -c "import os; os.system(\'git merge --no-ff unit/a\')"', 'bash -c "git merge --no-ff unit/a"']) {
    test(`a merge the ask rules cannot see is refused in the main loop as a line to run plainly: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS.main)).toBe(PLAIN_REFUSAL)
      expect(verdictOf(line, CALLERS['sub-agent'])).toBe(SUBAGENT_REFUSAL)
    })
  }
})

describe('the commit guard: each refusal names its rule', () => {
  for (const [line, lane, words] of [
    ['git push --force', 'main', 'forces or deletes'],
    ['gh pr merge 5', 'sub-agent', 'does not merge'],
    ['gh pr merge 5', 'pipeline', 'does not merge'],
    ['git commit -m x', 'sub-agent', 'a sub-agent commits and pushes only in plain lines'],
    ['HUSKY=0 git commit -m x', 'main', 'as a plain line'],
    ['"$PY" script.py', 'pipeline', 'a command name the guard cannot read'],
    ['git commit -m x', 'main', 'a commit subject that breaks the git-commit format'],
  ] as const) {
    test(`${lane}: ${line}`, () => {
      expect(verdictOf(line, CALLERS[lane])?.deny).toContain(words)
    })
  }

  test('a hidden commit in the main session is refused with no promise that a plain line asks Mike', () => {
    const deny = verdictOf('env git commit --no-verify -m x', CALLERS.main)?.deny
    expect(deny).toBe(PLAIN_REFUSAL.deny)
    expect(deny).not.toContain('so you are asked')
    expect(deny).not.toContain('prompt Mike')
  })

  test('a plain sub-agent line passes the sub-agent rule, and a force push or a merge is still refused', () => {
    const plain = { ...CALLERS['sub-agent'], isPlainFree: true }
    expect(verdictOf('git commit -m "fix: 🐛 Fix x."', plain)).toBeUndefined()
    expect(verdictOf('git push', plain)).toBeUndefined()
    expect(verdictOf('git push -f', plain)).toBe(FORCE_REFUSAL)
    expect(verdictOf('git push origin :feat', plain)).toBe(FORCE_REFUSAL)
    expect(verdictOf('gh pr merge 5', plain)).toBe(MERGE_REFUSAL)
    expect(verdictOf('git push', CALLERS['sub-agent'])).toBe(SUBAGENT_REFUSAL)
    for (const line of ["bash -c 'git -C /repo merge fix/x'", "node -e 'run(\"git push\")'", 'env git push']) {
      expect([line, verdictOf(line, plain)]).toEqual([line, SUBAGENT_REFUSAL])
    }
  })

  test('the built-name rule meets only an unwatched run', () => {
    expect(verdictOf('"$PY" script.py', { lane: 'main', isUnattended: true })?.deny).toBe(BUILT_REFUSAL.deny)
    expect(verdictOf('"$PY" script.py', { lane: 'top-level-agent', isUnattended: false })).toBeUndefined()
    expect(verdictOf('"$PY" script.py', CALLERS.main)).toBeUndefined()
    expect(verdictOf('"$PY" script.py', { lane: undefined, isUnattended: false })?.deny).toBe(BUILT_REFUSAL.deny)
    expect(verdictOf('g$(echo it) com$(echo mit) -m x', CALLERS.main)).toBeUndefined()
    expect(verdictOf('git commit -m "fix: 🐛 Fix x."', { lane: 'main', isUnattended: true })).toBeUndefined()
  })

  test('a merge pick in an unattended main-session turn lets only a plain gh pr merge past the merge rule', () => {
    const turn: Caller = { lane: 'main', isUnattended: true, isTurnUnattended: true }
    const picked: Caller = { ...turn, isMergePicked: true }
    expect(verdictOf('gh pr merge 12 --squash', turn)).toBe(TURN_MERGE_REFUSAL)
    expect(verdictOf('gh pr merge 12 --squash', picked)).toBeUndefined()
    expect(verdictOf('gh api -X PUT repos/o/r/pulls/12/merge', picked)).toBe(TURN_MERGE_REFUSAL)
    expect(verdictOf('gh api graphql -F query=@q.graphql', picked)).toBe(TURN_MERGE_REFUSAL)
    expect(verdictOf('gh pr merge 12; "$CMD" status', picked)).toBe(TURN_MERGE_REFUSAL)
    expect(verdictOf('"$CMD" status', picked)).toBe(BUILT_REFUSAL)
    expect(verdictOf('env gh pr merge 12', picked)).toBe(PLAIN_REFUSAL)
    expect(verdictOf('gh pr merge 12', { lane: 'main', isUnattended: true })).toBe(MERGE_REFUSAL)
    expect(verdictOf('gh pr merge 12', { lane: 'sub-agent', isUnattended: false, isMergePicked: true })).toBe(MERGE_REFUSAL)
    expect(verdictOf('gh pr merge 12', { lane: 'top-level-agent', isUnattended: true, isMergePicked: true })).toBe(MERGE_REFUSAL)
    expect(verdictOf('gh pr merge 12', { lane: undefined, isUnattended: true, isTurnUnattended: true, isMergePicked: true })).toBe(MERGE_REFUSAL)
  })

  test('a lane the noun cannot give is read as a sub-agent', () => {
    expect(verdictOf('git push', { lane: undefined, isUnattended: false })?.deny).toBe(SUBAGENT_REFUSAL.deny)
  })

  test('a statement not placed is a hidden push, and an open array or case is refused where nobody watches', () => {
    const unplaced = (line: string): WorkbenchShellParse => {
      const parse = parseShell(line)
      return { ...parse, unknowns: [], statements: parse.statements.map(s => ({ ...s, isPlaced: false })) }
    }
    expect(commitVerdict(unplaced('sudo -s git push'), 'sudo -s git push', CALLERS.main)).toEqual(PLAIN_REFUSAL)
    for (const line of ['x=(a $(echo b)', 'case x in\n a) ls ;;']) {
      expect(parseShell(line).unknowns).toEqual(['compound'])
      expect(commitVerdict(parseShell(line), line, CALLERS['sub-agent'])).toEqual(BUILT_REFUSAL)
      expect(commitVerdict(parseShell(line), line, CALLERS.pipeline)).toEqual(BUILT_REFUSAL)
      expect(commitVerdict(parseShell(line), line, CALLERS.main)).toBeUndefined()
    }
    expect(commitVerdict(parseShell('case x in\n a) git push ;;'), 'case x in\n a) git push ;;', CALLERS.main)).toEqual(PLAIN_REFUSAL)
    for (const line of ['x=(a b) ; ls', 'case x in\n a) ls ;;\nesac']) {
      expect(parseShell(line).unknowns).toEqual([])
      expect(commitVerdict(parseShell(line), line, CALLERS['sub-agent'])).toBeUndefined()
    }
  })
})

describe('the commit guard: a read-only grep, rg or sed -n line passes in every lane, whatever words it searches for', () => {
  for (const line of [
    "sed -n '/git push/p' f",
    "sed -n '/gh pr merge/,+5p' f",
    "sed -n -e '/git commit/p' f",
    "sed -n '1,/git push/p' f",
    'sed -nE "/git (push|commit)/=" "$F"',
    "sed -n '/git push/p;/git commit/p' a b",
    "grep -n 'git push' f | awk -F: '{print $1}'",
    "grep -n 'git push' f | awk -F : '{print $1, $2}'",
    "rg -n 'git push' f | sed -n '/commit/p'",
    "grep -rn 'git push' . | sed -n '1,/x/p'",
    "grep -rn 'git push' . --include='*.ts'",
    "rg -n -A3 'gh pr merge' tests",
    "rg -e 'git push' -e 'git commit' f | head -20",
    "grep -rn 'gh pr merge' . 2>/dev/null | column -t | tail -5 | wc -l",
    "rg -n 'git push' f | cut -d: -f1 | sort -u | head -3",
    "grep -oh 'git commit' f | sort | uniq -c | sort -rn",
  ]) {
    test(JSON.stringify(line), () => {
      for (const lane of LANES) expect([lane, verdictOf(line, CALLERS[lane])]).toEqual([lane, undefined])
    })
  }

  for (const line of [
    "sed -n '/git push/e' f",
    "sed -n 's/x/git push/e' f",
    "sed -n '/git push/p' f | sh",
    "sed '/git push/p' f | sh",
    "grep -oh 'git push' f | awk -F: '{system($0)}'",
    "grep -oh 'git push' f | sort -o s.sh; bash s.sh",
    "grep -oh 'git push' f | sed -n '1w s.sh'; bash s.sh",
    "grep -oh 'git push' f | awk '{print > \"s.sh\"}'; bash s.sh",
    "grep -oh 'git push' f | column -t | sh",
    "grep -oh 'git push' f | tee s.sh | head -1; bash s.sh",
    "grep -oh 'git push' f > s.sh; bash s.sh",
    "rg --pre=sh 'git push' f | head -1",
    "awk -F: 'BEGIN{system(\"git push\")}'",
    "bash -c 'git push'",
    'eval "git commit -m x"',
    'env git push',
    'echo "$(git push)"',
    'xargs git commit -m x',
  ]) {
    test(`a search whose script can run, and a commit or push hidden behind a shell, eval, a wrapper or a substitution, stay refused for a sub-agent: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toBeDefined()
    })
  }

  for (const line of ["bash -c 'git push'", 'eval "git commit -m x"', 'env git push', 'echo "$(git push)"', 'HUSKY=0 git commit -m x']) {
    test(`a hidden commit or push stays refused in the main loop: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS.main)).toEqual(PLAIN_REFUSAL)
    })
  }
})

describe('the commit guard: a push after a # comment inside a $( ), which bash and zsh run, is refused in every lane', () => {
  for (const line of [
    'cat <<E\n$(echo # )\ngit push\n)\nE',
    'cat <<-E\n\t$(echo # )\n\tgit push\n\t)\n\tE',
    'echo "$(echo # )\ngit push)"',
    'echo $(echo # )\ngit push)',
    'echo $[ $(echo # )\ngit push) ]',
    'cat <<E\n$(echo \\\n# )\ngit push\n)\nE',
    'echo "$(echo \\\n# )\ngit push)"',
    'echo $(\\\n# )\ngit push)',
  ]) {
    test(JSON.stringify(line), () => {
      expect(verdictOf(line, CALLERS.main)).toEqual(PLAIN_REFUSAL)
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(SUBAGENT_REFUSAL)
      expect(verdictOf(line, CALLERS.pipeline)).toEqual(PLAIN_REFUSAL)
    })
  }
})

async function refusalOf($: Engine, b: Bench, command: string, agentId?: string): Promise<string | undefined> {
  const before = b.calls.length
  const result = await $.tool.call({ tool: 'Bash', command, ...(agentId === undefined ? {} : { agentId }) } as never)
  expect([command, b.calls.length > before]).toEqual([command, result.deny === undefined])
  return result.deny
}

describe('the commit guard: a grep or rg host hides nothing that runs or writes', () => {
  for (const line of [
    'grep "`git push`" f',
    "rg -n x f | sed -n \"/`git commit`/p\"",
    'grep x <(git push)',
    "grep -n 'git push' f | head -1 && git push",
    "grep -n x f | awk '{\"git push\" | getline}'",
    "grep -oh 'git push' f | awk '{print | \"sh\"}'",
    "grep -oh 'git push' f | sed -n 's/a/b/w out'; bash out",
    "rg -z --pre x 'git push' f",
    "grep -oh 'git push' f >&s.sh; bash s.sh",
    "grep -oh 'git push' f 2>&s.sh; bash s.sh",
    "rg --search-zip 'git push' f | sh",
  ]) {
    test(`refused for a sub-agent: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toBeDefined()
    })
  }

  test('a descriptor redirect keeps a pipeline read-only, and a file behind >& or 2>& does not', () => {
    for (const line of ["grep -n 'git push' f >&2", "grep -n 'git push' f 2>&1 | head -1", "grep -n 'git push' f 2>&- | wc -l", "grep -n 'git push' f &>/dev/null"]) {
      expect([line, isReadOnlyPipeline(parseShell(line))]).toEqual([line, true])
    }
    for (const line of ["grep -oh 'git push' f >&s.sh", "grep -oh 'git push' f 2>&s.sh", "grep -oh 'git push' f &>s.sh", "grep -oh 'git push' f > s.sh"]) {
      expect([line, isReadOnlyPipeline(parseShell(line))]).toEqual([line, false])
    }
  })

  test('rg with a zip search, in any short cluster, is not read-only', () => {
    for (const line of ["rg -z 'git push' f", "rg -nz 'git push' f | head", "rg -zn 'git push' f", "rg --search-zip 'git push' f"]) {
      expect([line, isReadOnlyPipeline(parseShell(line))]).toEqual([line, false])
    }
    expect(isReadOnlyPipeline(parseShell("rg -n 'git push' f | head"))).toBe(true)
  })

  for (const line of ['gh api repos/o/r/merges -f base=main -f head=feat', 'gh api -X POST /repos/o/r/merges -f base=main -f head=feat', 'gh api "repos/$R/merges" -f base=main -f head=feat']) {
    test(`the REST branch merge is a merge: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(MERGE_REFUSAL)
      expect(verdictOf(line, CALLERS.pipeline)).toEqual(MERGE_REFUSAL)
    })
  }

  test('a read of other endpoints is not a merge', () => {
    expect(verdictOf('gh api repos/o/r/pulls/5/commits', CALLERS['sub-agent'])).toBeUndefined()
    expect(verdictOf('gh api repos/o/r/merges-report', CALLERS['sub-agent'])).toBeUndefined()
  })
})

const LOOP_READ = "for s in /a/*/stream.jsonl; do jq -r '.x' $s | grep -cE '(curl|git push)( |$)'; done"

describe('the commit guard: a for loop whose body only reads is judged as a read', () => {
  for (const line of [
    LOOP_READ,
    "for s; do grep -n 'git commit' \"$s\"; done",
    "for f in a.ts b.ts; do grep -c 'gh pr merge' \"$f\" | sort -rn; done",
    "for s in /a/*/stream.jsonl; do cat \"$s\" | grep -c 'git push'; done",
  ]) {
    test(`every lane: ${JSON.stringify(line)}`, () => {
      for (const lane of LANES) expect([lane, verdictOf(line, CALLERS[lane])]).toEqual([lane, undefined])
    })
  }

  test('the refused line passes for a sub-agent in the hooks module', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
    expect(await refusalOf($, b, LOOP_READ, 'a1')).toBeUndefined()
  })

  for (const [line, refusal] of [
    ['for s in a b; do git commit -m "$s"; done', SUBAGENT_REFUSAL],
    ['for s in a b; do git push origin "$s"; done', SUBAGENT_REFUSAL],
    ['for p in 1 2; do gh pr merge "$p"; done', MERGE_REFUSAL],
  ] as const) {
    test(`a loop body that commits, pushes or merges stays refused for a sub-agent: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(refusal)
    })
  }

  for (const [line, refusal] of [
    ["for s in a; do python3 -c 'print(\"git push\")'; done", SUBAGENT_REFUSAL],
    ["for s in a; do node x.js | grep 'git push'; done", SUBAGENT_REFUSAL],
    ["for s in a; do jq . \"$s\" | grep 'git push' | bash; done", SUBAGENT_REFUSAL],
    ["for s in a; do jq -r .x \"$s\" | sh; done", BUILT_REFUSAL],
    ['for s in a; do "$CMD" push; done', SUBAGENT_REFUSAL],
    ['for s in a; do echo "$(git push)"; done', SUBAGENT_REFUSAL],
    ['for s in $(git push); do echo "$s"; done', SUBAGENT_REFUSAL],
    ["for ((i = 0; i < 1; i++)); do grep 'git push' f; done", SUBAGENT_REFUSAL],
    ["for s in a; do grep 'git push' \"$s; done", SUBAGENT_REFUSAL],
    ["for s bogus; do grep -n 'git push' f; done", SUBAGENT_REFUSAL],
  ] as const) {
    test(`a loop body that runs anything else, or that the guard cannot read, and a head that is not a plain for NAME in, stay refused for a sub-agent: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toEqual(refusal)
    })
  }

  for (const line of ['for ((i=0;i<1;i++)); do grep x f; done', 'for s bogus; do grep -n x f; done']) {
    test(`a loop that names no commit, push or merge passes, whatever its head: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toBeUndefined()
    })
  }

  test('a loop body on a feature branch that merges a ref built at run time, or makes a commit, is refused for a sub-agent', async ($, on) => {
    const b = bench(on)
    b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'feat/x', originHead: 'main' }
    await $.session.start(start())
    await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
    expect(await refusalOf($, b, 'for s in a b; do git merge --ff-only "$s"; done', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'for s in a b; do git merge origin/main; done', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'for s in a b; do git merge --ff-only origin/main; done', 'a1')).toBeUndefined()
  })

  for (const line of ['for s in a b; do git pull; done', 'for s in a b; do git merge "$s"; done']) {
    test(`the commit guard leaves a local pull or merge in a loop to the merge gate: ${JSON.stringify(line)}`, () => {
      expect(verdictOf(line, CALLERS['sub-agent'])).toBeUndefined()
      expect(mergesOf(line).local).toEqual([''])
    })

    test(`a loop body that pulls or merges on the default branch stays refused for a sub-agent: ${JSON.stringify(line)}`, async ($, on) => {
      const b = bench(on)
      b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'main', originHead: 'main' }
      await $.session.start(start())
      await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
      expect(await refusalOf($, b, line, 'a1')).toBe(AGENT_MERGE_REFUSAL)
    })
  }
})

describe('the commit guard in the hooks module: each lane reaches it', () => {
  test('a sub-agent commits plainly, is refused a commit in another form and a push git cannot vouch for, and reads and searches freely', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Fix x."', 'a1')).toBeUndefined()
    expect(await refusalOf($, b, 'git commit --no-verify -m "fix: 🐛 Fix x."', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'git push', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'gh pr merge 5', 'a1')).toBe(MERGE_REFUSAL.deny)
    expect(await refusalOf($, b, 'git status', 'a1')).toBeUndefined()
    expect(await refusalOf($, b, 'grep -n "git push" t.ts | sed -n 1,5p', 'a1')).toBeUndefined()
    expect(await refusalOf($, b, "sed -n '/git push/p' t.ts", 'a1')).toBeUndefined()
  })

  test('a sub-agent commits plainly when the quoted message holds >!, > or an apostrophe, and is still refused a real redirect or another form', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
    const reported =
      'git commit -m "test: ✅ Expect zsh\'s >! refusal to name its target outside scratch." -m "workbench-core 0.71.0 reads >! as a clobber redirect with the next word as its target, so the review guard now places the path and refuses it as outside the scratch roots, not as unresolved."'
    expect(await refusalOf($, b, reported, 'a1')).toBeUndefined()
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Read a > b as text."', 'a1')).toBeUndefined()
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Read zsh\'s quote as text."', 'a1')).toBeUndefined()
    expect(await refusalOf($, b, "git commit -m 'fix: 🐛 Read a >! b as text.'", 'a1')).toBeUndefined()
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Fix x." > /repo/out.txt', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Fix x." >! /repo/out.txt', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Fix x." 2>/dev/null', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'git commit --no-verify -m "fix: 🐛 Read a >! b as text."', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
  })

  test('a sub-agent commits plainly when the message holds an escaped or single-quoted $, and is still refused a real expansion', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
    const reported = 'git -C /repo commit -m "fix: 🐛 Read the plugin root." -m "The hook now reads \\${CLAUDE_PLUGIN_ROOT} from its own folder."'
    expect(await refusalOf($, b, reported, 'a1')).toBeUndefined()
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Cost is \\$5."', 'a1')).toBeUndefined()
    expect(await refusalOf($, b, "git commit -m 'fix: 🐛 Read ${CLAUDE_PLUGIN_ROOT} as text.'", 'a1')).toBeUndefined()
    expect(await refusalOf($, b, "git commit -m 'fix: 🐛 Read $(cmd) and `cmd` as text.'", 'a1')).toBeUndefined()
    for (const message of ['$VAR', '${VAR}', '$(cat msg.txt)', '`cat msg.txt`', '\\$X and $VAR', '$HOME/x']) {
      expect(await refusalOf($, b, `git commit -m "fix: 🐛 Read ${message}."`, 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    }
    expect(await refusalOf($, b, 'git commit -m fix:$VAR', 'a1')).toBe(SUBAGENT_REFUSAL.deny)
  })

  test('a sub-agent is refused an unquoted variable or substitution before a path, which bash splits into options, and a quoted one stays plain', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
    expect(await refusalOf($, b, "X='x --no-verify -m'; git commit -m $X/y", 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, "X='x --amend -m'; git commit -m $X/y", 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, "git commit -m $(echo 'x --amend -m')x/y", 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, 'git commit -m "$X/y"', 'a1')).toBeUndefined()
  })

  test('a forced push is refused in Mike\'s session, even under his typed push', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'push it', wait: false, origin: PERSON })
    expect(await refusalOf($, b, 'git push --force')).toBe(FORCE_REFUSAL.deny)
  })

  test('the pipeline commits and pushes plainly, holds a commit subject to the format, and merges nothing', async ($, on) => {
    const b = bench(on, { env: { HOME, WORKBENCH_DEV_TEAM_PIPELINE: '1', CLAUDE_CODE_AGENT: 'watson' } })
    b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'feature/12', originHead: 'main', originUrl: 'git@github.com:o/r.git', pushRemote: 'origin' }
    await $.session.start(start(false))
    await $.prompt.submit({ text: 'Item ID: 12', wait: false, origin: { kind: 'sdk' } })
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Fix x."')).toBeUndefined()
    expect(await refusalOf($, b, 'git push -u origin feature/12')).toBeUndefined()
    expect(await refusalOf($, b, 'git push')).toBeUndefined()
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Fix x"')).toContain('the description does not end with a period')
    expect(await refusalOf($, b, 'gh pr merge 5')).toBe(MERGE_REFUSAL.deny)
    expect(await refusalOf($, b, '"$PY" script.py')).toBeDefined()
    expect(await refusalOf($, b, 'git commit -m "fix: 🐛 Fix x."', 'helper-1')).toBeUndefined()
    expect(await refusalOf($, b, 'git commit --no-verify -m "fix: 🐛 Fix x."', 'helper-1')).toBe(SUBAGENT_REFUSAL.deny)
  })

  test('a turn nobody attends in Mike\'s session merges nothing, and an attended one leaves the merge to the approval', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'merge it', wait: false, origin: { kind: 'peer' } })
    expect(await refusalOf($, b, 'gh pr merge 5')).toBe(TURN_MERGE_REFUSAL.deny)
    await $.prompt.submit({ text: 'merge it', wait: false, origin: PERSON })
    expect(await refusalOf($, b, 'gh pr merge 5')).toBeUndefined()
  })

  test('the guard refuses a call it failed to judge', () => {
    expect(FAILED_REFUSAL.deny).toContain('could not judge')
  })
})

describe('the commit guard: hc send text that a shell would not run as git is data', () => {
  const PLAIN_SUB_AGENT: Caller = { ...CALLERS['sub-agent'], isPlainFree: true }
  const sentLine = (text: string) => `hc send t9w '${text}'`
  const expectRefused = (line: string) => {
    expect([line, verdictOf(line, CALLERS.main)]).toEqual([line, PLAIN_REFUSAL])
    expect([line, verdictOf(line, CALLERS['sub-agent'])]).toEqual([line, SUBAGENT_REFUSAL])
    expect([line, verdictOf(line, PLAIN_SUB_AGENT)]).toEqual([line, SUBAGENT_REFUSAL])
    expect([line, verdictOf(line, CALLERS.pipeline)]).toEqual([line, PLAIN_REFUSAL])
  }
  const expectPasses = (line: string) => {
    for (const lane of LANES) expect([line, lane, verdictOf(line, CALLERS[lane])]).toEqual([line, lane, undefined])
    expect([line, verdictOf(line, PLAIN_SUB_AGENT)]).toEqual([line, undefined])
  }

  for (const [line, op] of QUOTED_GIT) {
    test(`passes in every lane, and its ${op} is still read beside a runner: ${JSON.stringify(line)}`, () => {
      expectPasses(line)
      expect([...findOps(parseShell(line), line).ops]).toEqual([])
      const besideRunner = `${line}; bash x.sh`
      expect([...findOps(parseShell(besideRunner), besideRunner).ops]).toEqual([op])
    })
  }

  for (const text of SENT_TEXT_RUNS) {
    test(`text a shell would run as git is refused by the text check: ${JSON.stringify(text)}`, () => {
      const line = sentLine(text)
      const parse = parseShell(line)
      expect([parse.unknowns, parse.statements.map(s => s.name)]).toEqual([[], ['hc']])
      expectRefused(line)
    })
  }

  test('a merge or a forced push in the text gets its own refusal', () => {
    expect(verdictOf(sentLine('gh pr merge 5'), CALLERS['sub-agent'])).toBe(MERGE_REFUSAL)
    expect(verdictOf(sentLine('gh pr merge 5'), CALLERS.main)).toBe(PLAIN_REFUSAL)
    for (const lane of LANES) expect(verdictOf(sentLine('git push --force'), CALLERS[lane])).toBe(FORCE_REFUSAL)
  })

  for (const [line, twin] of SEND_LINE_RUNS) {
    test(`a send the data form does not cover stays refused, and its plain twin passes: ${JSON.stringify(line)}`, () => {
      expectRefused(line)
      expectPasses(twin)
    })
  }

  for (const line of RUNNER_PUSHES) {
    test(`a runner beside or instead of the data form is judged as before: ${JSON.stringify(line)}`, () => {
      expectRefused(line)
    })
  }

  test('the reported hc send runs in the hooks module, for a sub-agent and in the main loop', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'tell the peer', wait: false, origin: PERSON })
    for (const [line] of QUOTED_GIT) {
      expect(await refusalOf($, b, line, 'a1')).toBeUndefined()
      expect(await refusalOf($, b, line)).toBeUndefined()
    }
    expect(await refusalOf($, b, sentLine('a | git push'), 'a1')).toBe(SUBAGENT_REFUSAL.deny)
    expect(await refusalOf($, b, sentLine('Ran `git push` for you.'), 'a1')).toBe(SUBAGENT_REFUSAL.deny)
  })
})

describe('the commit guard: git commit -F - fed by one heredoc is a plain commit', () => {
  const HEREDOC_COMMIT = "git commit -q -F - <<'EOF'\nfix: 🐛 Fix x.\n\nThe body names git push --force.\nEOF"

  test('a sub-agent runs each plain spelling, and every other heredoc or here-string shape stays refused', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'delegate it', wait: false, origin: PERSON })
    for (const line of [
      HEREDOC_COMMIT,
      "git commit --file=- <<'EOF'\nfix: 🐛 Fix x.\nEOF",
      "git commit --file - <<'EOF'\nfix: 🐛 Fix x.\nEOF",
      "git commit -F - <<-'EOF'\n\tfix: 🐛 Fix x.\n\tEOF",
    ]) {
      expect([line, await refusalOf($, b, line, 'a1')]).toEqual([line, undefined])
    }
    for (const line of [
      "git commit -F - <<'A' <<'B'\nfix: 🐛 Fix x.\nA\ny\nB",
      "git commit -F - <<< 'fix: 🐛 Fix x.'",
      'git commit -F - <<EOF\nfix: 🐛 Fix x.\n$(git push)\nEOF',
      "git commit -m 'fix: 🐛 Fix x.' <<'EOF'\nx\nEOF",
    ]) {
      expect([line, await refusalOf($, b, line, 'a1')]).toEqual([line, SUBAGENT_REFUSAL.deny])
    }
    expect(await refusalOf($, b, "git commit -F - <<'EOF'\nfix: 🐛 Fix x.", 'a1')).toBeDefined()
    expect(await refusalOf($, b, "git commit -F - <<'EOF' | bash\ngit push\nEOF", 'a1')).toBeDefined()
  })

  test('the commit guard refuses an unterminated heredoc and a heredoc piped into bash with its exact text, in every lane', () => {
    for (const line of ["git commit -F - <<'EOF'\nfix: 🐛 Fix x.", "git commit -F - <<'EOF' | bash\ngit push\nEOF"]) {
      expect([line, verdictOf(line, CALLERS.main)?.deny]).toEqual([line, PLAIN_REFUSAL.deny])
      expect([line, verdictOf(line, CALLERS['sub-agent'])?.deny]).toEqual([line, SUBAGENT_REFUSAL.deny])
      expect([line, verdictOf(line, CALLERS.pipeline)?.deny]).toEqual([line, PLAIN_REFUSAL.deny])
    }
  })

  test('the main loop runs it', async ($, on) => {
    const b = bench(on)
    await $.session.start(start())
    await $.prompt.submit({ text: 'commit it', wait: false, origin: PERSON })
    expect(await refusalOf($, b, HEREDOC_COMMIT)).toBeUndefined()
  })

  test('the pipeline runs it', async ($, on) => {
    const b = bench(on, { env: { HOME, WORKBENCH_DEV_TEAM_PIPELINE: '1', CLAUDE_CODE_AGENT: 'watson' } })
    b.repos['/repo'] = { head: 'c1', pushed: 'c1', branch: 'feature/12', originHead: 'main', originUrl: 'git@github.com:o/r.git', pushRemote: 'origin' }
    await $.session.start(start(false))
    await $.prompt.submit({ text: 'Item ID: 12', wait: false, origin: { kind: 'sdk' } })
    expect(await refusalOf($, b, HEREDOC_COMMIT)).toBeUndefined()
  })

  test('the subject check judges a -m subject and leaves a -F message unjudged, from a heredoc as from a file', () => {
    expect(subjectVerdict(parseShell("git commit -m 'bad subject'"))).toBeDefined()
    expect(subjectVerdict(parseShell("git commit -F - <<'EOF'\nbad subject\nEOF"))).toBeUndefined()
    expect(subjectVerdict(parseShell('git commit -F msg.txt'))).toBeUndefined()
  })
})
