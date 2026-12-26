// The workbench rules in the system prompt (hooks/mods/prompt-rules.ts,
// hooks/register.ts): shared prompt.compose sections whose bytes never change
// within a lane, the harness's memory section left out, a sub-agent's copy at
// SubagentStart, and the block an older warmup spliced into CLAUDE.md left out
// of the first message.
//
// The rule pins that hooks/test-session-warmup.sh held against the warmup's
// stdout, the managed CLAUDE.md block and the router stub are here, against the
// one copy they were moved into.

import { describe, expect, mock, test } from 'claude-code/testing'
import type { MockClock } from 'claude-code/testing'
import type { InstructionFile, On, PromptComposeSection } from 'claude-code'

import {
  MEMORY,
  MEMORY_ID,
  OMITS_CLAUDE_MD,
  PLUGINS_ID,
  RULES,
  RULES_ID,
  SUBAGENT_MEMORY_NOTE,
  contributionPathsOf,
  contributionsOf,
  promptLaneOf,
  rulesOwnersOf,
  sectionsFor,
  splicedBodiesOf,
  subagentContextOf,
  withShared,
  withoutSplice,
} from '../hooks/mods/prompt-rules'
import { leftoverBlockOf } from '../hooks/mods/ledger'
import type { LedgerEntry } from '../hooks/mods/ledger'
import { caller } from './bench'
import { start } from './harness'

const HOME = '/Users/tester'
const SID = '0f3c2a1e-5b7d-4c9e-8a6f-1d2e3f4a5b6c'
const INSTALLED = `${HOME}/.claude/plugins/installed_plugins.json`
const NOTICES = `${HOME}/.claude-workbench/warmup-notices.md`
const DEV_TEAM = '/cache/workbench-dev-team/0.52.0'
const BUJO = '/cache/workbench-bujo/0.3.0'
const DEV_TEAM_TEXT = '## Dev-team delegation\n\nDevelopment goes to Dr. Watson.\n'
const BUJO_TEXT = '## BuJo routing\n\n- Daily log entries belong in the vault.\n'
// One minute before midnight UTC, so a two-minute move changes the date. A
// move of a whole day would fire the module's one-minute probe 1,440 times on
// the mock clock, which took seconds and timed out on CI's runner.
const BEFORE_MIDNIGHT = Date.UTC(2026, 8, 21, 23, 59)
const PAST_MIDNIGHT_MS = 120_000
// The facts a test composes the prompt for, as the engine would for a request.
const COMPOSE = { model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal' as const], tools: [], outputStyle: null, traits: [] }

const installed = (plugins: Record<string, { installPath: string }[]>): string => JSON.stringify({ version: 2, plugins })
const INSTALLED_JSON = installed({
  'workbench-core@claude-workbench': [{ installPath: '/cache/workbench-core/0.44.1' }],
  'workbench-dev-team@claude-workbench': [{ installPath: DEV_TEAM }],
  'other@elsewhere': [{ installPath: '/cache/other/1.0.0' }],
  'workbench-bujo@claude-workbench': [{ installPath: BUJO }],
})

type Engine = { files: Map<string, string>; clock: MockClock; beneath: PromptComposeSection[] }

// The engine beneath the module. Its own prompt carries the date in a session
// section, as the engine's environment section does, so a date change moves a
// session section and never a shared one.
function engine(on: On, env: Record<string, string> = {}): Engine {
  const g: Engine = { files: new Map(), clock: mock.clock(on, { now: BEFORE_MIDNIGHT }), beneath: [] }
  g.files.set(INSTALLED, INSTALLED_JSON)
  g.files.set(`${DEV_TEAM}/session-warmup.md`, DEV_TEAM_TEXT)
  g.files.set(`${BUJO}/session-warmup.md`, BUJO_TEXT)
  g.files.set(`/cache/workbench-core/0.44.1/session-warmup.md`, 'CORE-OWN-CANARY')
  g.files.set(`/cache/other/1.0.0/session-warmup.md`, 'OTHER-MARKETPLACE-CANARY')
  g.files.set(NOTICES, '# Warmup notices\n\nNo outstanding notices.\n')
  mock.env(on, { HOME, ...env })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SID }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('fs.exists', ($, e) => ({ value: g.files.has(e.path) }))
  on('fs.read', ($, e) => {
    const text = g.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('prompt.compose', () => ({
    sections: [
      { id: 'intro', text: 'You are Claude Code.', scope: 'shared' as const },
      { id: 'tools', text: 'Use the tools.', scope: 'shared' as const },
      ...g.beneath,
      { id: 'env_info_simple', text: `Today's date is ${new Date(g.clock.now()).toISOString().slice(0, 10)}.`, scope: 'session' as const },
      { id: 'context_management', text: 'Context is managed.', scope: 'session' as const },
    ],
  }))
  on('prompt.section', ($, e) => ({ text: e.text }))
  on('prompt.context', ($, e) => ({ blocks: e.blocks }))
  on('classic.SubagentStart', () => ({ additionalContext: ['BENEATH'] }))
  return g
}

const shared = (sections: readonly PromptComposeSection[]): PromptComposeSection[] => sections.filter(section => section.scope === 'shared')
const ids = (sections: readonly PromptComposeSection[]): string[] => sections.map(section => section.id)
const subagentStart = (agentType: string) => ({ hook_event_name: 'SubagentStart' as const, agent_id: 'a1', agent_type: agentType })

describe('AC1: the workbench rules are shared sections, byte-identical across a reload, a notices change and a date change', () => {
  test('every shared section keeps its bytes, and only a session section moves', { timeoutMs: 60_000 }, async ($, on) => {
    const g = engine(on)
    await $.session.start(start(true))
    const before = (await $.prompt.compose(COMPOSE)).sections
    // A simulated reload: register runs again, and session.start reads the
    // sections afresh.
    await $.session.start(start(true))
    // A notices change: another start rewrote the notices file.
    g.files.set(NOTICES, '# Warmup notices\n\n## ⚠ Pending session summaries (7)\n')
    // A date change: the clock moves past midnight.
    await g.clock.advance(PAST_MIDNIGHT_MS)
    const after = (await $.prompt.compose(COMPOSE)).sections
    expect(shared(after)).toEqual(shared(before))
    expect(ids(after)).toEqual(ids(before))
    // The comparison is not vacuous: the engine's session side did change.
    expect(after.find(section => section.id === 'env_info_simple')?.text).not.toBe(before.find(section => section.id === 'env_info_simple')?.text)
  })

  test('the sections sit after the engine shared ones and before every session one', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    const { sections } = await $.prompt.compose(COMPOSE)
    expect(ids(sections)).toEqual(['intro', 'tools', RULES_ID, MEMORY_ID, PLUGINS_ID, 'env_info_simple', 'context_management'])
    expect(sections.filter(section => section.id.startsWith('workbench-core:')).every(section => section.scope === 'shared')).toBe(true)
  })

  test('the same bytes in a plain claude -p run as in an interactive one', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    const interactive = shared((await $.prompt.compose(COMPOSE)).sections)
    await $.session.start(start(false))
    expect(shared((await $.prompt.compose(COMPOSE)).sections)).toEqual(interactive)
  })

  test('two renders in one load answer the same bytes, and add nothing twice', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    const first = await $.prompt.compose(COMPOSE)
    expect(await $.prompt.compose(COMPOSE)).toEqual(first)
    const ours = first.sections.filter(section => section.id.startsWith('workbench-core:'))
    expect(withShared(first.sections, ours)).toEqual(first.sections)
  })

  // The engine joins the sections of one side with a blank line and sends the
  // two sides as they are, so the text at the cache boundary needs its own.
  test('every section boundary in the composed text is a blank line', async ($, on) => {
    const g = engine(on)
    g.files.delete(`${DEV_TEAM}/session-warmup.md`)
    g.files.delete(`${BUJO}/session-warmup.md`)
    await $.session.start(start(true))
    const { sections } = await $.prompt.compose(COMPOSE)
    const side = (scope: string): string => sections.filter(section => section.scope === scope).map(section => section.text).join('\n\n')
    const rendered = side('shared') + side('session')
    for (const [i, section] of sections.slice(1).entries()) {
      const before = sections[i]?.text.replace(/\n+$/, '') ?? ''
      expect(rendered).toContain(`${before}\n\n${section.text}`)
    }
    // Core alone: the memory routing is the last shared section, and its last
    // sentence stands apart from the session side.
    expect(rendered).toContain("will not arrive on its own.\n\nToday's date")
    expect(MEMORY.endsWith('will not arrive on its own.')).toBe(true)
  })

  test('a list with no session section takes ours at its end', () => {
    const theirs: PromptComposeSection[] = [{ id: 'bare', text: 'x', scope: 'shared' }]
    expect(ids(withShared(theirs, sectionsFor('agent', undefined)))).toEqual(['bare', RULES_ID])
  })
})

// C3o. Two plugins each add shared sections from their own prompt.compose
// hook, one hook inside the other, in either order. The stand-in below is
// another plugin applying the same rule through withShared, as
// workbench-dev-team does by re-exporting it.
describe('another plugin\'s shared section beside ours, in either nesting', () => {
  const ENGINE: PromptComposeSection[] = [
    { id: 'intro', text: 'Intro.', scope: 'shared' },
    { id: 'env', text: "Today's date is 2026-10-12.", scope: 'session' },
    { id: 'ctx', text: 'Context.', scope: 'session' },
  ]
  const OTHER: PromptComposeSection[] = [{ id: 'workbench-dev-team:rules', text: 'Dev-team rules end here.', scope: 'shared' }]
  const CORE = sectionsFor('main', 'Plugin contributions end here.')
  // The text the engine sends: each side joined with a blank line, and the two
  // sides as they are.
  const rendered = (sections: readonly PromptComposeSection[]): string =>
    ['shared', 'session'].map(scope => sections.filter(section => section.scope === scope).map(section => section.text).join('\n\n')).join('')
  // Exactly one blank line at every boundary: the texts, each without the pad,
  // joined by one blank line.
  const oneBlankLine = (sections: readonly PromptComposeSection[]): string => sections.map(section => section.text.replace(/\s+$/, '')).join('\n\n')

  test('core outside: the other plugin\'s pad comes off, and core\'s last section, now the last shared one, carries it', () => {
    const inner = withShared(ENGINE, OTHER)
    expect(inner.find(section => section.id === OTHER[0]?.id)?.text).toBe('Dev-team rules end here.\n\n')
    const sections = withShared(inner, CORE)
    expect(ids(sections)).toEqual(['intro', 'workbench-dev-team:rules', RULES_ID, MEMORY_ID, PLUGINS_ID, 'env', 'ctx'])
    expect(rendered(sections)).toBe(oneBlankLine(sections))
    expect(rendered(sections)).toContain("Plugin contributions end here.\n\nToday's date")
    expect(rendered(sections)).toContain(`Dev-team rules end here.\n\n${RULES.slice(0, 20)}`)
  })

  test('core inside: the other plugin takes core\'s pad off, and its own section carries it', () => {
    const sections = withShared(withShared(ENGINE, CORE), OTHER)
    expect(ids(sections)).toEqual(['intro', RULES_ID, MEMORY_ID, PLUGINS_ID, 'workbench-dev-team:rules', 'env', 'ctx'])
    expect(rendered(sections)).toBe(oneBlankLine(sections))
    expect(rendered(sections)).toContain('Plugin contributions end here.\n\nDev-team rules end here.\n\nToday')
  })

  test('with no session section, neither nesting pads anything', () => {
    const shared = ENGINE.filter(section => section.scope === 'shared')
    for (const sections of [withShared(withShared(shared, OTHER), CORE), withShared(withShared(shared, CORE), OTHER)]) {
      expect(rendered(sections)).toBe(oneBlankLine(sections))
      expect(sections.every(section => !/\s$/.test(section.text))).toBe(true)
    }
  })

  test('an engine section that ends in a single newline is not taken for a pad', () => {
    const engineOwn: PromptComposeSection[] = [{ id: 'intro', text: 'Intro.\n', scope: 'shared' }, ...ENGINE.slice(1)]
    expect(withShared(engineOwn, CORE)[0]?.text).toBe('Intro.\n')
  })

  // The engine runs a plugin's hook with nothing imported, so the stand-in
  // spells withShared's rule out for its one section.
  const STAND_IN = caller((on: On) => {
    on('prompt.compose', async ($, e, next) => {
      const listed = (await next(e)).sections.filter(section => section.id !== 'workbench-dev-team:rules')
      const cut = listed.findIndex(section => section.scope === 'session')
      const at = cut === -1 ? listed.length : cut
      const before = listed
        .slice(0, at)
        .map((section, i) => (i === at - 1 && /\n[ \t]*\n\s*$/.test(section.text) ? { ...section, text: section.text.replace(/\s+$/, '') } : section))
      const text = 'Dev-team rules end here.'
      const mine = { id: 'workbench-dev-team:rules', text: cut === -1 ? text : `${text}\n\n`, scope: 'shared' as const }
      return { sections: [...before, mine, ...listed.slice(at)] }
    })
  })

  test('in the engine, with another plugin\'s hook beside core\'s, every boundary is one blank line', { plugins: [STAND_IN] }, async ($, on) => {
    const g = engine(on)
    g.files.delete(`${DEV_TEAM}/session-warmup.md`)
    g.files.delete(`${BUJO}/session-warmup.md`)
    await $.session.start(start(true))
    const { sections } = await $.prompt.compose(COMPOSE)
    expect(ids(sections)).toContain('workbench-dev-team:rules')
    expect(rendered(sections)).toBe(oneBlankLine(sections))
  })
})

describe('the lanes get what the copies they replace reached', () => {
  test('a top-level --agent run gets the rules and the contributions, and no memory routing', async ($, on) => {
    engine(on, { CLAUDE_CODE_AGENT: 'workbench-dev-team:watson' })
    await $.session.start(start(false))
    expect(ids((await $.prompt.compose(COMPOSE)).sections)).toEqual(['intro', 'tools', RULES_ID, PLUGINS_ID, 'env_info_simple', 'context_management'])
  })

  test('a summary-writer gets none of them', async ($, on) => {
    engine(on, { WORKBENCH_SKIP_WARMUP: '1' })
    await $.session.start(start(false))
    expect(ids((await $.prompt.compose(COMPOSE)).sections)).toEqual(['intro', 'tools', 'env_info_simple', 'context_management'])
  })

  // The rules alone: a lane that cannot be read may be an unattended one, so it
  // is not granted the memory routing.
  test('an environment that cannot be read still gets the rules, and only them', async ($, on) => {
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('session.id', () => ({ value: SID }))
    on('command.register', ($, e) => ({ value: { command: e.name } }))
    on('store.get', () => ({ value: undefined }))
    on('fs.list', () => ({ value: [] }))
    on('env.get', () => {
      throw new Error('env unavailable')
    })
    on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude Code.', scope: 'shared' as const }] }))
    expect(ids((await $.prompt.compose(COMPOSE)).sections)).toEqual(['intro', RULES_ID])
  })

  test('the lane reads the same two variables the warmup skips on', () => {
    expect(promptLaneOf(undefined, undefined)).toBe('main')
    expect(promptLaneOf('0', undefined)).toBe('main')
    expect(promptLaneOf(undefined, '')).toBe('main')
    expect(promptLaneOf(undefined, 'x:y')).toBe('agent')
    expect(promptLaneOf('1', 'x:y')).toBe('none')
  })
})

describe('the plugin contributions: each sibling plugin session-warmup.md, once', () => {
  test('the claude-workbench plugins but core, in the file order, joined by a blank line', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    const plugins = (await $.prompt.compose(COMPOSE)).sections.find(section => section.id === PLUGINS_ID)
    expect(plugins?.text.trimEnd()).toBe(`${DEV_TEAM_TEXT.trim()}\n\n${BUJO_TEXT.trim()}`)
    expect(plugins?.text).not.toContain('CORE-OWN-CANARY')
    expect(plugins?.text).not.toContain('OTHER-MARKETPLACE-CANARY')
  })

  test('a plugin with no file is left out, and no file at all leaves no section', async ($, on) => {
    const g = engine(on)
    g.files.delete(`${DEV_TEAM}/session-warmup.md`)
    await $.session.start(start(true))
    expect((await $.prompt.compose(COMPOSE)).sections.find(section => section.id === PLUGINS_ID)?.text.trimEnd()).toBe(BUJO_TEXT.trim())
    g.files.delete(`${BUJO}/session-warmup.md`)
    await $.session.start(start(true))
    expect(ids((await $.prompt.compose(COMPOSE)).sections)).toEqual(['intro', 'tools', RULES_ID, MEMORY_ID, 'env_info_simple', 'context_management'])
  })

  test('an unreadable or missing plugin list leaves the rules standing', async ($, on) => {
    const g = engine(on)
    g.files.set(INSTALLED, '{not json')
    await $.session.start(start(true))
    expect(ids(shared((await $.prompt.compose(COMPOSE)).sections))).toEqual(['intro', 'tools', RULES_ID, MEMORY_ID])
    g.files.delete(INSTALLED)
    await $.session.start(start(true))
    expect(ids(shared((await $.prompt.compose(COMPOSE)).sections))).toEqual(['intro', 'tools', RULES_ID, MEMORY_ID])
  })

  // A plugin that sends its rules as a `<plugin>:rules` section of its own
  // would send them twice if its session-warmup.md went out as well. The
  // installed copy may be older than the one that runs, so the file is still
  // there to read.
  test('a plugin with its own rules section and a session-warmup.md contributes its rules once: the file is left out', async ($, on) => {
    const g = engine(on)
    g.beneath = [{ id: 'workbench-dev-team:rules', text: DEV_TEAM_TEXT.trim(), scope: 'shared' }]
    await $.session.start(start(true))
    const { sections } = await $.prompt.compose(COMPOSE)
    expect(sections.find(section => section.id === PLUGINS_ID)?.text.trimEnd()).toBe(BUJO_TEXT.trim())
    const rendered = sections.map(section => section.text).join('\n\n')
    expect(rendered.split(DEV_TEAM_TEXT.trim())).toHaveLength(2)
    // A sub-agent's copy leaves the file out too.
    const [, text] = (await $.classic.SubagentStart(subagentStart('general-purpose'))).additionalContext ?? []
    expect(text).not.toContain(DEV_TEAM_TEXT.trim())
    expect(text).toContain(BUJO_TEXT.trim())
  })

  test('a plugin with only a session-warmup.md is still included, and so is one whose rules section is gone', async ($, on) => {
    const g = engine(on)
    g.beneath = [{ id: 'workbench-bujo:notes', text: 'Not rules.', scope: 'shared' }]
    await $.session.start(start(true))
    expect((await $.prompt.compose(COMPOSE)).sections.find(section => section.id === PLUGINS_ID)?.text.trimEnd()).toBe(`${DEV_TEAM_TEXT.trim()}\n\n${BUJO_TEXT.trim()}`)
  })

  test("the owners: each <plugin>:rules id but core's own", () => {
    const section = (id: string): PromptComposeSection => ({ id, text: 'x', scope: 'shared' })
    expect([...rulesOwnersOf([section('workbench-dev-team:rules'), section(RULES_ID), section('a:rules-extra'), section('rules'), section('b:notes')])]).toEqual([
      'workbench-dev-team',
    ])
  })

  test('the paths: absolute install paths only, a trailing slash dropped', () => {
    expect(contributionPathsOf(installed({ 'a@claude-workbench': [{ installPath: '/x/' }], 'b@claude-workbench': [{ installPath: 'rel' }] }))).toEqual([
      { plugin: 'a', path: '/x/session-warmup.md' },
    ])
    expect(contributionPathsOf('null')).toEqual([])
    expect(contributionPathsOf('{"plugins":{"c@claude-workbench":"no list"}}')).toEqual([])
    expect(contributionsOf([undefined, '  ', '\nA\n'])).toBe('A')
    expect(contributionsOf([])).toBeUndefined()
  })
})

describe('AC2: the harness memory section is dropped, and memory routing is stated once', () => {
  test('the memory section is left out, and every other section passes', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    expect(await $.prompt.section({ name: 'memory', text: 'Save memories under ~/.claude/projects/x/memory/.' })).toEqual({ text: null })
    expect(await $.prompt.section({ name: 'env_info_simple', text: 'env' })).toEqual({ text: 'env' })
  })

  test('the routing is in one section, and nowhere else in what the module adds', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    const { sections } = await $.prompt.compose(COMPOSE)
    const holding = sections.filter(section => section.text.includes('Memory routing'))
    expect(ids(holding)).toEqual([MEMORY_ID])
    expect(RULES).not.toContain('memory vault is the')
  })

  // The pins hooks/test-session-warmup.sh held against the warmup's stdout.
  test('the routing keeps every rule the warmup printed', () => {
    expect(MEMORY).toContain('a memory-capture write needs no options round and no confirmation')
    expect(MEMORY).toContain('Recall comes FIRST')
    expect(MEMORY).toContain('BEFORE you scan the repo')
    expect(MEMORY).toContain('Auto-recall searches only the wording of each prompt, the patterns of your file searches, open progress notes on the first prompt, and feedback notes when a skill loads or a dev-team agent is dispatched')
    expect(MEMORY).not.toContain('opening prompt')
    expect(MEMORY).toContain('Recall = vault `search`, not directory reads.')
    expect(MEMORY).toContain('Omit `mode`: the server picks hybrid when the vault has embeddings')
    expect(MEMORY).not.toContain('(mode hybrid)')
    expect(MEMORY).toContain('Build the recall QUERY from the TASK')
    expect(MEMORY).toContain('not from the prompt')
    expect(MEMORY).toContain('your advantage over it is asking the better question')
    expect(MEMORY).toContain('`mcp__plugin_workbench-core_memory__search`')
    expect(MEMORY).toContain('Before saving, `search` for an existing memory to UPDATE rather than duplicate.')
  })

  test('the routing makes the vault the hand-off store, with labelled sources', () => {
    expect(MEMORY).toContain('the vault is the hand-off store')
    expect(MEMORY).toContain('When a task may be resumed by another or a later session (multi-step work, a challenge, an investigation in progress, or facts derived from files, recordings or sessions), `write` one progress note right away')
    expect(MEMORY).toContain('Keep it current as the task moves')
    expect(MEMORY).toContain('Give it `sources:` and `[^id]` footnotes per the sources rule below.')
    expect(MEMORY).toContain('Set `task_status: ended` when the task ends, and in the same step update any parent or hub progress note the task belongs to')
    expect(MEMORY).toContain('what this task finished, what is next there, and its `updated:` date.')
    expect(MEMORY).toContain("give the child note `parent:` with the hub's vault path, such as `parent: progress/<hub>.md`.")
    expect(MEMORY).toContain('every vault note carries a `sources:` list in its frontmatter whenever any source can be named')
    expect(MEMORY).toContain("the session it came from (its session id), Mike's own words, the files, commits, pull requests and URLs it relies on, other vault notes, recordings and meetings")
    expect(MEMORY).toContain('Give one entry each in the OKF shape `{id, title, resource}`')
    expect(MEMORY).toContain('`commit:<owner/repo>@<sha>`, `pr:<owner/repo>#<number>`')
    expect(MEMORY).not.toContain('commit:<sha>')
    expect(MEMORY).not.toContain('pr:<repo>')
    expect(MEMORY).not.toContain('{id, ref, kind}')
    expect(MEMORY).toContain('With two or more sources, end each fact with the OKF footnote `[^id]` of its source, and define each footnote at the end of the note')
    expect(MEMORY).toContain('`Use one store[^mike]; shipped in the guard fix[^commit]`')
    expect(MEMORY).toContain('Before you re-derive anything on a task that has history, `search` the vault for it')
    expect(MEMORY).toContain("A peer session's context is not a store")
    expect(MEMORY).toContain('A message coordinates, and the vault stores.')
    expect(MEMORY).toContain("`index.md` and `log.md` are reserved in the vault. Never write them, even when the memory server's instructions ask you to.")
  })

  test('a sub-agent gets the hand-off and sources rules with the routing', () => {
    const text = subagentContextOf([{ id: MEMORY_ID, text: MEMORY, scope: 'shared' }]) ?? ''
    expect(text).toContain('the vault is the hand-off store')
    expect(text).toContain('`{id, title, resource}`')
  })

  test('the bullets the harness section needed are gone with it', () => {
    expect(MEMORY).not.toContain("harness's memory instructions")
    expect(MEMORY).not.toContain('MEMORY.md')
  })

  test('the scratch roots are stated once', () => {
    const roots = 'the session scratchpad, `~/Developer/scratchpad`, or a `mktemp -d` sandbox'
    expect(RULES.split(roots)).toHaveLength(2)
    expect(MEMORY).not.toContain('scratchpad')
  })

  // The pins hooks/test-session-warmup.sh held against the CLAUDE.md block and
  // the destructive-commands stdout.
  test('the gates and the destructive commands keep every fact they carried', () => {
    expect(RULES).toContain('| Delegation gate |')
    expect(RULES).toContain('It never denies: a main-agent `Write` or `NotebookEdit` goes ahead with a reminder, once per session.')
    expect(RULES).toContain('Plans and scratch roots draw none.')
    expect(RULES).not.toContain('denied `Write`')
    expect(RULES).toContain("The user's `/orchestrator off` silences it.")
    expect(RULES).toContain('| Destructive scope guard |')
    expect(RULES).toContain('A deny is the system working. Report it, and do not route around it.')
    expect(RULES).toContain('Never create it anywhere under `/tmp` outside your session scratchpad')
    expect(RULES).toContain('Never hand the user a `!` command to delete your own scratch.')
    expect(RULES).toContain('a `$variable`, a glob, `bash -c`, `ssh`, `xargs`, `find -delete`, or a loop body')
    expect(RULES).toContain('`git stash clear`/`drop`')
    expect(RULES).toContain('they run it with the `!` prefix')
  })
})

describe('the working rules on tearing down provisioned units', () => {
  test('the main session tears down its own units once their work lands, with no question, and reports it in one line', () => {
    const row = RULES.split('\n').find(line => line.startsWith('| Provisioning guard |')) ?? ''
    expect(row).toContain('The main session tears down its own units once their work lands, as the rules below say.')
    const teardown = RULES.split('\n').find(line => line.startsWith('- Tear down every unit')) ?? ''
    expect(teardown).toContain('Tear down every unit this session recorded in the provisioning ledger once its work has landed or been handed back.')
    expect(teardown).toContain('A unit is its worktree, its unit branch and the unit test database it created, if any.')
    expect(teardown).toContain('Do not ask Mike first.')
    expect(teardown).toContain('Never remove a unit that is still in use, or one with unmerged or uncommitted work.')
    expect(teardown).toContain('Report the teardown in one line.')
  })

  test('landed and handed back are each a condition that can be checked', () => {
    const teardown = RULES.split('\n').find(line => line.startsWith('- Tear down every unit')) ?? ''
    expect(teardown).toContain('Its work has landed when its tree is clean and the unit branch is merged into the branch it was cut from, or squash-landed there: every file the unit branch changed matches the tree HEAD has committed. A squash landing that still waits for its commit has not landed.')
    expect(teardown).toContain('Use `-D`, because `git branch -d` refuses a squash-landed branch. Delete only a unit that has landed or was handed back by these checks.')
    expect(teardown).toContain('Its work was handed back when a sub-agent handed it back, its tree is clean, and the unit branch holds no unmerged commit.')
    expect(teardown).not.toContain('handed back and taken')
  })

  test('the tree and the branch are removed from the project folder, and a database is dropped only when the unit created one', () => {
    const teardown = RULES.split('\n').find(line => line.startsWith('- Tear down every unit')) ?? ''
    expect(teardown).toContain('Run `git -C <project folder> worktree remove <path>`, then `git -C <project folder> branch -D <branch>`, each as a line of its own.')
    expect(teardown).toContain('If the unit created a test database, then run `psql -c \'DROP DATABASE "<name>"\'` with the same `-h`, `-p` and `-U` as the create, as a line of its own.')
    expect(teardown).toContain('A unit that created no test database has none to drop.')
  })

  test('a review unit and a unit of another clone are torn down with their own checks, and the row names the other clone', () => {
    const row = RULES.split('\n').find(line => line.startsWith('| Provisioning guard |')) ?? ''
    expect(row).toContain("The main session may also create a worktree from another local clone, with `git -C <absolute path of the clone's main checkout>`, under `~/Developer/worktrees/<that clone's folder name>/<unit>`, with no test database.")
    expect(RULES).not.toContain('hooksPath')
    const teardown = RULES.split('\n').find(line => line.startsWith('- Tear down every unit')) ?? ''
    expect(teardown).toContain('A review branch never lands, so also tear down a review unit once its tree is clean and its branch still points at the commit its add started from, with no commit of its own.')
    expect(teardown).toContain('For a unit of another clone, run the same two lines with `git -C <clone folder>`, and the guard checks the branch delete itself.')
  })

  test('the row says when the main session switches into a unit worktree, and the teardown exits that worktree first', () => {
    const row = RULES.split('\n').find(line => line.startsWith('| Provisioning guard |')) ?? ''
    expect(row).toContain("The main session may switch into a unit worktree of its own project that it recorded, with `EnterWorktree` and that worktree's absolute path, for a feature or a pull request it works on itself, not for a parallel unit or a review worktree.")
    expect(row).toContain('The guards still treat the project it started in as its project.')
    const teardown = RULES.split('\n').find(line => line.startsWith('- Tear down every unit')) ?? ''
    expect(teardown).toContain("If the session switched into the unit's worktree with `EnterWorktree`, first call `ExitWorktree` with action `keep`. Run `git -C <project folder> worktree remove <path>`")
  })

  test('the units other sessions recorded are left for Mike, and the leftover report keeps its words', () => {
    expect(RULES).toContain('- Units that other sessions recorded are left for Mike. Remove none of them, and run none of their cleanup commands. Tell Mike about them once in the session, as a plain fact, with no offer and no question. Show him their cleanup commands only when he asks for them.')
    const entry: LedgerEntry = { project: '/p', session: 's', createdAt: 0, unit: 'u', worktree: '/w', branch: 'b', database: 'd', connection: '', isDatabaseCreated: false }
    expect(leftoverBlockOf([{ entry, hasTree: true, hasBranch: false, isAtStart: false }])).toContain('Other sessions recorded these units, and their trees, branches or databases still exist. Each unit belongs to the session that recorded it, so remove nothing and run none of these commands. Tell Mike about them once in this session, as a plain fact, in one short line for each unit or fewer. Add no offer and no question. Show him the cleanup commands only when he asks for them. He decides when a unit is no longer in use, and cleans it up himself with the ! prefix.')
  })
})

describe('the working rules on commits and code comments', () => {
  test('a commit takes everything uncommitted, in one commit', () => {
    expect(RULES).toContain('## Commits and code comments')
    expect(RULES).toContain('A commit takes every uncommitted file in the tree, in one commit with one message that covers the whole set.')
    expect(RULES).toContain('Stage tracked changes and untracked files alike, including files this session did not create and files that appeared during it.')
    expect(RULES).toContain('Never split the work into several commits, never leave a file out because it looks unrelated, and never ask which files to include.')
    expect(RULES).toContain('The one exception is content that must never ship, such as a secret or a stray build artifact. Leave it out, and tell the user about it in one sentence. Never leave a file out silently.')
    expect(RULES).toContain('Stage the whole tree with `git add -A` on a line of its own, then commit with no paths.')
    expect(RULES).not.toContain("It lets a never-ship file stay out only when the reply above the commit names that file's path to the user.")
    expect(RULES).not.toContain('It does not change who approves a commit or when.')
  })

  test('a plain commit and an ordinary push in every lane, and a merge or pull onto a feature branch, run with no question and no pick', () => {
    expect(RULES).toContain('Every plain commit and every ordinary push runs with no question, no request and no pick, on any branch, the default branch included, in every lane: the main session, a sub-agent, a `-p` run, the pipeline and a scheduled tick. Never ask a commit or push question, and never wait for a "Commit it" or "Push" pick.')
    expect(RULES).toContain('A plain commit is `git commit`, `git commit -m <message>` or `-F <file>`, with `-a` or not, and `git -C <absolute path> commit` in the same forms.')
    expect(RULES).toContain('An ordinary push is `git push`, with `-u`, `--no-follow-tags` or `--recurse-submodules=no` or not, then an optional configured remote and local branch names or `HEAD`, and `git -C <absolute path> push` in the same forms. It forces nothing, deletes nothing and sends no tag, and no `remote.<name>.mirror` or `remote.<name>.push` setting widens it.')
    expect(RULES).toContain('Every push URL of its remote is the one the session first saw, so a push to a remote whose URL changed, such as after `git remote set-url`, or that was added after the session started, is no ordinary push. `git -C` into any absolute path stays free, but a `-p` run, the pipeline and a scheduled tick, and their sub-agents, are refused a push into a repository that no earlier git line without a push named.')
    expect(RULES).toContain('Only GitHub makes tags. With `push.followTags` on, the gate asks git, with a dry run, which annotated tags the push would also send. A push that would send one, or whose tags git cannot name, is refused in every lane. Run the same push again with `--no-follow-tags` right after `push`: it sends no tag and runs with no question.')
    expect(RULES).toContain('A submodule push follows its own tags, so while `push.followTags` is or may be on, a push that would also push submodules is refused even with `--no-follow-tags`. Add `--recurse-submodules=no` to it.')
    expect(RULES).toContain('A `-p` run, the pipeline and a scheduled tick are refused every tag push: `--tags`, `--follow-tags`, `refs/tags/...` or a tag name. The main session asks about one as before.')
    expect(RULES).toContain('There, name the branch you push: a push is refused when a remote push or mirror setting is set, since it can send a tag even beside a named branch, and so is a push the gate cannot place in a repository, through a relative `-C`, a `-c` option or a `cd` it cannot follow, unless it pushes only `HEAD`.')
    expect(RULES).toContain('A source git resolves to a tag, such as `tags/<name>` or a tag object, is a tag push. A push on a line that also changes git configuration, through `git config`, `git remote`, `export` or an assignment, is no ordinary push in any lane, and those lanes are refused it: run the change and the push as lines of their own.')
    expect(RULES).toContain('In those lanes a push runs only when the gate reads every source as an existing local branch or `HEAD`, with a configured remote and no option but `-u` or `--set-upstream`, `-q` or `--quiet`, `-v` or `--verbose`, `--no-follow-tags`, `--no-recurse-submodules`, `--recurse-submodules=no` or `=check`, `--verify` or `--no-verify`, `--atomic` or `--no-atomic`, `--progress` or `--no-progress`, `--porcelain`, `-n` or `--dry-run`, `--signed` or `--no-signed`, and `-o` or `--push-option`, on a line that holds nothing else but `git add`, `git commit`, `git status`, a config read or a `cd`. A git alias the gate cannot read, `git send-pack`, `git http-push` and a GitHub API write of a tag are refused there too.')
    expect(RULES).toContain('A line that holds only plain commits and ordinary pushes opens no permission prompt. A sub-agent is refused any other form, such as a `-c` option, `--no-verify`, `--tags`, a tag, a refspec with `:` or a wrapper. In the main session and in a top-level `-p` run, a commit in another form, such as one with a `-c` option or `--no-verify`, runs with no question too. In the main session any other push asks, unless the default-branch landing rule below frees it. A commit or push behind a wrapper such as `env` is refused in every lane. A `commit --amend` is a history rewrite, and it asks as one. A push that forces or deletes is refused outright.')
    expect(RULES).toContain('In the main session, a local `git merge`, or a `git pull` that does not rebase, onto a feature branch runs with no question, whatever it merges, a ledger unit branch, a fast-forward, `--squash` and `--no-commit` included. So land a unit branch with a plain line, such as `git merge --squash unit/<name>`, and ask nothing first. A squash landing makes no commit, so commit the landed unit next.')
    for (const gone of [
      'Work the user did not ask to commit',
      'Any other form asks in the main session',
      'Ask the commit question alone',
      'brings back the commit question',
      'counts as a commit in every tree, so it asks the user first',
      'a commit pick approves one',
      'merge or commit pick first',
      'for a commit the message and every file',
      'a commit outside a ledger unit worktree',
      'One commit needs no request and no pick',
      'Run no checkout, switch, stash or reset between the pick and the commit.',
      'In the main session, every `git commit` runs',
      'Final suite run:` record matters',
      'green commit',
      'every commit it sends came from a green run',
      'a dry-run push to that remote',
      'records green',
      'suite-parts',
      'push.recurseSubmodules',
      'every push URL of the remote is the one the session first saw',
      'before any push of it',
      'Push a feature branch only when',
      'push only the default branch',
      'as the green rules above allow',
      'Without a green record',
      'leaves any file out',
    ]) expect([gone, RULES.includes(gone)]).toEqual([gone, false])
  })

  test('a branch syncs with its own remote by fetch --all, pull and push, never by a rebase or a hand-run merge', () => {
    expect(RULES).toContain('To bring a branch in sync with its own remote, such as after a rejected push, run `git fetch --all`, then `git pull`, then `git push`, each as a line of its own.')
    expect(RULES).toContain("Do not ask which way to sync. The fetch runs with no question. A pull that does not rebase runs with no question on a feature branch, and on the default branch when the repository is direct or when it is the catch-up from that branch's own upstream that the next rule describes. The push is an ordinary push, and it runs with no question.")
    expect(RULES).not.toContain('on the default branch only when it is the catch-up')
    expect(RULES).not.toContain('The push needs a push approval, as every push does.')
    expect(RULES).not.toContain('The fetch and the pull run with no question')
    expect(RULES).toContain('Never rebase to sync a branch, and never run `git merge origin/<branch>` or any other merge by hand for it.')
    expect(RULES).toContain('This rule covers only a branch and its own remote. Bringing the default branch into a feature branch stays a merge, such as `git merge origin/main`, and it runs as the next rule says.')
    expect(RULES).not.toContain('`git pull origin main` or `git merge origin/main`, with no')
  })

  test('a prompt that asks for a push, a merge or a release approves those actions for its turn', () => {
    expect(RULES).toContain('A prompt in which the user asks for a push, a merge or a release, or any mix of them, approves exactly those actions for the turn that prompt opened, in the user\'s own words')
    expect(RULES).toContain('The meaning counts, not the phrase: any wording that asks for the action now approves it, such as "go ahead and push the changes", "ship the new version" or "get this out the door".')
    expect(RULES).toContain('A model reads that meaning only when such an action reaches the commit gate and the wording alone did not approve it, so a prompt never waits for it.')
    expect(RULES).toContain('A commit request approves no merge into the default branch.')
    expect(RULES).toContain("On the default branch of a direct repository, every such merge and pull runs with no question. On the default branch of any other repository, only a catch-up runs with no question. A catch-up there is a merge, never a rebase, of that branch's own upstream and nothing else, such as `git pull` or `git pull origin main`, with no `-c` option or environment override, on a line whose only other git commands are a plain `git fetch` or a push.")
    expect(RULES).toContain("A pull that would rebase, through `--rebase`, `-r` or the repository's config, is never a catch-up, because the user never rebases.")
    expect(RULES).toContain('On any branch, such a pull, one whose rebase config the gate cannot read, and one whose directory it cannot place without `--no-rebase` is a history rewrite and asks. Where the gate cannot read the rules, one that also merges into the default branch needs a merge pick first and then a pick of its line, each asked alone.')
    expect(RULES).toContain('Any other merge or pull into the default branch lands a branch there, such as a feature branch, a unit branch or another remote\'s branch. Where the gate cannot read the rules, it needs a merge approval, and where a pull request is required, it is refused.')
    expect(RULES).toContain('A push whose destination is the default branch from another branch, such as `git push origin feat:main`, counts the same: a push request or a "Push" pick does not cover it.')
    expect(RULES).toContain('So is a push to a remote whose push URL is not the one the session first saw, and a push that lands another branch on the default branch, such as `feat:main` or a bare `git push` from a branch whose upstream is the default branch. A refspec whose destination is the default branch, such as `HEAD:main`, is refused there too.')
    expect(RULES).toContain('A push of the default branch to its own name, such as `git push` or `git push origin main` with the default branch checked out, runs free.')
    expect(RULES).not.toContain('a push whose destination is the default branch, such as `HEAD:main`, `feat:main` or a bare `git push` whose upstream is the default branch')
    expect(RULES).not.toContain('stays a merge and needs a merge approval')
    expect(RULES).not.toContain('only from `.` or a path')
    expect(RULES).toContain("A sub-agent's `git merge` or `git pull` that may make a commit is refused whatever it merges, a catch-up merge included.")
    expect(RULES).toContain('Only one with `--ff-only`, `--squash` or `--no-commit` makes no commit, and it runs unless it lands a unit branch.')
    expect(RULES).toContain('A sub-agent never merges, and commits and pushes only in the plain forms above. A `-p` run, the pipeline and a scheduled tick commit and push with no question, and never merge into the default branch')
    expect(RULES).not.toContain('A sub-agent never commits, pushes or merges.')
    expect(RULES).toContain("The user's next prompt ends the approval.")
    expect(RULES).toContain('A prompt that negates, defers, sets a condition or asks approves nothing')
    expect(RULES).toContain('never a peer, channel, scheduled, SDK or plugin turn, and never a sub-agent')
    expect(RULES).toContain('A push pick approves one push on the branch HEAD held when the user picked. Run no checkout, switch, stash or reset between a push pick and its push.')
    expect(RULES).toContain('Once the commit has landed, ask that in a question of its own, name the branch in it, and recommend a pull request. In a direct repository, land the branch the way the user chose, with no second question. In a repository that requires a pull request, the only landing is a pull request, so offer no local merge, and merge the pull request only on the user\'s request or pick. The question never holds back an ordinary push. Ask about a push that is no ordinary push in a question of its own.')
    expect(RULES).toContain('A pick on the landing question approves one merge.')
    expect(RULES).toContain('A local merge pick approves one `git merge` of the branch its question named into the default branch, so run that merge with no second question. A pull request pick approves no merge.')
    expect(RULES).not.toContain('Once the commit has landed, run the plain push of a feature branch with no question')
    expect(RULES).toContain("How a feature branch lands, a pull request or a local merge into the default branch, is the user's choice when the user has not said.")
    expect(RULES).toContain('- A landing that the default-branch landing rule above frees is none of the actions below. In the user\'s own turn, a push that is no ordinary push, merge into the default branch')
    expect(RULES).toContain('A merge pick approves only the pull request number or branch its question named. A number written alone means that pull request in this repository only, and one written as `owner/repo#<number>` or as a pull request URL means that pull request in that repository only.')
    expect(RULES).toContain('There an unused merge pick approves one plain `gh pr merge` by the number of the pull request its question named, in this repository only, with no `-R`, `--repo`, pull request URL, `cd` or `GH_REPO`, or one `git merge` of the branch it named')
    expect(RULES).toContain('A pick whose question named a pull request in another repository approves no merge in such a turn.')
    expect(RULES).toContain('A pull request merge whose repository the gate cannot read is refused, and the pick stays unused. Only the user\'s own next prompt ends a pick not yet used.')
    expect(RULES).not.toContain('A pick never approves a release.')
    expect(RULES).not.toContain('the push of that commit')
    expect(RULES).not.toMatch(/typed "commit it"[^.]*does not count/i)
    expect(RULES).toContain('Run each approved action as a plain line, and no permission prompt opens')
    expect(RULES).toContain('`git -C <path>` is fine when the path is inside this project or one of its worktrees.')
    expect(RULES).toContain('Any other merge or release form opens the prompt, such as `-R` naming another repository, unless the default-branch landing rule below frees the merge.')
    expect(RULES).not.toContain('Any other form opens the prompt, such as a `-c` option, `--tags`')
  })

  test('GitHub rules decide whether a landing on the default branch runs free, asks or is refused', () => {
    expect(RULES).toContain("- In the main session, GitHub's rules for the default branch decide how work lands on it. A direct repository is one where no ruleset and no classic branch protection requires a pull request on that branch, or one with no remote.")
    expect(RULES).toContain('GitHub\'s "protected" flag does not decide it, because rules that only block deletion and force pushes set that flag too.')
    expect(RULES).toContain("In a direct repository, a pull request merge, a local merge, a pull that does not rebase and a push of another branch onto the default branch run with no question, no request and no pick, also in a turn that a sub-agent's report or a peer opened.")
    expect(RULES).toContain('No permission prompt opens for a plain `gh pr merge` there, also one that names its repository with `-R`, `--repo` or a pull request URL. `--admin` and `--auto` still open it.')
    expect(RULES).toContain("In a repository that requires a pull request, a local merge or a push of another branch onto the default branch is refused, even with an approval: work lands there only through a pull request, and each merge of one needs the user's request or pick.")
    expect(RULES).toContain('When the gate cannot read the rules, a merge into the default branch needs a request or pick, as the rules below say.')
    expect(RULES).toContain('A ruleset of type `pull_request` or `merge_queue` requires a pull request.')
    expect(RULES).toContain('for a pull request merge, the base branch of that pull request, which the gate reads from GitHub; for a local merge or pull, the branch the checked-out branch tracks or pushes to on each remote, and each one must be direct')
    expect(RULES).toContain('A bare `gh pr merge`, one by branch name, one with `--admin`, and a merge through `gh api` follow the rules below.')
    expect(RULES).toContain('A line there that lands no other branch, such as `git merge --continue` or a pull beside another command, follows the rules below.')
    expect(RULES).toContain('The gate counts the rules as unread when `GH_HOST` is set, when the repository is on a host other than github.com, when a list of rules fills a whole page, and when the line also changes where it lands')
    expect(RULES).toContain("A prompt of the user's that says not to merge, or to wait, still holds a landing in a direct repository.")
    expect(RULES).toContain('A sub-agent, a top-level agent run, a `-p` run, the pipeline and a scheduled turn still merge nothing into the default branch.')
    expect(RULES).not.toContain('needs a merge approval. So does a push whose destination is the default branch')
  })

  test('an unapproved gated action is denied, and the deny sends the question through AskUserQuestion', () => {
    expect(RULES).toContain('that no request or pick approved is denied. No hook dialog ever approves one.')
    expect(RULES).toContain('Ask the user that question on its own, never beside another, and name each of them in it.')
    expect(RULES).toContain('For a release, run the line first, so the gate names its tag, repository and target. A question about running a release asked before that is refused.')
    expect(RULES).toContain('that pick approves one `gh release create` of that tag in that repository, to that target, once, whatever its title, notes, flags or quoting.')
    expect(RULES).toContain('For a history rewrite, a branch reset, a remote-tracking ref update, `gh alias set` or an API write, write the line in the question in backticks, in the escaped form the deny shows when it holds a hidden character, and offer "Run it": that pick approves that one line, once.')
    expect(RULES).toContain('A sub-agent, a `-p` run, the pipeline and an agent run cannot ask, so each of them is refused a release in any spelling.')
    expect(RULES).not.toContain('approval dialog')
    expect(RULES).not.toContain('ten minutes')
  })

  test('each git action is called by its own name: a history rewrite writes or replaces commits, a branch reset moves a branch, and a fetch into its own remote-tracking refs runs free', () => {
    expect(RULES).toContain('history rewrite (cherry-pick, revert, am, rebase, filter-branch, replace or `commit --amend`), branch reset (`git branch -f`, `-m` or `-c`, `update-ref`, a reset that moves a branch, a fetch or push into a local branch, or `git fetch --stdin`), remote-tracking ref update (a fetch with `--refmap`, an option other than a plain flag such as `--prune` beside a refspec, a git option before `fetch` but `-C`, an assignment or a wrapper such as `env` in front of it, a `git config` or `git remote` write or an `export` on its line, or a refspec that maps a branch onto another name under `refs/remotes/`)')
    expect(RULES).toContain('Call each action by its own name, and say "history rewrite" only for one that writes or replaces commits. For a branch reset, say that it replaces no commit, and say whether the old tip stays reachable from another ref.')
    expect(RULES).toContain('A plain `git fetch`, `git fetch --all` or `git fetch <remote>`, and a fetch with only plain flags that maps each branch onto its own remote-tracking ref, such as `git fetch origin x:refs/remotes/origin/x`, change no local branch and no commit, so they run with no question on a line of their own. Beside a merge or pull, a fetch with any option or refspec makes that merge or pull no catch-up.')
    expect(RULES).toContain('A sub-agent, a `-p` run and a scheduled tick never rewrite history, reset a branch or run such a remote-tracking ref update.')
    expect(RULES).not.toContain('a branch, fetch or push that moves a ref')
    expect(RULES).toContain("Its remote's URL must still be the one the session first saw, so after `git remote set-url` it asks as a merge. A remote added after the session started is no catch-up either, in any worktree of the repository, and nor is a remote with no URL. A pull")
  })

  test('a plan file is written with no question and no prompt', () => {
    expect(RULES).toContain('## Plan files')
    expect(RULES).toContain('Create and edit plan files in `~/.claude/plans` without asking first, never in prose and never in a question.')
    expect(RULES).toContain("The user still approves a plan's content when you present it.")
  })

  test('code carries no comments, short of what a linter requires', () => {
    expect(RULES).toContain('Write no comments or docblocks in code, in any project, plugin code that agents maintain included.')
    expect(RULES).toContain("The only exception is a comment that the project's linter or config requires")
    expect(RULES).toContain('Functional lines such as a shebang or a directive that a tool reads are not comments, and they stay.')
    expect(RULES).toContain('Leave the existing comments in code you do not change as they are.')
    expect(RULES).toContain('When a change makes a comment wrong, delete the comment rather than rewrite it.')
  })
})

describe("the working rule on the user's questions", () => {
  test('a question is answered literally and first, is no instruction, and each one is answered', () => {
    expect(RULES).toContain('## Questions the user asks')
    expect(RULES).toContain("- When the user's prompt asks a question, answer it literally, in the sense its words carry, and answer it first. Lead the reply with that answer, before you report or do anything else.")
    expect(RULES).toContain('Never treat the question as rhetorical, and never skip it: the user asks for a reason.')
    expect(RULES).toContain('- A question is not an instruction. "Why does X happen?" gets the cause, not a fix. "Can we do X?" gets yes or no and the reason, not the change. Act only when the prompt also asks for the action.')
    expect(RULES).toContain('- When a prompt holds several questions, answer each one.')
  })
})

describe('the working rule on one project per session', () => {
  test('a session works only for its own project, and hands other work to its session', () => {
    expect(RULES).toContain('## One project per session')
    expect(RULES).toContain('A session works only for its own project, the repository it started in.')
    expect(RULES).toContain('Work for another project goes to that project\'s session. Do not dispatch an agent into it, and do not edit it.')
    expect(RULES).toContain('send it the finding and the acceptance criteria with `SendMessage`, as `/workbench-core:cross-session-messaging` describes. When no session for that project is live, ask the user.')
    expect(RULES).toContain('`Explore` and `Plan` only read, so they may still read other projects.')
    expect(RULES).toContain(
      '- The one exception is a worktree of another local clone that this session added through the provisioning ledger, such as for a pull request review. The main session may dispatch an agent of any type into it while the tree is live. It may not dispatch into the clone itself, or into a worktree another session recorded.',
    )
  })

  test('the gates table lists the project scope guard', () => {
    const row = RULES.split('\n').find(line => line.startsWith('| Project scope guard |')) ?? ''
    expect(row).toContain('any type but `Explore` and `Plan`')
    expect(row).toContain('inside this project, a git worktree of its repository, or a scratch root')
    expect(row).toContain('The one exception is a live worktree of another local clone that this session recorded itself in the provisioning ledger.')
  })

  test('no rule refuses a test run, and the full suite runs once at the end, by Holmes, before one push', () => {
    expect(RULES.split('\n').some(line => line.startsWith('| Full-suite gate |'))).toBe(false)
    expect(RULES).not.toContain('Final suite run:')
    expect(RULES).not.toContain('the one commit of the task follows the green final suite run')
    expect(RULES).toContain('- During development, commit as often as the work needs. Any agent may run any test, the full suite included. The full suite runs once, at the end of development. Holmes runs that final suite, and nobody asks Mike first. When it passes, push the branch once, then ask the landing question below.')
  })
})

describe('the working rule on pull request reviews', () => {
  test('no review is requested, by any route', () => {
    expect(RULES).toContain('## Pull request reviews')
    expect(RULES).toContain('Never request a review on a pull request. The user requests every review themselves.')
    expect(RULES).toContain('Do not name a reviewer when you create a pull request, such as with `gh pr create --reviewer`.')
    expect(RULES).toContain('Do not add a reviewer to a pull request that already exists, such as with `gh pr edit --add-reviewer`.')
    expect(RULES).toContain('Do not call the requested-reviewers API, through `gh api` or a GitHub MCP tool.')
    expect(RULES).toContain('Do not post a comment that asks a bot or a person to review, such as `@coderabbitai review`.')
  })
})

describe('the working rules on secrets', () => {
  test('a secret is read for its own processes, kept only in the keychain, and never shown', () => {
    expect(RULES).toContain('## Secrets')
    expect(RULES).toContain('You may read the keychain entries that your own processes use')
    expect(RULES).toContain('Store a secret only in the macOS keychain. Never put one in your memory, the vault, a document, a file, a config, a commit message or any other store.')
    expect(RULES).toContain('Never show a secret. Do not print, echo, log or trace one, and do not paste one into the transcript or into a tool\'s output.')
    expect(RULES).toContain('Always pass a secret through a variable, straight to the program that needs it, and on its input rather than its arguments')
    expect(RULES).toContain(`printf 'Authorization: Bearer %s' "$X" | curl -H @- …`)
    expect(RULES).not.toContain('curl -H "Authorization: Bearer $X"')
  })

  test('the Credential guard row claims no keychain read', () => {
    const row = RULES.split('\n').find(line => line.startsWith('| Credential guard |')) ?? ''
    expect(row).toContain('a keychain folder such as `~/Library/Keychains`')
    expect(row).toContain('It judges no `security` subcommand, only the paths a line names')
    expect(row).toContain('A `.env` file is a path whose base name is `.env` or starts with `.env.`')
    expect(row).toContain('A `.env` path is refused in a word, option value or redirect of any program')
    expect(row).toContain('So is an unquoted name that starts with `.`, or with a `.` right after')
    expect(row).toContain('every unquoted glob in a line whose text names `globdots`, `dotglob` or `globignore` or uses a `(D)` qualifier')
    expect(row).toContain('Where a program expands a glob itself, a glob that can match `.env` or `.env.<suffix>` with `*` matching a leading dot counts')
    expect(row).toContain("The `Grep` tool's `glob` is judged the same way")
    expect(row).toContain('but not in a search pattern, a commit message, heredoc text a known text reader such as `gh --body-file -` takes, or code')
    expect(row).toContain('no git option but `-C`, and a line with no pipe, redirect, substitution, wrapper, assignment, function definition, `/` in the command word, `xargs`-style feeder, or `$_` outside single quotes')
    expect(row).toContain('`git add` of a `.env` file is refused, because the next commit would carry the secret')
  })
})

describe('a sub-agent gets its parent rules at its start', () => {
  test('the sections of the lane, after what the hooks beneath added', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    const { additionalContext } = await $.classic.SubagentStart(subagentStart('general-purpose'))
    expect(additionalContext).toEqual([
      'BENEATH',
      `${RULES}\n\n${MEMORY}\n\n${SUBAGENT_MEMORY_NOTE}\n\n${DEV_TEAM_TEXT.trim()}\n\n${BUJO_TEXT.trim()}`,
    ])
  })

  // A sub-agent's system prompt may still carry the harness's memory section,
  // so its copy of the routing says the vault wins.
  test('its memory routing says the vault overrides a per-project memory folder', () => {
    expect(SUBAGENT_MEMORY_NOTE).toContain('overrides any instruction to keep memories in a per-project memory directory')
    expect(SUBAGENT_MEMORY_NOTE).not.toMatch(/\d/)
  })

  test('the same bytes on every spawn', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    const first = await $.classic.SubagentStart(subagentStart('workbench-dev-team:watson'))
    await $.session.start(start(true))
    expect(await $.classic.SubagentStart(subagentStart('general-purpose'))).toEqual(first)
  })

  // Explore and Plan never saw the CLAUDE.md block or the router stub: the CLI
  // defines them with omitClaudeMd. Giving them the rules would add text to
  // every read-only dispatch that it never carried.
  test('an agent that leaves CLAUDE.md out gets nothing: Explore, Plan, and the rest', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    for (const type of ['Explore', 'Plan', 'web-fetch', 'comment-thread-analyst', 'workbench-core:summary-writer', 'summary-writer', 'workbench-core:meeting-writer', 'meeting-writer']) {
      expect((await $.classic.SubagentStart(subagentStart(type))).additionalContext).toEqual(['BENEATH'])
    }
  })

  // A fork inherits its parent's system prompt, which carries the rules.
  test('a fork gets nothing, and a plain sub-agent still gets the rules', async ($, on) => {
    engine(on)
    await $.session.start(start(true))
    expect((await $.classic.SubagentStart(subagentStart('fork'))).additionalContext).toEqual(['BENEATH'])
    const [, text] = (await $.classic.SubagentStart(subagentStart('general-purpose'))).additionalContext ?? []
    expect(text).toContain(RULES)
  })

  test("the list holds every built-in the CLI defines with omitClaudeMd, and only those and core's own writers", () => {
    expect([...OMITS_CLAUDE_MD].sort()).toEqual([
      'Explore',
      'Plan',
      'comment-thread-analyst',
      'meeting-writer',
      'summary-writer',
      'web-fetch',
      'workbench-core:meeting-writer',
      'workbench-core:summary-writer',
    ])
  })

  test("in an --agent run, a sub-agent gets that lane's set", async ($, on) => {
    engine(on, { CLAUDE_CODE_AGENT: 'workbench-dev-team:watson' })
    await $.session.start(start(false))
    const [, text] = (await $.classic.SubagentStart(subagentStart('general-purpose'))).additionalContext ?? []
    expect(text).toContain(RULES)
    expect(text).not.toContain(MEMORY)
    expect(text).not.toContain(SUBAGENT_MEMORY_NOTE)
  })

  test("in a summary-writer, a sub-agent gets nothing", async ($, on) => {
    engine(on, { WORKBENCH_SKIP_WARMUP: '1' })
    await $.session.start(start(false))
    expect((await $.classic.SubagentStart(subagentStart('general-purpose'))).additionalContext).toEqual(['BENEATH'])
  })
})

// What the engine hands prompt.context for a CLAUDE.md: its text with the HTML
// comments, the markers included, stripped.
const RAW = `<!-- workbench-identity:start -->
# Workbench gates and scratch roots

| Gate | What it protects |
<!-- workbench-identity:end -->

<!-- workbench-warmup:start -->
## Dev-team delegation

Development goes to Dr. Watson.
<!-- workbench-warmup:end -->

## Scratchpad directories

USER-PROSE-CANARY
`
const STRIPPED = RAW.split('\n')
  .filter(line => !line.startsWith('<!--'))
  .join('\n')
const USER_FILE: InstructionFile = { path: `${HOME}/.claude/CLAUDE.md`, kind: 'user', content: STRIPPED }
const PROJECT_FILE: InstructionFile = { path: '/repo/CLAUDE.md', kind: 'project', content: '# Repo\n\n| Gate | What it protects |\n' }
const BLOCKS = [{ name: 'claudeMd', text: 'rendered' }]

describe('AC3: the block an older warmup spliced into CLAUDE.md is left out of what the model reads', () => {
  test("the user's own text stays, and only it", async ($, on) => {
    const g = engine(on)
    g.files.set(USER_FILE.path, RAW)
    const result = await $.prompt.context({ blocks: BLOCKS, instructionFiles: [USER_FILE, PROJECT_FILE] })
    expect(result.instructionFiles).toEqual([{ ...USER_FILE, content: '## Scratchpad directories\n\nUSER-PROSE-CANARY\n' }, PROJECT_FILE])
    // The engine renders the claudeMd text again from the changed list.
    const text = result.blocks.find(block => block.name === 'claudeMd')?.text ?? ''
    expect(text).toContain('USER-PROSE-CANARY')
    expect(text).not.toContain('Workbench gates and scratch roots')
    expect(text).not.toContain('Development goes to Dr. Watson.')
    expect(text).toContain('# Repo')
  })

  test('a file with no block, or no file on disk, is passed on as it came', async ($, on) => {
    const g = engine(on)
    const plain = { ...USER_FILE, content: '## Mine\n' }
    g.files.set(plain.path, '## Mine\n')
    expect(await $.prompt.context({ blocks: BLOCKS, instructionFiles: [plain] })).toEqual({ blocks: BLOCKS, instructionFiles: [plain] })
    g.files.delete(plain.path)
    expect(await $.prompt.context({ blocks: BLOCKS, instructionFiles: [USER_FILE] })).toEqual({ blocks: BLOCKS, instructionFiles: [USER_FILE] })
  })

  test('a file that held only the block is left out whole', async ($, on) => {
    const g = engine(on)
    const raw = '<!-- workbench-identity:start -->\nGATES\n<!-- workbench-identity:end -->\n'
    g.files.set(USER_FILE.path, raw)
    const result = await $.prompt.context({ blocks: BLOCKS, instructionFiles: [{ ...USER_FILE, content: 'GATES\n' }, PROJECT_FILE] })
    expect(result.instructionFiles).toEqual([PROJECT_FILE])
  })

  test('only a user file is read for a block: a project file with the same text is left alone', async ($, on) => {
    const g = engine(on)
    g.files.set(PROJECT_FILE.path, '<!-- workbench-identity:start -->\n| Gate | What it protects |\n<!-- workbench-identity:end -->\n')
    expect(await $.prompt.context({ blocks: BLOCKS, instructionFiles: [PROJECT_FILE] })).toEqual({ blocks: BLOCKS, instructionFiles: [PROJECT_FILE] })
  })

  test('the files a hook above rewrote away are left to it', async ($, on) => {
    engine(on)
    expect(await $.prompt.context({ blocks: BLOCKS })).toEqual({ blocks: BLOCKS })
  })

  test('the bodies: between each marker pair, with no blank ends, and only a closed pair', () => {
    expect(splicedBodiesOf(RAW)).toEqual([
      '# Workbench gates and scratch roots\n\n| Gate | What it protects |',
      '## Dev-team delegation\n\nDevelopment goes to Dr. Watson.',
    ])
    expect(splicedBodiesOf('<!-- workbench-warmup:start -->\nopen\n')).toEqual([])
    expect(splicedBodiesOf('<!-- workbench-identity:start -->\n\n<!-- workbench-identity:end -->\n')).toEqual([])
    expect(splicedBodiesOf('<!-- workbench-identity:start -->\r\nX\r\n<!-- workbench-identity:end -->\r\n')).toEqual(['X'])
  })

  test('a body not found whole changes nothing', () => {
    expect(withoutSplice('## Mine\n| Gate |\n', ['| Gate | What it protects |'])).toBe('## Mine\n| Gate |\n')
  })

  test("only the line breaks at a cut change: the user's text before, between and after keeps every byte", () => {
    const fence = '```\nline\n\n\n\nline\n```'
    const raw = [
      '  INDENTED-FIRST',
      '',
      '<!-- workbench-identity:start -->',
      'GATES',
      '<!-- workbench-identity:end -->',
      '',
      'BETWEEN',
      '',
      '',
      '',
      'still between',
      '',
      '<!-- workbench-warmup:start -->',
      'DEV',
      '<!-- workbench-warmup:end -->',
      '',
      'AFTER',
      fence,
      '',
    ].join('\n')
    const stripped = raw
      .split('\n')
      .filter(line => !line.startsWith('<!--'))
      .join('\n')
    expect(withoutSplice(stripped, splicedBodiesOf(raw))).toBe(`  INDENTED-FIRST\n\nBETWEEN\n\n\n\nstill between\n\nAFTER\n${fence}\n`)
  })

  test('a block at the start or the end leaves no blank run behind', () => {
    expect(withoutSplice('GATES\n\nMINE\n', ['GATES'])).toBe('MINE\n')
    expect(withoutSplice('MINE\n\nGATES\n', ['GATES'])).toBe('MINE\n')
  })

  test('CRLF text is cut with CRLF, and keeps its line ends', () => {
    const raw = 'MINE\r\n\r\n<!-- workbench-identity:start -->\r\nA\r\nB\r\n<!-- workbench-identity:end -->\r\n\r\nMORE\r\n'
    expect(withoutSplice('MINE\r\n\r\nA\r\nB\r\n\r\nMORE\r\n', splicedBodiesOf(raw))).toBe('MINE\r\n\r\nMORE\r\n')
  })

  test('a body that stands twice in the text is left, since which one is the block is a guess', () => {
    expect(withoutSplice('GATES\n\nMINE\n\nGATES\n', ['GATES'])).toBe('GATES\n\nMINE\n\nGATES\n')
  })

  test('a marker line of the user own, as in a code fence, leaves that pair alone', () => {
    const quoted = '```\n<!-- workbench-identity:start -->\n```\n\nMINE\n\n<!-- workbench-identity:start -->\nGATES\n<!-- workbench-identity:end -->\n'
    expect(splicedBodiesOf(quoted)).toEqual([])
    const endFirst = '<!-- workbench-identity:end -->\nMINE\n<!-- workbench-identity:start -->\nGATES\n'
    expect(splicedBodiesOf(endFirst)).toEqual([])
    const twoEnds = '<!-- workbench-identity:start -->\nGATES\n<!-- workbench-identity:end -->\nMINE\n<!-- workbench-identity:end -->\n'
    expect(splicedBodiesOf(twoEnds)).toEqual([])
    // A marker quoted inside a line is not a marker line, and the block is cut.
    const inline = 'Mine names `<!-- workbench-identity:start -->` here.\n\n<!-- workbench-identity:start -->\nGATES\n<!-- workbench-identity:end -->\n'
    expect(splicedBodiesOf(inline)).toEqual(['GATES'])
  })
})

describe('AC4: no volatile bytes in what the module puts in the system prompt', () => {
  // No date, count, version, session id or pending number: the core texts hold
  // no digit at all, and the contributions are the plugins' own files, read
  // verbatim. What varies (the date, the notices) is the engine's session
  // side, or the status line's.
  test('the core texts hold no digit', () => {
    expect(RULES).not.toMatch(/\d/)
    expect(MEMORY).not.toMatch(/\d/)
  })

  test('the composed sections name neither the session nor the notices nor the date', async ($, on) => {
    const g = engine(on)
    g.files.set(NOTICES, '# Warmup notices\n\n## ⚠ Pending session summaries (7)\n')
    await $.session.start(start(true))
    const ours = (await $.prompt.compose(COMPOSE)).sections.filter(section => section.id.startsWith('workbench-core:'))
    const text = ours.map(section => section.text).join('\n')
    expect(text).not.toContain(SID)
    expect(text).not.toContain('Pending session summaries')
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(text).not.toContain('0.52.0')
  })
})
