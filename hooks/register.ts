// workbench-core's hooks module, beside the command hooks in hooks.json. A
// bash guard moved here once its port held parity with it, and its command
// hook was then removed.
//
//   $.workbench     the noun other plugins build on: the brief, the scratch
//                   roots, orchestrator mode, the lane, the shell reader
//                   (types/index.d.ts is its contract)
//   question rule   every question to Mike goes through AskUserQuestion, with
//                   its context in prose right above the call
//   request meter   turns, and each API request's cost, on the status line
//   cache meter     each request's cache read against its cache creation, and
//                   the system-prompt section that changed at a creation spike
//   status line     beside the meter: memory health, orchestrator mode, reply
//                   rows, learnings due for compaction, warmup notices
//   commands        /orchestrator, /memory-status, /notices and
//                   /process-pending-summaries, answered here with no model turn
//   vault writes    the memory MCP's write, edit and append get a vault-relative
//                   path, valid frontmatter on a new note, and path links
//   deferred start  the warmup's pending-summary drain and Chat-skill scan,
//                   started once the SessionStart hooks are done
//   log checkpoint  hooks/session-log.sh after each main-loop turn, interrupted
//                   ones included, and at session end, SIGHUP and SIGTERM too
//   memory capture  the live session's durable findings, asked of a fork and
//                   written to the vault, with no turn shown and no question
//   recall          vault hits for a prompt or a content search, filtered and
//                   injected at the tail, never into the system prompt
//   learnings       a skill's vault learnings, merged into its text
//   intake nudge    the first Edit of a task with no intake block on screen
//   guards          the peer message gate, the provisioning, summary-writer,
//                   credential, whole-disk search and outbound prose guards,
//                   judged before a tool call runs, and refusing when they
//                   cannot judge
//   prompt rules    the workbench rules as shared system-prompt sections, the
//                   same bytes in every session, and a sub-agent's copy at its
//                   start; the harness's memory section and the block an older
//                   warmup spliced into CLAUDE.md are left out
//
// The logic is pure and lives in mods/. Every hook that touches `$` lives in
// this file, because the engine follows `$` into no imported function, and a
// plugin registers each event once: so each event below has one hook, and the
// hook branches where several features share the event.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, FsEntry, InstructionFile, PromptComposeSection, PromptOrigin, Register, RenderElement, ToolCallResult, TurnUsage } from 'claude-code'

import type { CacheState, ChurnEvent, PaneContent, WorkbenchCallerLane, WorkbenchShellParse } from '../types'
import { BRIEF_SLOTS, checkBrief } from './mods/brief'
import type { CaptureNote } from './mods/capture'
import { FIRST, REPEAT, capturePrompt, duplicateOf, isCaptureDue, isNotFound, notesOf, replacedText, savedText, thresholdOf, writeOutcome } from './mods/capture'
import type { CheckpointMode } from './mods/checkpoint'
import { checkpointRequest, endTimeoutOf } from './mods/checkpoint'
import { COMMAND_POINTER_REMINDER, pointsAtUnshownCommand } from './mods/command-pointer'
import { NUDGE, intakeShown } from './mods/intake'
import { learningsPath, withLearnings } from './mods/learnings'
import type { PromptLane } from './mods/prompt-rules'
import {
  HARNESS_MEMORY,
  OMITS_CLAUDE_MD,
  contributionPathsOf,
  contributionsOf,
  installedPluginsPathOf,
  promptLaneOf,
  rulesOwnersOf,
  sectionsFor,
  splicedBodiesOf,
  subagentContextOf,
  withShared,
  withoutSplice,
} from './mods/prompt-rules'
import type { Hit } from './mods/recall'
import {
  CLASSIFY_TIMEOUT_MS,
  FEEDBACK_FETCH,
  FEEDBACK_FILTERS,
  FEEDBACK_LIMIT,
  FEEDBACK_MIN_SCORE,
  FEEDBACK_TIMEOUT_MS,
  FETCH_FACTOR,
  LABELS as RELEVANCE_LABELS,
  PROGRESS_FETCH,
  PROGRESS_FILTERS,
  PROGRESS_LIMIT,
  PROGRESS_MIN_SCORE,
  PROGRESS_OPEN_FILTERS,
  PROGRESS_TIMEOUT_MS,
  PROMPT_LIMIT,
  PROMPT_MIN_SCORE,
  SCAN_LIMIT,
  SCAN_MIN_SCORE,
  acceptedOf,
  blockOf,
  candidatesOf,
  dispatchQuery,
  feedbackBlockOf,
  feedbackOf,
  hitsOf,
  isDevTeamAgent,
  mayScan,
  noteOf,
  openProgressOf,
  parentsOf,
  progressBlockOf,
  promptQuery,
  relevanceText,
  relevantOf,
  scanQuery,
  skillQuery,
  tokensOf,
} from './mods/recall'
import {
  EMPTY_CACHE,
  cacheFactsOf,
  cacheRequestOf,
  changedSections,
  churnText,
  countCache,
  hashesOf,
  isSpike,
  recordFileOf,
  recordOf,
  withChurn,
} from './mods/cache-meter'
import type { Action, ApiWrite, Approval, AskFacts, CatchUp, Gated, Head, Landing, MergeTarget, Merges, PendingRelease, Pick, PullRebase, PushCall, Refs, RequestedCall } from './mods/commit-approval'
import type { ApiRead, BranchRules } from './mods/branch-rules'
import { PULL_REQUEST_ROUTE_REFUSAL, RULES_PAGE, classicRulesOf, combinedRulesOf, isReadableBranch, isReadableRepo, rulesBeforeClassicOf } from './mods/branch-rules'
import {
  AGENT_CONFIG_MERGE_REFUSAL,
  AGENT_MERGE_REFUSAL,
  AGENT_RELEASE_REFUSAL,
  ALIAS_REFUSAL,
  API_WRITE_REFUSAL,
  GATED_REFUSALS,
  MOVE_REFUSAL,
  ONE_REFUSAL,
  RELEASE_REFUSAL,
  followTagsRefusalOf,
  SUBMODULE_TAGS_REFUSAL,
  TAG_PUSH_REFUSAL,
  UNPLACED_TAG_REFUSAL,
  CONFIGURED_PUSH_REFUSAL,
  CONFIG_LINE_REFUSAL,
  UNATTENDED_PUSH_REFUSAL,
  UNATTENDED_LANDING_REFUSAL,
  UNPINNED_REMOTE_REFUSAL,
  BRANCH_RESET_REFUSAL,
  changesConfigOf,
  agentReleaseRefusalOf,
  agentUnreadRefusalOf,
  aliasSetsOf,
  apiWritesOf,
  approvalAfter,
  askRefusalOf,
  bindingRefusalOf,
  unplacedBindingRefusalOf,
  catchUpsOf,
  pullRebasesOf,
  REBASE_OFF_VALUES,
  gateOf,
  lineKindOf,
  isOtherRepo,
  linePickOf,
  picksLine,
  releaseIdOf,
  releasePickOf,
  repoSlugOf,
  sameRelease,
  originRepoOf,
  remoteTargetOf,
  isDefaultRef,
  rewriteKindsOf,
  rewriteRefusalOf,
  rewriteDirsOf,
  rewritesAt,
  rewritesOf,
  asksLanding,
  branchesOf,
  bundleRefusalOf,
  earlyReleaseRefusalOf,
  configuredMergesOf,
  dirOf,
  dirsOf,
  gitPlacesOf,
  ghPlacesOf,
  headsOf,
  isDefaultBranch,
  isPaidByPick,
  mergeNamesOfPick,
  mergeTargetRefusalOf,
  mergesOf,
  movesHead,
  switchesHeadOf,
  changesTargetOf,
  prMergeTargetsOf,
  pickOf,
  refOf,
  requestedCallsOf,
  freeMergeCallsOf,
  isPlainPrMergeLine,
  plainCallsOf,
  pushStatementsOf,
  readLine,
  releaseCountOf,
  requestedOf,
  INTENT_ACTIONS,
  INTENT_LABELS,
  cleanedOf,
  intentText,
  mayAskIntent,
  withIntent,
} from './mods/commit-approval'
import { FAILED_REFUSAL, SUBAGENT_REFUSAL, commitVerdict } from './mods/commit-guard'
import { dryRunArgvOf, followedTagsOf } from './mods/follow-tags'
import { subjectVerdict } from './mods/commit-subject'
import { isAttendedHost, isAttendedPrompt, isAttendedSession, isDesktopSession, isScheduledFire, laneOf } from './mods/lane'
import { bareSetRefusal, repairedNotice, runsGit } from './mods/false-bare'
import { bufferWarningOf } from './mods/monitor'
import { parseShell } from './mods/shell'
import { callerKeyOf, freshnessOf, isFinalDescription, isMcpTool, isOutwardTool, isRepeated, isSubmitLine, readSourceOf, readsAfter, refusalTextOf, refusalsAfter, repeatReminderOf, sourcesRefusalOf } from './mods/outward'
import {
  AGENT_WORKTREE_REFUSAL,
  ENTER_WORKTREE_REFUSAL,
  EXIT_WORKTREE_REFUSAL,
  GUARDED,
  PEER_ADVICE,
  PEER_REFUSAL,
  SEARCH_UNREAD,
  bodyTargets,
  credentialGlobRefusal,
  credentialPathRefusal,
  credentialRefusal,
  GUARD_FAILED,
  hiddenCommandRefusal,
  isInsideDir,
  isPartlyRead,
  ledgerPathRefusal,
  ledgerDirOf,
  workbenchDirOf,
  ledgerWriteRefusal,
  mentionsSearch,
  peerVerdict,
  provisioningRefusal,
  resolvePath,
  searchRefusal,
  searchRoots,
  summaryWriterRefusal,
  toolSearchRoots,
} from './mods/guards'
import type { CwdPlace, SearchRoot } from './mods/guards'
import type { DeleteFact, DeleteJudgment, Landed, LedgerCommand, LedgerEntry, LedgerRead, Leftover, PlacedEntry } from './mods/ledger'
import {
  BACKGROUND_REFUSAL,
  HOOKS_OFF,
  LEDGER_FILE,
  LOCK_TRIES,
  LOCK_WAIT_MS,
  PRUNE_AFTER_MS,
  corruptRefusal,
  deadEnterRefusal,
  enterAdviceOf,
  enterPlanOf,
  lockedRefusal,
  isOutsideForm,
  isProvisioningLine,
  isUnitForm,
  ledgerCommandOf,
  ledgerOf,
  ledgerPathOf,
  ledgerPlanOf,
  ledgerTextOf,
  leftoverBlockOf,
  leftoverCorruptOf,
  namesUnitBranch,
  normalPathOf,
  deleteSitesOf,
  presentEntriesOf,
  ownUnitsOf,
  placeOf,
  rootOf,
  staleNoteOf,
  teardownReasonOf,
  unitBranchesOf,
  unitDatabaseOf,
  unitOf,
  unwrittenRefusal,
} from './mods/ledger'
import type { Side } from './mods/worktree-config'
import {
  CONFIG_SPECS,
  LIST_TIMEOUT_MS,
  MAX_CONFIG_FILES,
  MAX_IMPORT_HOPS,
  SAME_CONFIG,
  SAME_TREE,
  foreignAncestorsOf,
  importsOf,
  isAncestorConfig,
  listedOf,
  matchOf,
  runsCommandOf,
  switchPathOf,
} from './mods/worktree-config'
import { databaseRefusal, fileKey } from './mods/destructive-database'
import type { Fact, FactGetter, ScopeVerdict } from './mods/destructive-scope'
import { NO_ONE_TO_ASK, dirKey } from './mods/destructive-scope'
import type { FactHost, ScopeContextOnce, ScopeSession } from './mods/scope-facts'
import { answerFact as answerFactOf, scopeOf as scopeOfHost, scopeRootsOf as scopeRootsOfHost, settled as settledOf, contextOnce as contextOnceHost, lineInRoots as lineInRootsHost } from './mods/scope-facts'
import { needsVaultGit, vaultGitRefusal } from './mods/vault-git'
import type { BodyPart } from './mods/outbound-prose'
import { PROSE_TOOL_SUFFIXES, UNREAD_BODY, bashBodies, isProseTool, mcpBody, proseFindings, proseOfJson, proseRefusal } from './mods/outbound-prose'
import type { Template } from './mods/pr-template'
import { OTHER_REPO_TEMPLATE, TEMPLATE_FOLDER, TEMPLATE_NAME, TEMPLATE_PLACES, UNPLACED_TEMPLATE, prCallsOf, templateRefusal } from './mods/pr-template'
import {
  REFUSAL,
  STORE_KEY,
  USAGE,
  isPersonOrigin,
  legacyFileOf,
  offSessionsOf,
  reportOf,
  toggleOf,
  withMode,
} from './mods/orchestrator'
import { denyOf as dispatchDenyOf, hintOf as dispatchHintOf, unitHintOf } from './mods/dispatch'
import type { LedgerHold } from './mods/project-scope'
import { isInScope, isWorkType, outsideDenyOf, unreadableDenyOf, workdirPathsOf } from './mods/project-scope'
import { REMIND_STORE_KEY, hasDotPart, isInRoots, isWholeFileWrite, reminderOf, remindedOf, splitTarget, targetOf } from './mods/delegation'
import {
  ANSWER_REMINDER,
  ASKS_NOTHING,
  ASKS_USER,
  HAND_BACK_REMINDER,
  LABELS,
  REPROMPT_REASON,
  aboveOf,
  agentResultForwards,
  asksAQuestion,
  classifierText,
  endsOnQuestion,
  handBackDelivered,
  hasCandidate,
  lingeringReminderOf,
  lingeringTaskOf,
  notificationForwards,
  notificationHandsBack,
  proseOf,
  questionRefusalOf,
} from './mods/question-rule'
import {
  DOORBELL_MS,
  FV_SERVE,
  RUN_TIMEOUT_MS,
  SCRIPT as MEETING_SCRIPT,
  NO_DISPATCH_REFUSAL,
  UNREAD_NOTE_REFUSAL,
  WRITER_TOOL_REFUSAL,
  idRefusal,
  isInside,
  meetingIdOf,
  meetingWriterPathRefusal,
  meetingWriterRefusal,
  meetingsDirOf,
  overwriteRefusal,
  watchPathsOf,
} from './mods/meetings'
import type { ModHook } from './mods/fallback'
import { markerOf, transcriptFileOf } from './mods/fallback'
import { NAME as PENDING, REFUSAL as PENDING_REFUSAL, USAGE as PENDING_USAGE, outcomeOf, reportOf as pendingReportOf, requestOf } from './mods/pending-summaries'
import { EMPTY, countRequest, countTurn, statusOf } from './mods/request-meter'
import { countOf, factsOf, healthOf, learningsAfter, lineOf, noticesOf, rowsOf, skillNameOf } from './mods/status-line'
import type { VaultTool } from './mods/vault-write'
import {
  TEXT_FIELD,
  fixPath,
  frontmatterProblems,
  frontmatterRefusal,
  isNote,
  needsRoot,
  reservedRefusalOf,
  resolvedOf,
  rewriteLinks,
  sourceAdvice,
  vaultToolOf,
  wikiTargets,
} from './mods/vault-write'

const meter = atom({ plugin: 'workbench-core', key: 'meter' } as const, EMPTY)
const cache = atom({ plugin: 'workbench-core', key: 'cache' } as const, EMPTY_CACHE)
// Whether a person opened the current turn, so the question rule applies.
const turnAttended = atom({ plugin: 'workbench-core', key: 'turnAttended' } as const, false)
// Whether the question rule already re-prompted in the current turn.
const reprompted = atom({ plugin: 'workbench-core', key: 'reprompted' } as const, false)
const teardownReminded = atom({ plugin: 'workbench-core', key: 'teardownReminded' } as const, false)
const delegationReminded = atom({ plugin: 'workbench-core', key: 'delegationReminded' } as const, '')
const commitApproval = atom({ plugin: 'workbench-core', key: 'commitApproval' } as const, 'none')
const turnRequest = atom({ plugin: 'workbench-core', key: 'turnRequest' } as const, [])
const turnIntent = atom({ plugin: 'workbench-core', key: 'turnIntent' } as const, null)
const pendingLines = atom({ plugin: 'workbench-core', key: 'pendingLines' } as const, {})
const remoteUrls = atom({ plugin: 'workbench-core', key: 'remoteUrls' } as const, {})
const pendingReleases = atom({ plugin: 'workbench-core', key: 'pendingReleases' } as const, [])
const turnScheduled = atom({ plugin: 'workbench-core', key: 'turnScheduled' } as const, false)
const turnForwards = atom({ plugin: 'workbench-core', key: 'turnForwards' } as const, false)
const statusLine = atom({ plugin: 'workbench-core', key: 'statusLine' } as const, null)
const learnings = atom({ plugin: 'workbench-core', key: 'learnings' } as const, {})
const replyRows = atom({ plugin: 'workbench-core', key: 'replyRows' } as const, null)
const notices = atom({ plugin: 'workbench-core', key: 'notices' } as const, [])
const pane = atom({ plugin: 'workbench-core', key: 'pane' } as const, { title: '', text: '' })
const capture = atom({ plugin: 'workbench-core', key: 'capture' } as const, { turns: 0, hasFired: false, written: [] })
const recall = atom({ plugin: 'workbench-core', key: 'recall' } as const, { seen: [], queries: [] })
const progressRecalled = atom({ plugin: 'workbench-core', key: 'progressRecalled' } as const, false)
const recallPrompt = atom({ plugin: 'workbench-core', key: 'recallPrompt' } as const, '')
const intake = atom({ plugin: 'workbench-core', key: 'intake' } as const, { task: 0, checked: 0 })
const outwardDenied = atom({ plugin: 'workbench-core', key: 'outwardDenied' } as const, [])
const mcpRefusals = atom({ plugin: 'workbench-core', key: 'mcpRefusals' } as const, {})
const sourceReads = atom({ plugin: 'workbench-core', key: 'sourceReads' } as const, {})
const TRANSCRIPT = { plugin: 'workbench-core', key: 'transcriptPath' } as const
// Unset until known: a status entry for a fact not known yet is left out.
const ORCHESTRATOR_ON = { plugin: 'workbench-core', key: 'orchestratorOn' } as const
const MEMORY_HEALTH = { plugin: 'workbench-core', key: 'memoryHealth' } as const
const STARTED_AT = { plugin: 'workbench-core', key: 'startedAt' } as const
const NOTICES_MTIME = { plugin: 'workbench-core', key: 'noticesMtime' } as const
const DEFERRED_START = { plugin: 'workbench-core', key: 'deferredStart' } as const

// The one pane: /memory-status and /notices each fill it.
const PANE = 'workbench-core'
const COMMANDS = [
  { name: 'orchestrator', description: 'Orchestrator mode for this session: on, off, or status', argumentHint: '[on|off|status]' },
  { name: 'memory-status', description: "The shared memory server's facts, in a pane" },
  { name: 'notices', description: 'The warmup notices from this session start, in a pane' },
  {
    name: PENDING,
    description: 'Dispatch summary-writers for the pending session summaries, or for one session by id',
    argumentHint: '[<session-id> [--overwrite]]',
  },
] as const
const OURS: ReadonlySet<string> = new Set(COMMANDS.map(command => command.name))
// How long after session start the first memory probe and the first notices
// read run, and the second read: memory-server-up.sh can hold SessionStart up to
// 15 s before session-warmup.sh writes the notices file. Each probe after that
// reads the file again when it changed.
const SETTLE_MS = 3000
const NOTICES_LATE_MS = 20_000
// Every session reads the one notices file, and every session start rewrites
// it. A rewrite later than this after this session's start is another
// session's, so it is not shown here.
const NOTICES_WINDOW_MS = 120_000
const PROBE_EVERY_MS = 60_000
const DEFERRED_MS = 0
const START_LIMIT_MS = 15_000
const DEFERRED_TIMEOUT_MS = 120_000

// Whether a finished reply leaves a question for Mike in prose. A classifier
// that fails, or answers with neither label, falls back to the deterministic
// reading, so a question is never let through only because the classifier
// could not answer.
async function asksInProse($: EngineInterface, reply: string): Promise<boolean> {
  const prose = proseOf(reply)
  if (!hasCandidate(prose)) return false
  try {
    const label = await $.model.classify(classifierText(prose), LABELS)
    if (label === ASKS_USER) return true
    if (label === ASKS_NOTHING) return false
  } catch {
    // The deterministic reading below decides.
  }
  return endsOnQuestion(prose)
}

// Whether this load drew a status line yet. A clear with nothing drawn is
// skipped, so a session start with nothing to show draws nothing.
let hasDrawn = false

// The status line: the meter, then every workbench fact known so far.
async function drawStatus($: EngineInterface): Promise<void> {
  const figures = await read($, meter)
  const { value: isOn } = await $.state.get(ORCHESTRATOR_ON)
  const { value: health } = await $.state.get(MEMORY_HEALTH)
  const rows = await read($, replyRows)
  const facts = factsOf({
    memoryHealth: health,
    orchestratorOn: isOn,
    replyRows: rows ?? undefined,
    learnings: await read($, learnings),
    notices: await read($, notices),
  })
  const isMetered = figures.turns > 0 || figures.first !== null
  const line = lineOf(isMetered ? statusOf(figures) : undefined, [...cacheFactsOf(await read($, cache)), ...facts])
  if (line === undefined && !hasDrawn) return
  hasDrawn = true
  await update($, statusLine, () => line ?? null)
}

// The legacy file the bash gates read for this session, or undefined when the
// session id cannot name one.
async function legacyFile($: EngineInterface): Promise<string | undefined> {
  return legacyFileOf(await $.session.id(), await $.env.get('WORKBENCH_ORCHESTRATOR_STATE_DIR'), await $.env.get('HOME'))
}

// Orchestrator mode for this session. Seeded once, from the mode stored for
// this session id, else from the legacy file an older build may have left.
async function orchestratorOn($: EngineInterface): Promise<boolean> {
  const { value } = await $.state.get(ORCHESTRATOR_ON)
  if (value !== undefined) return value
  const id = await $.session.id()
  const stored = offSessionsOf(await $.store.get(STORE_KEY), await $.clock.now())
  const file = await legacyFile($)
  const isOn = !(id in stored) && !(file !== undefined && isOffFile(await legacyEntry($, file)))
  await $.state.set(ORCHESTRATOR_ON, isOn)
  return isOn
}

// The legacy file's directory entry as it stands, a symbolic link included and
// never followed, or undefined when there is none.
async function legacyEntry($: EngineInterface, file: string): Promise<FsEntry | undefined> {
  const cut = file.lastIndexOf('/')
  const entries = await $.fs.list(file.slice(0, cut)).catch(() => [])
  return entries.find(entry => entry.name === file.slice(cut + 1))
}

// What counts as off, here and in both bash gates (`[ -f ] && [ ! -L ]`): a
// regular file that is not a symbolic link. A directory or a link planted at
// the path is not a mode anyone chose.
const isOffFile = (entry: FsEntry | undefined): boolean => entry !== undefined && entry.kind === 'file' && !entry.isLink

// Puts the legacy path in line with the mode: a regular file when off, nothing
// when on. Anything else there, a directory or a symbolic link, is removed with
// `rm -rf -- <path>`, which removes that one entry and never follows a link,
// and is never written through. The entry is listed again before the write, so
// a link or directory planted after the removal is left unwritten: the gates
// then find no regular file and stay on. A link planted in the instant between
// that listing and the write is the one race left, as $.fs.write has no
// no-follow mode.
async function mirror($: EngineInterface, isOn: boolean): Promise<void> {
  const file = await legacyFile($)
  if (file === undefined) return
  const entry = await legacyEntry($, file)
  if (!isOn && isOffFile(entry)) return
  if (entry !== undefined) await $.process.run(['rm', '-rf', '--', file])
  if (isOn) return
  if ((await legacyEntry($, file)) === undefined) await $.fs.write(file, '')
}

async function setOrchestrator($: EngineInterface, isOn: boolean): Promise<void> {
  const id = await $.session.id()
  const now = await $.clock.now()
  await $.state.set(ORCHESTRATOR_ON, isOn)
  await $.store.set(STORE_KEY, withMode(offSessionsOf(await $.store.get(STORE_KEY), now), id, isOn, now))
  await mirror($, isOn)
}

// ─── the delegation reminder (hooks/mods/delegation.ts) ─────────────────────

const isLinkAt = ($: EngineInterface, path: string): Promise<boolean> =>
  $.fs.stat(path).then(
    stat => stat.isLink,
    () => false,
  )
const isDirAt = ($: EngineInterface, path: string): Promise<boolean> =>
  $.fs.stat(path).then(
    stat => stat.kind === 'dir',
    () => false,
  )

// The physical path a write target would land at, or undefined when it cannot
// be settled: a relative path, a name that is empty, `.` or `..`, a target or
// a missing folder that is a symbolic link (Write writes through it), a `.` or
// `..` below the deepest existing folder, or a folder that does not resolve.
// The deepest existing folder is resolved through realPath, so
// `<root>/link/x` and `<root>/../x` cannot pass a prefix test.
async function physicalTarget($: EngineInterface, path: string): Promise<string | undefined> {
  const split = splitTarget(path)
  if (split === undefined || (await isLinkAt($, path))) return undefined
  let { dir, name: rest } = split
  while (dir !== '' && !(await isDirAt($, dir))) {
    if (await isLinkAt($, dir)) return undefined
    const cut = dir.lastIndexOf('/')
    rest = `${dir.slice(cut + 1)}/${rest}`
    dir = dir.slice(0, cut)
  }
  if (hasDotPart(rest)) return undefined
  const real = (await $.fs.stat(dir || '/', { resolve: true })).realPath
  return real === undefined ? undefined : `${real.replace(/\/+$/, '')}/${rest}`
}

// Whether a workbench-dev-team plugin is installed: any
// $HOME/.claude/plugins/cache/<marketplace>/workbench-dev-team folder.
async function hasDevTeam($: EngineInterface, home: string): Promise<boolean> {
  const cache = `${home}/.claude/plugins/cache`
  const entries = await $.fs.list(cache).catch(() => [])
  for (const entry of entries) {
    if (await isDirAt($, `${cache}/${entry.name}/workbench-dev-team`)) return true
  }
  return false
}

// The reminder for one main-loop whole-file write, or undefined for silence.
// Rejects on any failure, and the caller reads a rejection as silence.
async function delegationReminder($: EngineInterface, e: { tool: string; agentId?: string; file_path?: unknown; notebook_path?: unknown }): Promise<string | undefined> {
  if (!isWholeFileWrite(e.tool)) return undefined
  if ((await $.workbench.callerLane(e.agentId === undefined ? {} : { agentId: e.agentId })) !== 'main') return undefined
  if (!(await $.workbench.orchestratorIsOn())) return undefined
  const target = await physicalTarget($, targetOf(e))
  if (target !== undefined && isInRoots(target, await $.workbench.scratchRoots())) return undefined
  const home = await $.env.get('HOME')
  if (!home) return undefined
  // Once per session. The store is read first, so a session reminded in an
  // earlier process stays quiet. Then the $.state change decides a race: only
  // the change that saw another session's id wins. The store is written last,
  // and a write that fails rejects, so the reminder is never shown unrecorded.
  const id = await $.session.id()
  const now = await $.clock.now()
  const stored = remindedOf(await $.store.get(REMIND_STORE_KEY), now)
  if (id in stored) return undefined
  let isFirst = false
  await update($, delegationReminded, seen => {
    isFirst = seen !== id
    return id
  })
  if (!isFirst) return undefined
  await $.store.set(REMIND_STORE_KEY, { ...stored, [id]: now })
  return reminderOf(await hasDevTeam($, home))
}

// The brief check is pure (checkBrief), so the only failures are the reads
// around it, and any that rejects reaches the tool.call hook's .catch, which
// refuses Agent because Agent is in GUARDED. The dev-team probe only adds a
// line to a refusal, so a failed probe drops the line.
async function dispatchVerdict($: EngineInterface, prompt: unknown, type: unknown): Promise<{ deny?: string; hints?: readonly string[] }> {
  // The mode is read from $.state and $.store (orchestratorOn), so a legacy
  // file that cannot be named (HOME unset, or a session id that cannot name a
  // file) never stands this gate down.
  if ((await $.workbench.callerLane({})) !== 'main') return {}
  if ((await $.env.get('WORKBENCH_ORCHESTRATOR')) === '0' || !(await orchestratorOn($))) return {}
  const text = typeof prompt === 'string' ? prompt : ''
  const check = checkBrief(text)
  if (check.isComplete) return check.shape === 'brief' ? { hints: [dispatchHintOf(text), unitHintOf(check, type)].filter(hint => hint !== undefined) } : {}
  const home = await $.env.get('HOME')
  const hasTeam = home ? await hasDevTeam($, home).catch(() => false) : false
  return { deny: dispatchDenyOf(check.missing, BRIEF_SLOTS, hasTeam) }
}

async function probeMemory($: EngineInterface): Promise<void> {
  const { stdout } = await $.process.run(['bash', `${$.plugin.root}/scripts/memory-health.sh`], { timeoutMs: 15_000 })
  const health = healthOf(stdout)
  if (health !== undefined) await $.state.set(MEMORY_HEALTH, health)
  await drawStatus($)
}

async function repairFalseBare($: EngineInterface, dir: string): Promise<string | undefined> {
  const { stdout } = await $.process.run(['bash', `${$.plugin.root}/hooks/lib/false-bare.sh`, dir], { timeoutMs: 10_000 })
  const repo = stdout.trim()
  return repo.startsWith('/') ? repo : undefined
}

async function repairBeforeGit($: EngineInterface, line: unknown, isAttended: boolean): Promise<void> {
  if (typeof line !== 'string' || !line.includes('git') || !runsGit(parseShell(line))) return
  const repo = await repairFalseBare($, await $.session.cwd())
  if (repo !== undefined && isAttended) $.ui.toast(repairedNotice(repo), { timeoutMs: 10_000 })
}

const noticesFile = async ($: EngineInterface): Promise<string | undefined> => {
  const home = await $.env.get('HOME')
  return home ? `${home}/.claude-workbench/warmup-notices.md` : undefined
}

// The warmup notices reach Mike here, never through the model: a toast naming
// each one, a count on the status line, and the whole file behind /notices.
// A file older than the session is the previous session's, still waiting for
// session-warmup.sh to rewrite it, so it is left for a later read. A file read
// once is read again only when its mtime changes, and only within
// NOTICES_WINDOW_MS of the start: a later rewrite is another session's.
async function deliverNotices($: EngineInterface): Promise<void> {
  const file = await noticesFile($)
  if (file === undefined || !(await $.fs.exists(file))) return
  const { mtimeMs } = await $.fs.stat(file)
  const { value: startedAt = 0 } = await $.state.get(STARTED_AT)
  const { value: shown } = await $.state.get(NOTICES_MTIME)
  if (mtimeMs < startedAt || mtimeMs > startedAt + NOTICES_WINDOW_MS || mtimeMs === shown) return
  const headings = noticesOf(await $.fs.read(file))
  await $.state.set(NOTICES_MTIME, mtimeMs)
  await update($, notices, () => headings)
  await drawStatus($)
  if (headings.length > 0) $.ui.toast(`Warmup notices: ${headings.join('; ')}. Run /notices to read them.`, { timeoutMs: 10_000 })
}

async function showPane($: EngineInterface, content: PaneContent): Promise<void> {
  await update($, pane, () => content)
  await $.ui.open({ id: PANE, title: content.title })
}

async function isCommitGated($: EngineInterface, sessionAttended: boolean | undefined, agentId: string | undefined): Promise<boolean> {
  if (sessionAttended === false || (await $.env.get('WORKBENCH_DEV_TEAM_PIPELINE')) === '1') return false
  const lane = await $.workbench.callerLane(agentId === undefined ? {} : { agentId }).catch((): WorkbenchCallerLane => 'main')
  if (lane !== 'main') return false
  return !(await read($, turnScheduled))
}

async function isAgentLane($: EngineInterface, agentId: string | undefined, sessionAttended: boolean | undefined): Promise<boolean> {
  if (agentId !== undefined || sessionAttended === false || (await $.env.get('WORKBENCH_DEV_TEAM_PIPELINE')) === '1') return true
  return (await $.workbench.callerLane({}).catch((): WorkbenchCallerLane => 'main')) !== 'main'
}

async function releaseRefusalOf($: EngineInterface, line: string, agentId: string | undefined, sessionAttended: boolean | undefined): Promise<string | undefined> {
  const agentRelease = agentReleaseRefusalOf(line)
  return agentRelease !== undefined && (await isAgentLane($, agentId, sessionAttended)) ? agentRelease : undefined
}

const configOf = ($: EngineInterface, cwd: string, pattern: string): Promise<string | undefined> =>
  $.process
    .run(['git', '-C', cwd, 'config', '--get-regexp', pattern], { timeoutMs: 10_000 })
    .then(({ exitCode, stdout }) => (exitCode === 0 ? stdout : exitCode === 1 ? '' : undefined), () => undefined)

const entriesOf = (text: string | undefined): string[] | undefined => text?.split('\n').map(entry => entry.trim()).filter(entry => entry !== '')

const remotesOf = ($: EngineInterface, cwd: string): Promise<{ name: string; url: string }[] | undefined> =>
  $.process
    .run(['git', '-C', cwd, 'remote', '-v'], { timeoutMs: 10_000 })
    .then(
      ({ exitCode, stdout }) =>
        exitCode !== 0
          ? undefined
          : stdout.split('\n').flatMap(entry => {
              const match = /^(\S+)\t(\S+) \(fetch\)$/.exec(entry.trim())
              return match === null ? [] : [{ name: match[1] as string, url: match[2] as string }]
            }),
      () => undefined,
    )

async function pendingReleaseOf($: EngineInterface, command: string): Promise<PendingRelease | undefined> {
  const cwd = await $.session.cwd()
  const resolved = entriesOf(await configOf($, cwd, '^remote\\..*\\.gh-resolved$'))
  const remotes = await remotesOf($, cwd)
  const origin = originRepoOf(remotes?.find(remote => remote.name === 'origin')?.url)
  const env = (await $.env.get('GH_REPO')) ?? ''
  const github = remotes?.filter(remote => originRepoOf(remote.url) !== undefined)
  const isOrigin =
    resolved !== undefined && github !== undefined && (resolved.length > 0 ? resolved.every(entry => entry === 'remote.origin.gh-resolved base') : github.length === 1 && github[0]?.name === 'origin')
  const release = releaseIdOf(command, env !== '' ? repoSlugOf(env) : isOrigin ? origin : undefined)
  if (release === undefined) return undefined
  const top = release.repo === origin ? await gitOut($, cwd, ['rev-parse', '--show-toplevel']) : undefined
  return { ...release, names: top === undefined ? [release.repo] : [release.repo, top] }
}

async function ghRepoAt($: EngineInterface, dir: string): Promise<string | undefined> {
  const resolved = entriesOf(await configOf($, dir, '^remote\\..*\\.gh-resolved$'))
  const remotes = await remotesOf($, dir)
  if (resolved === undefined || remotes === undefined) return undefined
  const names = resolved.length > 0 ? resolved.map(entry => /^remote\.(.+)\.gh-resolved base$/.exec(entry)?.[1]) : remotes.filter(remote => originRepoOf(remote.url) !== undefined).map(remote => remote.name)
  const [name] = names
  return names.length === 1 && name !== undefined ? originRepoOf(remotes.find(remote => remote.name === name)?.url) : undefined
}

async function boundMergeTargetsOf($: EngineInterface, targets: readonly MergeTarget[], line: string): Promise<MergeTarget[]> {
  if (!targets.some(target => target.isGh && target.repo === undefined)) return [...targets]
  const env = (await $.env.get('GH_REPO')) ?? ''
  const home = await $.env.get('HOME')
  const cwd = await $.session.cwd()
  const dirs = ghPlacesOf(line).flatMap(moves => dirsOf(moves, cwd, home))
  const repos = env !== '' ? [repoSlugOf(env)] : await Promise.all(dirs.map(dir => (dir?.startsWith('/') ? ghRepoAt($, dir) : undefined)))
  const [repo] = repos
  const bound = repos.length > 0 && repo !== undefined && repos.every(each => each === repo) ? repo : null
  return targets.map(target => (target.isGh && target.repo === undefined ? { ...target, repo: bound } : target))
}

async function askRefusal($: EngineInterface, missing: readonly Gated[], command: string, dir: string, isApart = false): Promise<string> {
  const release = missing.length === 1 && missing[0] === 'release' ? await pendingReleaseOf($, command) : undefined
  if (release !== undefined) await update($, pendingReleases, releases => [...releases.filter(each => !sameRelease(each, release)), release])
  const kind = release === undefined ? lineKindOf(missing, command) : undefined
  if (kind !== undefined) await update($, pendingLines, lines => ({ ...lines, [command]: kind }))
  const rewrites = [...rewriteKindsOf(command), ...(isApart ? (['history'] as const) : [])]
  const facts = { ...(await askFactsOf($, command, dir)), rewrites, ...(isApart ? { isApart: true as const } : {}) }
  return askRefusalOf(missing, release === undefined ? facts : { ...facts, release })
}

async function pickedReleaseOf($: EngineInterface, approval: Approval, command: string): Promise<PendingRelease | undefined> {
  return approval !== 'none' && approval.release !== undefined ? pendingReleaseOf($, command) : undefined
}

async function commitGuardOf($: EngineInterface, command: unknown, agentId: string | undefined, sessionAttended: boolean | undefined, isPlainFree: boolean, isGatedLane: boolean, rulesOf: RulesOf): Promise<string | undefined> {
  const line = typeof command === 'string' ? command : ''
  const lane = await $.workbench.callerLane(agentId === undefined ? {} : { agentId }).catch(() => undefined)
  const isTurnUnattended = sessionAttended === true && !(await read($, turnAttended))
  const isUnattended = sessionAttended !== true || isTurnUnattended
  const turn = !isTurnUnattended ? undefined : (await read($, turnScheduled)) ? ('scheduled' as const) : ('outside' as const)
  const isMergePicked =
    isGatedLane && turn === 'outside' && isPlainPrMergeLine(line) && (await $.env.get('GH_REPO')) === undefined && isMergePick(await read($, commitApproval))
  const merges = isGatedLane && turn === 'outside' && !isMergePicked ? mergesOf(line) : undefined
  const free = merges !== undefined && merges.local.length + merges.pr > 0 ? await outsideFreedomOf($, rulesOf, line, merges) : undefined
  if (free === 'pull-request') return PULL_REQUEST_ROUTE_REFUSAL
  return commitVerdict(parseShell(line), line, { lane, isUnattended, isPlainFree, ...(turn === undefined ? {} : { turn }), isMergePicked, isMergeFree: free === 'direct' })?.deny
}

const isMergePick = (approval: Approval): boolean => approval !== 'none' && approval.action === 'merge' && approval.line === undefined && approval.release === undefined

async function isSubAgentCaller($: EngineInterface, agentId: string | undefined): Promise<boolean> {
  const lane = await $.workbench.callerLane(agentId === undefined ? {} : { agentId }).catch(() => undefined)
  return lane !== 'main' && lane !== 'top-level-agent'
}

const MIRROR_OFF: ReadonlySet<string> = new Set(['false', 'no', 'off', '0'])

async function widensPushAt($: EngineInterface, dir: string): Promise<boolean> {
  const settings = await $.process.run(['git', '-C', dir, 'config', '--get-regexp', '^remote\\..*\\.(mirror|push)$'], { timeoutMs: 10_000 }).catch(() => undefined)
  if (settings === undefined || (settings.exitCode !== 0 && settings.exitCode !== 1)) return true
  return settings.stdout
    .split('\n')
    .filter(entry => entry.trim() !== '')
    .some(entry => {
      const [key = '', value = ''] = entry.trim().split(/\s+/)
      return key.toLowerCase().endsWith('.push') || !MIRROR_OFF.has(value.toLowerCase())
    })
}

async function isOrdinaryShapeAt($: EngineInterface, call: PushCall, held?: Readonly<Record<string, string>>): Promise<boolean> {
  const dir = call.dir ?? (await $.session.cwd())
  const run = (args: readonly string[]) => $.process.run(['git', '-C', dir, ...args], { timeoutMs: 10_000 }).catch(() => undefined)
  if (await widensPushAt($, dir)) return false
  if (call.remote !== undefined && (await run(['remote', 'get-url', '--push', call.remote]))?.exitCode !== 0) return false
  if (!(await isPinnedPushAt($, dir, call.remote, held))) return false
  if ((await landingsAt($, dir, call, false)).length > 0) return false
  for (const ref of call.refs) {
    if (ref === 'HEAD') continue
    const name = ref.replace(/^refs\/heads\//, '')
    if (name.startsWith('refs/')) return false
    if ((await run(['show-ref', '--verify', '--quiet', `refs/heads/${name}`]))?.exitCode !== 0) return false
    if ((await run(['show-ref', '--verify', '--quiet', `refs/tags/${name}`]))?.exitCode !== 1) return false
  }
  return true
}

const pushRemoteOfBranch = async ($: EngineInterface, dir: string, branch: string): Promise<string> =>
  (await gitOut($, dir, ['for-each-ref', '--format=%(push:remotename) %(push:remoteref)', `refs/heads/${branch}`]))?.split(' ')[0] ?? ''

async function isPinnedPushAt($: EngineInterface, dir: string, remote: string | undefined, held?: Readonly<Record<string, string>>): Promise<boolean> {
  const branch = remote === undefined ? await gitOut($, dir, ['symbolic-ref', '--short', '-q', 'HEAD']) : undefined
  const name = remote ?? (branch === undefined ? undefined : await pushRemoteOfBranch($, dir, branch))
  if (name === undefined || name === '' || name.includes('/')) return false
  const repo = held === undefined ? await pinRemotes($, dir) : await gitOut($, dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const urls = (await gitOut($, dir, ['remote', 'get-url', '--push', '--all', name]))?.split('\n').map(url => url.trim())
  const pinned = repo === undefined ? undefined : (held ?? (await read($, remoteUrls)))[remoteKeyOf(repo, name)]
  return pinned !== undefined && pinned !== '' && urls !== undefined && urls.length > 0 && urls.every(url => url === pinned)
}

const SAME_NAME_PUSHES: ReadonlySet<string> = new Set(['current', 'matching', 'simple'])

async function bareTargetAt($: EngineInterface, dir: string, branch: string, remote: string): Promise<string | undefined> {
  const mode = await configValueOf($, dir, 'push.default')
  if (mode === undefined) return undefined
  const kind = (mode ?? 'simple').toLowerCase()
  if (SAME_NAME_PUSHES.has(kind)) return branch
  if (kind !== 'upstream') return undefined
  const upstream = await configValueOf($, dir, `branch.${branch}.remote`)
  const merge = await configValueOf($, dir, `branch.${branch}.merge`)
  return remote !== '' && upstream === remote && merge?.startsWith('refs/heads/') ? merge.slice('refs/heads/'.length) : undefined
}

async function landingsAt($: EngineInterface, dir: string, call: PushCall, isStrict: boolean): Promise<MergeTarget[]> {
  const branch = await gitOut($, dir, ['symbolic-ref', '--short', '-q', 'HEAD'])
  const remote = call.remote ?? (branch === undefined ? '' : await pushRemoteOfBranch($, dir, branch))
  const head = remote === '' ? undefined : await gitOut($, dir, ['symbolic-ref', '-q', `refs/remotes/${remote}/HEAD`])
  const nameOf = (ref: string): string | undefined => {
    const name = ref === 'HEAD' ? branch : ref.replace(/^refs\/heads\//, '')
    return name === undefined || name === '' || name === 'HEAD' || name.startsWith('refs/') ? undefined : name
  }
  const pairs =
    call.refs.length === 0
      ? [{ source: branch, target: branch === undefined ? undefined : nameOf((await bareTargetAt($, dir, branch, remote)) ?? ''), isSpelled: false }]
      : call.refs.map(ref => {
          const [source = '', target] = ref.split(':')
          return { source: nameOf(source), target: target === 'HEAD' ? undefined : nameOf(target ?? source), isSpelled: target !== undefined }
        })
  return pairs
    .filter(({ source, target, isSpelled }) =>
      target === undefined ? isStrict || isSpelled || source !== undefined : isDefaultRef(target, head) && (source !== target || (isStrict && isSpelled)),
    )
    .map(({ source, target }) => ({ refs: source === undefined ? [] : [source], bases: target === undefined ? [] : [target] }))
}

type PushLanding = { dir: string | undefined; call: PushCall; targets: readonly MergeTarget[] }

async function pushLandingsOf($: EngineInterface, line: string): Promise<PushLanding[]> {
  const pushes = pushStatementsOf(line)
  const cwd = await $.session.cwd()
  const steps = readLine(line).dir
  const shared = pushes.length === 1 ? dirOf(steps, cwd, await $.env.get('HOME')) : steps !== undefined && steps !== null && steps.length === 0 ? cwd : undefined
  const landings: PushLanding[] = []
  for (const push of pushes) {
    const dir = push.own === null ? undefined : (push.own ?? shared)
    const { call } = push
    if (call === undefined) continue
    if (dir === undefined) {
      if (call.refs.some(ref => ref.includes(':'))) landings.push({ dir, call, targets: [{ refs: [], bases: [] }] })
      continue
    }
    const targets = await landingsAt($, dir, call, false)
    if (targets.length > 0) landings.push({ dir, call, targets })
  }
  return landings
}

async function followsTagsAt($: EngineInterface, dir: string): Promise<boolean | undefined> {
  const value = await configValueOf($, dir, 'push.followTags')
  return value === undefined ? undefined : value !== null && !MIRROR_OFF.has(value.toLowerCase())
}

const NO_RECURSION: ReadonlySet<string> = new Set(['false', 'no', 'off', '0', 'check'])

async function recursesAt($: EngineInterface, dir: string): Promise<boolean> {
  for (const key of ['push.recurseSubmodules', 'submodule.recurse']) {
    const value = await configValueOf($, dir, key)
    if (value === undefined || (value !== null && !NO_RECURSION.has(value.toLowerCase()))) return true
  }
  return false
}

async function namesTagAt($: EngineInterface, dir: string, refs: readonly string[]): Promise<boolean> {
  for (const ref of refs) {
    const source = ref.replace(/^\+/, '').split(':')[0] ?? ''
    if (source === '' || source === 'HEAD') continue
    if ((await gitOut($, dir, ['rev-parse', '--verify', '--quiet', '--symbolic-full-name', source]))?.startsWith('refs/tags/')) return true
    if ((await gitOut($, dir, ['cat-file', '-t', source])) === 'tag') return true
    if (source.startsWith('refs/')) continue
    const has = async (kind: string) => (await $.process.run(['git', '-C', dir, 'show-ref', '--verify', '--quiet', `refs/${kind}/${source}`], { timeoutMs: 10_000 }).catch(() => undefined))?.exitCode
    const [tag, branch] = [await has('tags'), await has('heads')]
    if (tag === 0 && branch === 1) return true
  }
  return false
}

type FollowedTags = readonly string[] | undefined | 'submodules'

const followedRefusalOf = (tags: FollowedTags): string | undefined =>
  tags === 'submodules' ? SUBMODULE_TAGS_REFUSAL : tags === undefined || tags.length > 0 ? followTagsRefusalOf(tags) : undefined

const BESIDE_PUSH: ReadonlySet<string> = new Set(['add', 'commit', 'status', 'push', 'config'])
const BESIDE_COMMANDS: ReadonlySet<string> = new Set(['cd'])
const TAG_SENDERS: ReadonlySet<string> = new Set(['send-pack', 'http-push'])
const BUILTIN_GIT: ReadonlySet<string> = new Set([
  'add', 'am', 'annotate', 'apply', 'archive', 'bisect', 'blame', 'branch', 'bundle', 'cat-file', 'check-ignore', 'checkout', 'cherry', 'cherry-pick',
  'clean', 'clone', 'commit', 'config', 'count-objects', 'describe', 'diff', 'diff-tree', 'fetch', 'for-each-ref', 'format-patch', 'fsck', 'gc', 'grep',
  'hash-object', 'help', 'init', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'merge', 'merge-base', 'mv', 'name-rev', 'notes', 'pull', 'push', 'range-diff',
  'rebase', 'reflog', 'remote', 'reset', 'restore', 'rev-list', 'rev-parse', 'revert', 'rm', 'shortlog', 'show', 'show-ref', 'sparse-checkout', 'stash',
  'status', 'submodule', 'switch', 'symbolic-ref', 'tag', 'update-index', 'update-ref', 'var', 'verify-commit', 'verify-tag', 'version', 'worktree', 'write-tree',
])
const API_FIELDS = /^(-f|-F|--field|--raw-field|--input)(=|$)/
const WRITE_METHOD = /^(POST|PATCH|PUT|DELETE)$/i

const isTagApiWrite = (words: readonly string[]): boolean => {
  const isTagTarget = words.some(word => /(^|\/)git\/tags\b/.test(word)) || (words.some(word => /(^|\/)git\/refs\b/.test(word)) && words.some(word => word.includes('refs/tags')))
  const isWrite = words.some(
    (word, at) =>
      API_FIELDS.test(word) ||
      ((word === '-X' || word === '--method') && WRITE_METHOD.test(words[at + 1] ?? '')) ||
      /^(-X|--method=)(POST|PATCH|PUT|DELETE)$/i.test(word),
  )
  return isTagTarget && isWrite
}

async function isTagSourceAt($: EngineInterface, dir: string, ref: string): Promise<boolean> {
  const source = ref.replace(/^\+/, '').split(':')[0] ?? ''
  if (source === 'HEAD') return false
  const name = source.replace(/^refs\/heads\//, '')
  if (name === '' || name.startsWith('refs/')) return true
  if ((await $.process.run(['git', '-C', dir, 'show-ref', '--verify', '--quiet', `refs/heads/${name}`], { timeoutMs: 10_000 }).catch(() => undefined))?.exitCode !== 0) return true
  return namesTagAt($, dir, [source])
}

async function unattendedRefusalOf($: EngineInterface, line: string, held: Readonly<Record<string, string>>, isLineOnly = false): Promise<string | undefined> {
  const { statements } = parseShell(line)
  const cwd = await $.session.cwd()
  for (const st of statements) {
    if (st.name === 'git-send-pack' || st.name === 'git-http-push') return UNATTENDED_PUSH_REFUSAL
    if (st.name === 'gh' && st.args[st.subcommandAt] === 'api' && isTagApiWrite(st.args)) return UNATTENDED_PUSH_REFUSAL
    if (st.name !== 'git' || st.subcommandAt < 0) continue
    const sub = (st.args[st.subcommandAt] ?? '').toLowerCase()
    if (TAG_SENDERS.has(sub)) return UNATTENDED_PUSH_REFUSAL
    if (BUILTIN_GIT.has(sub)) continue
    const globals = st.args.slice(0, st.subcommandAt)
    const at = globals.indexOf('-C')
    const dir = at === -1 ? cwd : (globals[at + 1] ?? '')
    if (!dir.startsWith('/')) return UNATTENDED_PUSH_REFUSAL
    const alias = await $.process.run(['git', '-C', dir, 'config', '--get', `alias.${sub}`], { timeoutMs: 10_000 }).catch(() => undefined)
    if (alias === undefined || alias.exitCode !== 1) return UNATTENDED_PUSH_REFUSAL
  }
  const pushes = pushStatementsOf(line)
  if (isLineOnly || pushes.length === 0) return undefined
  const isBeside = (st: (typeof statements)[number]): boolean =>
    BESIDE_COMMANDS.has(st.name) || (st.name === 'git' && st.subcommandAt >= 0 && BESIDE_PUSH.has((st.args[st.subcommandAt] ?? '').toLowerCase()))
  if (changesConfigOf(line) || !statements.every(isBeside)) return UNATTENDED_PUSH_REFUSAL
  const steps = readLine(line).dir
  const shared = pushes.length === 1 ? dirOf(steps, cwd, await $.env.get('HOME')) : steps !== undefined && steps !== null && steps.length === 0 ? cwd : undefined
  for (const push of pushes) {
    if (push.isResetCounted) return BRANCH_RESET_REFUSAL
    if (push.isLocal) return UNATTENDED_PUSH_REFUSAL
    const dir = push.own === null ? undefined : (push.own ?? shared)
    const { call } = push
    if (dir === undefined || call === undefined || push.isTagPush || push.isRecursing) return UNATTENDED_PUSH_REFUSAL
    if (call.remote !== undefined && (await $.process.run(['git', '-C', dir, 'remote', 'get-url', '--push', call.remote], { timeoutMs: 10_000 }).catch(() => undefined))?.exitCode !== 0) return UNATTENDED_PUSH_REFUSAL
    if (!(await isPinnedPushAt($, dir, call.remote, held))) return UNPINNED_REMOTE_REFUSAL
    if ((await landingsAt($, dir, call, true)).length > 0) return UNATTENDED_LANDING_REFUSAL
    for (const ref of call.refs) {
      if (await isTagSourceAt($, dir, ref)) return UNATTENDED_PUSH_REFUSAL
    }
    if (call.isNoRecurse !== true && (await recursesAt($, dir))) return UNATTENDED_PUSH_REFUSAL
    if (await widensPushAt($, dir)) return UNATTENDED_PUSH_REFUSAL
  }
  return undefined
}

async function tagRefusalOf($: EngineInterface, line: string, isGated: boolean): Promise<string | undefined> {
  const pushes = pushStatementsOf(line)
  const cwd = await $.session.cwd()
  const steps = readLine(line).dir
  const shared = pushes.length === 1 ? dirOf(steps, cwd, await $.env.get('HOME')) : steps !== undefined && steps !== null && steps.length === 0 ? cwd : undefined
  if (!isGated && pushes.length > 0 && changesConfigOf(line)) return CONFIG_LINE_REFUSAL
  for (const push of pushes) {
    const dir = push.own === null ? undefined : (push.own ?? shared)
    const isTagPush = push.isTagPush || (dir !== undefined && push.call !== undefined && (await namesTagAt($, dir, push.call.refs)))
    if (isTagPush) {
      if (!isGated) return TAG_PUSH_REFUSAL
      continue
    }
    if (dir === undefined) {
      if (!isGated && (push.call === undefined || push.call.refs.length === 0 || push.call.refs.some(ref => ref.replace(/^\+/, '').split(':')[0] !== 'HEAD'))) return UNPLACED_TAG_REFUSAL
      if (push.isTagless && push.call?.isNoRecurse === true) continue
      return push.isTagless ? SUBMODULE_TAGS_REFUSAL : followTagsRefusalOf(undefined)
    }
    if (!isGated && push.call !== undefined && (await widensPushAt($, dir))) return CONFIGURED_PUSH_REFUSAL
    if (push.call === undefined) {
      if ((await followsTagsAt($, dir)) === false) continue
      return push.isRecursing ? SUBMODULE_TAGS_REFUSAL : followTagsRefusalOf(undefined)
    }
    const refusal = followedRefusalOf(await followedTagsAt($, { ...push.call, dir }))
    if (refusal !== undefined) return refusal
  }
  return undefined
}

async function followedTagsAt($: EngineInterface, call: PushCall): Promise<FollowedTags> {
  const dir = call.dir ?? (await $.session.cwd())
  const follows = await followsTagsAt($, dir)
  if (follows === false) return []
  if (call.isNoRecurse !== true && (await recursesAt($, dir))) return 'submodules'
  if (call.isNoFollowTags === true) return []
  if (follows === undefined) return undefined
  const branch = await gitOut($, dir, ['symbolic-ref', '--short', '-q', 'HEAD'])
  const own = (name: string) => `refs/heads/${name}:refs/heads/${name}`
  let remote = call.remote
  let specs: string[]
  if (call.refs.length === 0) {
    if (branch === undefined || (await configValueOf($, dir, 'push.default'))?.toLowerCase() === 'matching') return undefined
    const [target = '', remoteRef = ''] = (await gitOut($, dir, ['for-each-ref', '--format=%(push:remotename) %(push:remoteref)', `refs/heads/${branch}`]))?.split(' ') ?? []
    remote = remote ?? target
    specs = [remoteRef !== '' && remote === target ? `refs/heads/${branch}:${remoteRef}` : own(branch)]
  } else {
    const sources = call.refs.map(ref => ref.split(':')[0])
    if ((sources.includes('HEAD') && branch === undefined) || sources.some(source => source === undefined || (source.startsWith('refs/') && !source.startsWith('refs/heads/')))) return undefined
    const full = (name: string) => (name === 'HEAD' ? `refs/heads/${branch}` : name.startsWith('refs/') ? name : `refs/heads/${name}`)
    specs = call.refs.map(ref => {
      const [source = '', target] = ref.split(':')
      return target === undefined ? own(full(source).replace(/^refs\/heads\//, '')) : `${full(source)}:${full(target === 'HEAD' ? source : target)}`
    })
  }
  if (remote === undefined || remote === '') return undefined
  const dry = await $.process.run(dryRunArgvOf(dir, remote, specs), { env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 30_000 }).catch(() => undefined)
  return dry === undefined || dry.exitCode !== 0 ? undefined : followedTagsOf(dry.stdout, specs)
}

type PushReading = 'none' | 'ordinary' | 'other' | { refusal: string }

async function pushReadingOf($: EngineInterface, calls: readonly RequestedCall[] | undefined, held?: Readonly<Record<string, string>>): Promise<PushReading> {
  const pushes = calls?.filter((call): call is PushCall => call.action === 'push')
  if (pushes === undefined) return 'other'
  if (pushes.length === 0) return 'none'
  for (const call of pushes) {
    if (!(await isOrdinaryShapeAt($, call, held))) return 'other'
  }
  for (const call of pushes) {
    const refusal = followedRefusalOf(await followedTagsAt($, call))
    if (refusal !== undefined) return { refusal }
  }
  return 'ordinary'
}

const isOrdinaryPushAt = async ($: EngineInterface, call: PushCall): Promise<boolean> => (await pushReadingOf($, [call])) === 'ordinary'

async function isPlainLine($: EngineInterface, line: string): Promise<boolean> {
  const calls = requestedCallsOf(line, ['commit', 'push'])
  if (calls === undefined) return false
  const reading = await pushReadingOf($, calls)
  return reading === 'none' || reading === 'ordinary'
}

async function unreadRefusalOf($: EngineInterface, line: string, agentId: string | undefined, sessionAttended: boolean | undefined): Promise<string | undefined> {
  const refusal = agentUnreadRefusalOf(line)
  return refusal !== undefined && (await isAgentLane($, agentId, sessionAttended)) ? refusal : undefined
}

// HEAD and the push target of the repository at `dir`, each undefined when git
// cannot say. Read with $.process.run, which runs git with repo hooks off.
async function refsOf($: EngineInterface, dir: string): Promise<Refs> {
  const ref = (name: string) =>
    $.process
      .run(['git', '-C', dir, 'rev-parse', '--verify', '--quiet', name], { timeoutMs: 10_000 })
      .then(({ exitCode, stdout }) => (exitCode === 0 && stdout.trim() !== '' ? stdout.trim() : undefined), () => undefined)
  return { head: await ref('HEAD'), pushed: await ref('@{push}') }
}

const gitOut = ($: EngineInterface, dir: string, args: readonly string[]): Promise<string | undefined> =>
  $.process
    .run(['git', '-C', dir, ...args], { timeoutMs: 10_000 })
    .then(({ exitCode, stdout }) => (exitCode === 0 && stdout.trim() !== '' ? stdout.trim() : undefined), () => undefined)

async function headsAt($: EngineInterface): Promise<Head[]> {
  return headsOf((await gitOut($, await $.session.cwd(), ['worktree', 'list', '--porcelain'])) ?? '')
}

async function bindingRefusal($: EngineInterface, pick: Pick, dir: string | undefined): Promise<string | undefined> {
  if (dir === undefined) return unplacedBindingRefusalOf(pick)
  const top = await gitOut($, dir, ['rev-parse', '--show-toplevel'])
  const ref = refOf(await gitOut($, dir, ['symbolic-ref', '-q', 'HEAD']), await gitOut($, dir, ['rev-parse', '--verify', '--quiet', 'HEAD']))
  return bindingRefusalOf(pick, top, ref)
}

async function askFactsOf($: EngineInterface, command: string, dir: string): Promise<AskFacts> {
  const remote = remoteTargetOf(command, originRepoOf(await gitOut($, await $.session.cwd(), ['config', '--get', 'remote.origin.url'])))
  const repo = remote === undefined ? await gitOut($, dir, ['rev-parse', '--show-toplevel']) : `${remote.repo} on GitHub`
  const branch = remote === undefined ? await gitOut($, dir, ['symbolic-ref', '-q', 'HEAD']) : remote.branch
  return { command, ...(repo === undefined ? {} : { repo }), ...(branch === undefined ? {} : { branch }) }
}

async function apiWritesIntoDefault($: EngineInterface, writes: readonly ApiWrite[]): Promise<number> {
  const originHead = await gitOut($, await $.session.cwd(), ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const origin = originRepoOf(await gitOut($, await $.session.cwd(), ['config', '--get', 'remote.origin.url']))
  return writes.filter(write => write.branch === null || isDefaultRef(write.branch, originHead) || isOtherRepo(write.repo, origin)).length
}

async function isPipelineRewrite($: EngineInterface, line: string, agentId: string | undefined): Promise<boolean> {
  if (agentId !== undefined || (await $.env.get('WORKBENCH_DEV_TEAM_PIPELINE')) !== '1') return false
  for (const rewrite of rewritesAt(line)) {
    const at = rewrite.dir === null ? undefined : rewrite.dir === '' ? await $.session.cwd() : rewrite.dir
    if (at === undefined) return false
    const originHead = await gitOut($, at, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
    if (isDefaultBranch(await gitOut($, at, ['symbolic-ref', '-q', 'HEAD']), originHead)) return false
    if ((rewrite.refs ?? []).some(ref => isDefaultRef(ref, originHead))) return false
  }
  return true
}

const remoteKeyOf = (dir: string, remote: string): string => `${dir}\0${remote}`

async function pinnedUrlOf($: EngineInterface, dir: string, name: string): Promise<string | undefined> {
  const url = await gitOut($, dir, ['remote', 'get-url', name])
  if (url !== undefined) return url
  return (await configValueOf($, dir, `remote.${name}.url`)) === null ? '' : undefined
}

async function pinRemotes($: EngineInterface, dir: string): Promise<string | undefined> {
  const repo = await gitOut($, dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (repo === undefined) return undefined
  if ((await read($, remoteUrls))[remoteKeyOf(repo, '')] !== undefined) return repo
  const listed = await $.process.run(['git', '-C', dir, 'remote'], { timeoutMs: 10_000 }).catch(() => undefined)
  if (listed === undefined || listed.exitCode !== 0) return undefined
  const pins: [string, string][] = [[remoteKeyOf(repo, ''), '']]
  for (const name of listed.stdout.split('\n').map(line => line.trim()).filter(line => line !== '')) {
    const url = await pinnedUrlOf($, dir, name)
    if (url === undefined) return undefined
    pins.push([remoteKeyOf(repo, name), url])
  }
  await update($, remoteUrls, held => ({ ...Object.fromEntries(pins), ...held }))
  return repo
}

async function pinLineRepos($: EngineInterface, line: string): Promise<void> {
  const places = gitPlacesOf(line)
  if (places.length === 0 || pushStatementsOf(line).length > 0) return
  const home = await $.env.get('HOME')
  const cwd = await $.session.cwd()
  const dirs = new Set(places.flatMap(({ moves, cs }) => dirsOf(moves, cwd, home).map(start => cs.reduce<string | undefined>((dir, path) => gitDirOf(dir, path, home), start))))
  for (const dir of dirs) if (dir?.startsWith('/')) await pinRemotes($, dir).catch(() => undefined)
}

function gitDirOf(dir: string | undefined, path: string, home: string | undefined): string | undefined {
  if (/[$`]/.test(path) || (path.startsWith('~') && path !== '~' && !path.startsWith('~/'))) return undefined
  const expanded = path.startsWith('~') ? (home ? `${home}${path.slice(1)}` : undefined) : path
  if (expanded === undefined || expanded.startsWith('/')) return expanded
  return dir === undefined ? undefined : `${dir.replace(/\/+$/, '')}/${expanded}`
}

async function isPipelineRebase($: EngineInterface, pulls: readonly PullRebase[], agentId: string | undefined): Promise<boolean> {
  if (agentId !== undefined || (await $.env.get('WORKBENCH_DEV_TEAM_PIPELINE')) !== '1') return false
  for (const pull of pulls) {
    if (pull.rebase === 'off') continue
    if (pull.dir === null || (await isMergeIntoDefault($, pull.dir === '' ? await $.session.cwd() : pull.dir))) return false
  }
  return true
}

async function isMergeIntoDefault($: EngineInterface, at: string | undefined): Promise<boolean> {
  const branch = at === undefined ? undefined : await gitOut($, at, ['symbolic-ref', '-q', 'HEAD'])
  const originHead = at === undefined ? undefined : await gitOut($, at, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  return isDefaultBranch(branch, originHead)
}

async function mergesIntoDefault($: EngineInterface, dirs: readonly (string | null)[]): Promise<number> {
  let count = 0
  for (const dir of dirs) {
    if (await isMergeIntoDefault($, dir === null ? undefined : dir === '' ? await $.session.cwd() : dir)) count++
  }
  return count
}

const configValueOf = ($: EngineInterface, dir: string, key: string): Promise<string | null | undefined> =>
  $.process
    .run(['git', '-C', dir, 'config', '--get', key], { timeoutMs: 10_000 })
    .then(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() : exitCode === 1 ? null : undefined), () => undefined)

async function rebasesOnPull($: EngineInterface, dir: string, branch: string | undefined): Promise<boolean> {
  const own = branch === undefined ? null : await configValueOf($, dir, `branch.${branch}.rebase`)
  const value = own === null ? await configValueOf($, dir, 'pull.rebase') : own
  return value === undefined || (value !== null && !REBASE_OFF_VALUES.has(value.toLowerCase()))
}

async function isCatchUp($: EngineInterface, catchUp: CatchUp): Promise<boolean> {
  const at = catchUp.dir === '' ? await $.session.cwd() : catchUp.dir
  if (!(await isMergeIntoDefault($, at))) return false
  const branch = (await gitOut($, at, ['symbolic-ref', '-q', 'HEAD']))?.replace(/^refs\/heads\//, '')
  if (branch === undefined) return false
  const remote = await gitOut($, at, ['config', '--get', `branch.${branch}.remote`])
  const upstream = await gitOut($, at, ['rev-parse', '--symbolic-full-name', '@{upstream}'])
  if (remote === undefined || upstream !== `refs/remotes/${remote}/${branch}`) return false
  if (catchUp.remote !== undefined && catchUp.remote !== remote) return false
  const url = await gitOut($, at, ['remote', 'get-url', remote])
  if (originRepoOf(url) === undefined || url === undefined) return false
  const repo = await pinRemotes($, at)
  if (repo === undefined || (await read($, remoteUrls))[remoteKeyOf(repo, remote)] !== url) return false
  if ((await gitOut($, at, ['config', '--get-all', `remote.${remote}.fetch`])) !== `+refs/heads/*:refs/remotes/${remote}/*`) return false
  if (catchUp.kind === 'pull' && catchUp.isRebaseOff === undefined && (await rebasesOnPull($, at, branch))) return false
  if (catchUp.ref === undefined) return true
  if (catchUp.kind === 'pull') return catchUp.ref === branch || catchUp.ref === `refs/heads/${branch}`
  return (await gitOut($, at, ['rev-parse', '--symbolic-full-name', catchUp.ref])) === upstream
}

const ghApiOf = ($: EngineInterface, path: string, extra: readonly string[] = []): Promise<ApiRead> =>
  $.process.run(['gh', 'api', path, '--hostname', 'github.com', ...extra], { timeoutMs: 10_000 }).then(
    ({ exitCode, stdout }) => ({ exitCode, stdout }),
    () => undefined,
  )

const isOtherHost = async ($: EngineInterface): Promise<boolean> => ((await $.env.get('GH_HOST')) ?? '') !== ''

async function rulesAt($: EngineInterface, repo: string, branch: string): Promise<BranchRules> {
  if (!isReadableRepo(repo) || !isReadableBranch(branch) || (await isOtherHost($))) return 'unknown'
  const [read, rules] = await Promise.all([ghApiOf($, `repos/${repo}/branches/${branch}`), ghApiOf($, `repos/${repo}/rules/branches/${branch}?per_page=${RULES_PAGE}`)])
  const before = rulesBeforeClassicOf(read, rules)
  return before === 'classic' ? classicRulesOf(await ghApiOf($, `repos/${repo}/branches/${branch}/protection`)) : before
}

async function pullBaseOf($: EngineInterface, repo: string, pr: string): Promise<string | undefined> {
  if (!isReadableRepo(repo) || !/^\d+$/.test(pr) || (await isOtherHost($))) return undefined
  const read = await ghApiOf($, `repos/${repo}/pulls/${pr}`, ['--jq', '.base.ref'])
  const base = read?.exitCode === 0 ? read.stdout.trim() : ''
  return isReadableBranch(base) ? base : undefined
}

type RulesOf = (repo: string, branch: string) => Promise<BranchRules>

function rulesReaderOf($: EngineInterface): RulesOf {
  const held = new Map<string, Promise<BranchRules>>()
  return (repo, branch) => {
    const key = `${repo}\0${branch}`
    const rules = held.get(key) ?? rulesAt($, repo, branch).catch((): BranchRules => 'unknown')
    held.set(key, rules)
    return rules
  }
}

const TRACKING_FORMAT = '--format=%(upstream:remotename) %(upstream:remoteref) %(push:remotename) %(push:remoteref)'

async function dirRulesOf($: EngineInterface, rulesOf: RulesOf, dir: string | undefined): Promise<BranchRules> {
  if (dir === undefined) return 'unknown'
  const listed = await $.process.run(['git', '-C', dir, 'remote'], { timeoutMs: 10_000 }).catch(() => undefined)
  if (listed === undefined || listed.exitCode !== 0) return 'unknown'
  const names = listed.stdout.split('\n').map(name => name.trim()).filter(name => name !== '')
  if (names.length === 0) {
    const hasOriginHead = (await gitOut($, dir, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])) !== undefined
    return !hasOriginHead && (await gitOut($, dir, ['rev-parse', '--show-toplevel'])) !== undefined ? 'direct' : 'unknown'
  }
  const branch = (await gitOut($, dir, ['symbolic-ref', '-q', 'HEAD']))?.replace(/^refs\/heads\//, '')
  if (branch === undefined) return 'unknown'
  const tracking = await $.process.run(['git', '-C', dir, 'for-each-ref', TRACKING_FORMAT, `refs/heads/${branch}`], { timeoutMs: 10_000 }).catch(() => undefined)
  if (tracking === undefined || tracking.exitCode !== 0) return 'unknown'
  const [upstream = '', upstreamRef = '', push = '', pushRef = ''] = tracking.stdout.replace(/\n+$/, '').split(' ')
  const named = [[upstream, upstreamRef], [push, pushRef]].filter(([remote]) => remote !== '')
  const pairs = named.length > 0 ? named : [['origin', `refs/heads/${branch}`]]
  const repo = await pinRemotes($, dir)
  if (repo === undefined) return 'unknown'
  const pins = await read($, remoteUrls)
  const all = await Promise.all(
    pairs.map(async ([remote = '', ref = '']): Promise<BranchRules> => {
      if (!names.includes(remote) || !ref.startsWith('refs/heads/')) return 'unknown'
      const url = await gitOut($, dir, ['remote', 'get-url', remote])
      const pushUrl = await gitOut($, dir, ['remote', 'get-url', '--push', remote])
      const slug = originRepoOf(url)
      if (url === undefined || pins[remoteKeyOf(repo, remote)] !== url || pushUrl !== url || slug === undefined) return 'unknown'
      return rulesOf(slug, ref.slice('refs/heads/'.length))
    }),
  )
  return combinedRulesOf(all)
}

async function ghRulesOf($: EngineInterface, rulesOf: RulesOf, merges: Merges, line: string): Promise<BranchRules[]> {
  const bound = await boundMergeTargetsOf($, prMergeTargetsOf(line), line)
  const missing: BranchRules[] = Array.from({ length: Math.max(0, merges.pr - bound.length) }, () => 'unknown')
  const rules = await Promise.all(
    bound.map(async ({ repo, pr }): Promise<BranchRules> => {
      if (typeof repo !== 'string' || pr === undefined) return 'unknown'
      const base = await pullBaseOf($, repo, pr)
      return base === undefined ? 'unknown' : rulesOf(repo, base)
    }),
  )
  return [...rules, ...missing]
}

async function pushRulesOf($: EngineInterface, rulesOf: RulesOf, push: PushLanding): Promise<BranchRules> {
  if (push.dir === undefined) return 'unknown'
  const bases = push.targets.map(target => (target.bases?.length === 1 ? target.bases[0] : undefined))
  if (bases.some(base => base === undefined || !isReadableBranch(base))) return 'unknown'
  const branch = await gitOut($, push.dir, ['symbolic-ref', '--short', '-q', 'HEAD'])
  const remote = push.call.remote ?? (branch === undefined ? '' : await pushRemoteOfBranch($, push.dir, branch))
  if (remote === '' || !(await isPinnedPushAt($, push.dir, push.call.remote))) return 'unknown'
  const repo = originRepoOf(await gitOut($, push.dir, ['remote', 'get-url', '--push', remote]))
  if (repo === undefined) return 'unknown'
  return combinedRulesOf(await Promise.all([...new Set(bases as string[])].map(base => rulesOf(repo, base))))
}

async function landsOtherBranchAt($: EngineInterface, landing: Landing, at: string): Promise<boolean> {
  if (landing.refs === null || landing.refs.length === 0) return false
  const branch = (await gitOut($, at, ['symbolic-ref', '-q', 'HEAD']))?.replace(/^refs\/heads\//, '')
  const upstream = await gitOut($, at, ['rev-parse', '--symbolic-full-name', '@{upstream}'])
  for (const ref of landing.refs) {
    if (branch !== undefined && (ref === branch || ref === `refs/heads/${branch}`)) continue
    if (upstream !== undefined && (await gitOut($, at, ['rev-parse', '--symbolic-full-name', ref])) === upstream) continue
    return true
  }
  return false
}

type DefaultLandings = { locals: readonly (readonly [string | undefined, number])[]; routed: ReadonlySet<string | undefined>; total: number }

async function landedOf($: EngineInterface, line: string, merges: Merges, pushes: readonly PushLanding[]): Promise<DefaultLandings> {
  const cwd = await $.session.cwd()
  const placeOf = (dir: string | null): string | undefined => (dir === null ? undefined : dir === '' ? cwd : dir)
  const nets = new Map<string | undefined, number>()
  for (const dir of merges.local) {
    const at = placeOf(dir)
    if (await isMergeIntoDefault($, at)) nets.set(at, (nets.get(at) ?? 0) + 1)
  }
  for (const catchUp of catchUpsOf(line)) {
    const at = catchUp.dir === '' ? cwd : catchUp.dir
    if (await isCatchUp($, catchUp)) nets.set(at, (nets.get(at) ?? 0) - 1)
  }
  const locals = [...nets].filter(([, net]) => net > 0)
  const routed = new Set<string | undefined>()
  for (const landing of merges.landings) {
    const at = placeOf(landing.dir)
    if (at !== undefined && locals.some(([dir]) => dir === at) && (await landsOtherBranchAt($, landing, at))) routed.add(at)
  }
  const total = merges.pr + locals.reduce((sum, [, net]) => sum + net, 0) + pushes.reduce((sum, push) => sum + push.targets.length, 0)
  return { locals, routed, total }
}

type Freedom = { freed: number; isPullRequestRoute: boolean }

const NO_FREEDOM: Freedom = { freed: 0, isPullRequestRoute: false }

const isUnreadTarget = (line: string): boolean => switchesHeadOf(line) || changesTargetOf(line)

async function freedomOf($: EngineInterface, rulesOf: RulesOf, line: string, merges: Merges, pushes: readonly PushLanding[], landed: DefaultLandings): Promise<Freedom> {
  if (landed.total === 0 || isUnreadTarget(line)) return NO_FREEDOM
  const gh = await ghRulesOf($, rulesOf, merges, line)
  const locals = await Promise.all(landed.locals.map(async ([dir, net]) => ({ net, rules: await dirRulesOf($, rulesOf, dir), isRouted: landed.routed.has(dir) })))
  const landings = await Promise.all(pushes.map(async push => ({ net: push.targets.length, rules: await pushRulesOf($, rulesOf, push), isRouted: true })))
  const routed = [...locals, ...landings]
  const freed = [...gh.map(rules => ({ net: 1, rules })), ...routed].reduce((sum, { net, rules }) => sum + (rules === 'direct' ? net : 0), 0)
  return { freed, isPullRequestRoute: routed.some(({ rules, isRouted }) => isRouted && rules === 'pull-request') }
}

async function outsideFreedomOf($: EngineInterface, rulesOf: RulesOf, line: string, merges: Merges): Promise<BranchRules> {
  if (isUnreadTarget(line)) return 'unknown'
  const landed = await landedOf($, line, merges, [])
  const cwd = await $.session.cwd()
  const dirs = [...new Set(merges.local.map(dir => (dir === null ? undefined : dir === '' ? cwd : dir)))]
  const rules = new Map(await Promise.all(dirs.map(async dir => [dir, await dirRulesOf($, rulesOf, dir)] as const)))
  if ([...landed.routed].some(dir => rules.get(dir) === 'pull-request')) return 'pull-request'
  const all = [...rules.values(), ...(await ghRulesOf($, rulesOf, merges, line))]
  return all.length > 0 && all.every(each => each === 'direct') ? 'direct' : 'unknown'
}

async function isFreeMergeLine($: EngineInterface, line: string): Promise<boolean> {
  const calls = freeMergeCallsOf(line)
  if (calls === undefined || !calls.some(call => call.action === 'merge')) return false
  const merges = mergesOf(line)
  const landed = await landedOf($, line, merges, [])
  const freedom = await freedomOf($, rulesReaderOf($), line, merges, [], landed)
  return landed.total > 0 && freedom.freed === landed.total && !freedom.isPullRequestRoute
}

async function rebasingPullsOf($: EngineInterface, pulls: readonly PullRebase[]): Promise<number> {
  let count = 0
  for (const pull of pulls) {
    if (pull.rebase === 'off') continue
    if (pull.dir === null || pull.rebase !== 'config') {
      count++
      continue
    }
    const at = pull.dir === '' ? await $.session.cwd() : pull.dir
    const branch = (await gitOut($, at, ['symbolic-ref', '-q', 'HEAD']))?.replace(/^refs\/heads\//, '')
    if (await rebasesOnPull($, at, branch)) count++
  }
  return count
}

async function isBranchRemote($: EngineInterface, at: string, source: string): Promise<boolean> {
  const branch = (await gitOut($, at, ['symbolic-ref', '-q', 'HEAD']))?.replace(/^refs\/heads\//, '')
  return branch !== undefined && (await gitOut($, at, ['config', '--get', `branch.${branch}.remote`])) === source
}

async function landedRefsOf($: EngineInterface, landing: Landing, at: string): Promise<readonly string[] | null> {
  if (landing.upstream === undefined) return landing.refs
  if (landing.source !== undefined && !(await isBranchRemote($, at, landing.source))) return null
  const upstream = await gitOut($, at, ['rev-parse', '--symbolic-full-name', '@{upstream}'])
  return upstream === undefined ? null : [upstream]
}

async function unitLandingDirsOf($: EngineInterface, landings: readonly Landing[]): Promise<string[]> {
  const found: string[] = []
  for (const landing of landings) {
    const at = landing.dir === null ? undefined : landing.dir === '' ? await $.session.cwd() : landing.dir
    if (at === undefined || (await isMergeIntoDefault($, at))) continue
    const refs = await landedRefsOf($, landing, at)
    if (refs !== null && refs.length === 0) continue
    const home = await $.env.get('HOME')
    const branches = home ? unitBranchesOf(await ledgerRead($, ledgerPathOf(home)), await projectOf($)) : undefined
    if (refs === null || branches === undefined || refs.some(ref => namesUnitBranch(ref, branches))) found.push(at)
  }
  return found
}

const PLAN_FILE = 'A plan file in the login home\'s .claude/plans folder, written by the main session.'

async function isPlanFile($: EngineInterface, input: unknown): Promise<boolean> {
  if ((await $.workbench.callerLane({})) !== 'main') return false
  const path = targetOf((input ?? {}) as { file_path?: unknown })
  const real = path === '' ? undefined : await physicalTarget($, path)
  if (real === undefined || real !== path) return false
  return isInRoots(real, (await $.workbench.scratchRoots()).filter(root => /\/\.claude\/plans$/.test(root)))
}

async function isApprovedLine($: EngineInterface, line: string, request: readonly Action[]): Promise<boolean> {
  const calls = requestedCallsOf(line, request)
  if (calls === undefined) return false
  for (const call of calls) {
    if (!(await isApprovedCall($, call, request))) return false
  }
  return true
}

async function isApprovedCall($: EngineInterface, call: RequestedCall, request: readonly Action[]): Promise<boolean> {
  if (call.action === 'release' || call.action === 'merge') return (await $.env.get('GH_REPO')) === undefined
  if (call.action === 'commit' || (await isOrdinaryPushAt($, call))) return true
  const dir = call.dir === undefined ? await $.session.cwd() : await projectDirOf($, call.dir)
  if (dir === undefined) return false
  if (call.remote === undefined) return true
  const [ref] = call.refs
  if (ref === undefined || call.refs.length > 1) return false
  const git = (args: string[]) =>
    $.process
      .run(['git', '-C', dir, ...args], { timeoutMs: 10_000 })
      .then(({ exitCode, stdout }) => (exitCode === 0 && stdout.trim() !== '' ? stdout.trim() : undefined), () => undefined)
  const branch = await git(['symbolic-ref', '--short', '-q', 'HEAD'])
  if (branch === undefined || call.remote !== ((await git(['config', '--get', `branch.${branch}.remote`])) ?? (await defaultRemoteOf(git)))) return false
  if (ref === branch || ref === `refs/heads/${branch}`) return true
  if (!request.includes('release')) return false
  const tagged = await git(['rev-parse', '--verify', '-q', `refs/tags/${ref.replace(/^refs\/tags\//, '')}^{commit}`])
  return tagged !== undefined && tagged === (await git(['rev-parse', '--verify', '-q', 'HEAD']))
}

async function defaultRemoteOf(git: (args: string[]) => Promise<string | undefined>): Promise<string | undefined> {
  const originHead = await git(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const rows = ((await git(['for-each-ref', '--format=%(refname) %(upstream:remotename)', 'refs/heads'])) ?? '').split('\n')
  const remotes = new Set(rows.map(row => row.split(' ')).flatMap(([ref = '', remote = '']) => (remote !== '' && isDefaultBranch(ref, originHead) ? [remote] : [])))
  return remotes.size === 1 ? [...remotes][0] : undefined
}

async function projectDirOf($: EngineInterface, path: string): Promise<string | undefined> {
  const project = await answerFact($, dirKey(await projectOf($)))
  const real = await answerFact($, dirKey(path))
  if (project === null || project === '/' || real === null) return undefined
  const repo = await repoOf($, project)
  if (repo === undefined) return undefined
  if (isInScope(real, [project, repo.top])) return real
  return (await repoOf($, real))?.common === repo.common ? real : undefined
}

type VaultCall = Record<string, unknown> & { path?: unknown }

// The vault write checks on one memory MCP call: the call to pass on, fixed
// where it needed fixing, or the refusal. scripts/vault-resolve.sh runs only
// when the call needs the vault root or holds a [[link]]. When it cannot run,
// an absolute path is refused and every link is left as written.
async function checkVaultWrite($: EngineInterface, e: VaultCall, tool: VaultTool): Promise<{ deny: string } | { call: VaultCall; advice?: string }> {
  const { path } = e
  if (typeof path !== 'string') return { call: e }
  const field = TEXT_FIELD[tool]
  const text = typeof e[field] === 'string' ? (e[field] as string) : undefined
  const targets = text !== undefined && isNote(path) ? wikiTargets(text) : []
  const createsNote = isNote(path) && (tool === 'write' || tool === 'fetch' || (tool === 'append' && e.create_if_missing === true))
  const facts =
    needsRoot(path) || targets.length > 0 || (tool === 'append' && createsNote)
      ? resolvedOf(
          await $.process
            .run(['bash', `${$.plugin.root}/scripts/vault-resolve.sh`, ...targets], { timeoutMs: 10_000 })
            .then(({ stdout }) => stdout, () => ''),
        )
      : resolvedOf('')
  const fixed = fixPath(path, facts.root, await $.env.get('HOME'))
  if ('refusal' in fixed) return { deny: fixed.refusal }
  // A write replaces the whole note, frontmatter included. An append creates
  // one only where none is, and a note it cannot see is taken as new.
  const isNew =
    tool === 'write' ||
    tool === 'fetch' ||
    (createsNote && (facts.root === undefined || !(await $.fs.exists(`${facts.root}/${fixed.path}`).catch(() => false))))
  if (createsNote && isNew) {
    const problems = frontmatterProblems(tool === 'write' || tool === 'fetch' ? e.frontmatter : undefined, text)
    if (problems.length > 0) return { deny: frontmatterRefusal(problems) }
  }
  const advice = createsNote && isNew ? sourceAdvice(tool === 'write' || tool === 'fetch' ? e.frontmatter : undefined, text) : undefined
  const linked = text !== undefined && facts.paths.size > 0 ? rewriteLinks(text, facts.paths) : text
  const call = fixed.path === path && linked === text ? e : { ...e, path: fixed.path, ...(linked !== text ? { [field]: linked } : {}) }
  return advice === undefined ? { call } : { call, advice }
}

// One main-loop request on the cache meter. The system prompt is read on the
// first request, for the baseline, and on every request that created cache:
// at a creation spike, to name the sections that changed since the last
// reading, and on any other, so a change that cost no spike is not blamed on a
// later one. A request that only read the cache could not follow a prompt
// change, so it is not read then. A prompt that cannot be read names none, and
// the next reading compares with the last one that could. Only
// a spike that names a section is shown, and only to a person at the session;
// the record file is kept for those sessions, for measuring a change.
async function meterCache($: EngineInterface, usage: TurnUsage, isAttended: boolean): Promise<void> {
  const before = await read($, cache)
  const request = cacheRequestOf(before.count + 1, usage)
  let state: CacheState = countCache(before, request)
  if (request.n === 1 || request.creation > 0) {
    const hashes = await $.prompt.compose().then(({ sections }) => hashesOf(sections), () => null)
    if (isSpike(request)) {
      const sections = hashes === null || before.hashes === null ? null : changedSections(before.hashes, hashes)
      const event: ChurnEvent = { n: request.n, read: request.read, creation: request.creation, sections }
      state = withChurn(state, event)
      if (isAttended && sections !== null && sections.length > 0) $.ui.toast(churnText(event), { timeoutMs: 10_000 })
    }
    if (hashes !== null) state = { ...state, hashes }
  }
  await update($, cache, () => state)
  if (!isAttended) return
  const home = await $.env.get('HOME')
  const file = home === undefined ? undefined : recordFileOf(home, await $.session.id())
  if (file !== undefined) await $.fs.write(file, recordOf(state)).catch(() => undefined)
}

async function meetingsDir($: EngineInterface): Promise<string | undefined> {
  if ((await $.env.get('WORKBENCH_SKIP_WARMUP')) === '1') return undefined
  const home = await $.env.get('HOME')
  if (home === undefined || !(await $.fs.exists(FV_SERVE))) return undefined
  const dir = meetingsDirOf(home)
  const entry = await $.fs.stat(dir).catch(() => undefined)
  return entry?.kind === 'dir' ? dir : undefined
}

async function meetingWatchPaths($: EngineInterface, dir: string): Promise<string[]> {
  const entries = await $.fs.list(dir).catch(() => [])
  return watchPathsOf(dir, entries.filter(entry => entry.kind === 'dir').map(entry => entry.name))
}

let isMeetingRunning = false
let isMeetingDue = false
let isDoorbellSet = false

async function meetingNotes($: EngineInterface): Promise<void> {
  if (isMeetingRunning) {
    isMeetingDue = true
    return
  }
  isMeetingRunning = true
  try {
    do {
      isMeetingDue = false
      await $.process.run(['bash', `${$.plugin.root}/scripts/${MEETING_SCRIPT}`], { timeoutMs: RUN_TIMEOUT_MS }).catch(() => undefined)
    } while (isMeetingDue)
  } finally {
    isMeetingRunning = false
  }
}

function ringDoorbell($: EngineInterface): void {
  if (isDoorbellSet) return
  isDoorbellSet = true
  $.clock.after(DOORBELL_MS, () => {
    isDoorbellSet = false
    void meetingNotes($).catch(() => undefined)
  })
}

async function meetingWriterVaultRefusal($: EngineInterface, call: VaultCall, tool: VaultTool): Promise<string | undefined> {
  if ((await $.env.get('WORKBENCH_MEETING_WRITER')) !== '1') return undefined
  const path = String(call.path)
  const outside = meetingWriterPathRefusal(path)
  if (outside !== undefined) return outside
  if (tool !== 'write') return WRITER_TOOL_REFUSAL
  const dispatched = await $.env.get('WORKBENCH_MEETING_ID')
  const fields = call.frontmatter as Record<string, unknown> | undefined
  const incoming = typeof fields?.meeting_id === 'string' ? fields.meeting_id : meetingIdOf(typeof call.content === 'string' ? call.content : '')
  const unmatched = idRefusal(path, dispatched, incoming)
  if (unmatched !== undefined || dispatched === undefined) return unmatched ?? NO_DISPATCH_REFUSAL
  const root = await vaultRoot($).catch(() => undefined)
  if (root === undefined) return UNREAD_NOTE_REFUSAL
  const file = `${root}/${path}`
  const existing = await $.fs
    .exists(file)
    .then(isThere => (isThere ? $.fs.read(file) : undefined))
    .catch(() => null)
  if (existing === null) return UNREAD_NOTE_REFUSAL
  return overwriteRefusal(path, dispatched, existing)
}

// The warmup's deferred half (hooks/session-warmup.sh --deferred): the
// pending-summary drain and the Chat-skill scan. Its output reaches nobody.
async function deferredWarmup($: EngineInterface, payload: string): Promise<void> {
  await $.process.run(['bash', `${$.plugin.root}/hooks/session-warmup.sh`, '--deferred'], { stdin: payload, timeoutMs: DEFERRED_TIMEOUT_MS })
}

async function startDeferred($: EngineInterface, isAttended: () => boolean | undefined): Promise<void> {
  const { value: pending, version } = await $.state.get(DEFERRED_START)
  if (!pending) return
  const { isSet } = await $.state.set(DEFERRED_START, null, { ifVersion: version })
  if (!isSet) return
  void deferredWarmup($, pending.payload)
    .then(() => (isAttended() === true ? deliverNotices($) : undefined))
    .catch(() => undefined)
  if (pending.hasMeetings) void meetingNotes($).catch(() => undefined)
}

// /process-pending-summaries: the script's outcome, reported in a toast. It
// asks nothing: the script decides whether a summary is redone.
async function processPendingSummaries($: EngineInterface, args: string): Promise<void> {
  const request = requestOf(args)
  if (request === undefined) {
    $.ui.toast(PENDING_USAGE)
    return
  }
  const { sid } = request
  const argv = sid === undefined ? [] : request.overwrite ? [sid, '--overwrite'] : [sid]
  const outcome = outcomeOf(
    await $.process
      .run(['bash', `${$.plugin.root}/scripts/process-pending-summaries.sh`, ...argv], { timeoutMs: 60_000 })
      .then(({ stdout }) => stdout, () => ''),
  )
  $.ui.toast(pendingReportOf(outcome, sid), { timeoutMs: 10_000 })
}

// The memory server's name as $.mcp.call takes it: core's own manifest server,
// connected on first use. Kept for the module's life; a reload asks again.
let memoryServerName: string | undefined
async function memoryServer($: EngineInterface): Promise<string> {
  if (memoryServerName !== undefined) return memoryServerName
  const connected = await $.mcp.connect('memory')
  if (!connected.isConnected) throw new Error(`memory: ${connected.message}`)
  memoryServerName = connected.server
  return memoryServerName
}

// One log checkpoint through hooks/session-log.sh (hooks/mods/checkpoint.ts).
// A session whose transcript is unknown, or names another session, is left to
// the settings hooks and the start-up reconciler.
async function checkpointLog($: EngineInterface, sessionId: string, mode: CheckpointMode, reason: string | undefined, timeoutMs: number): Promise<void> {
  const { value: recorded } = await $.state.get(TRANSCRIPT)
  const transcript = recorded ?? (await fallbackTranscript($, sessionId))
  const request = checkpointRequest(sessionId, transcript, mode, reason)
  if (request === undefined) return
  await $.process.run(['bash', `${$.plugin.root}/hooks/session-log.sh`], { ...request, timeoutMs })
}

async function fallbackTranscript($: EngineInterface, sessionId: string): Promise<string | undefined> {
  const file = transcriptFileOf(await $.env.get('HOME'), sessionId)
  const text = file === undefined ? undefined : await readIfAny($, file)
  return text?.trim() || undefined
}

async function markModRan($: EngineInterface, sessionId: string, hook: ModHook): Promise<void> {
  const file = markerOf(await $.env.get('HOME'), sessionId, hook)
  if (file !== undefined) await $.fs.write(file, '')
}

// The memory capture checkpoint (hooks/mods/capture.ts): a fork of the session
// lists what it learned, and each note that passes the checks is written
// through the memory MCP. No turn is shown and nothing is asked. Mike sees one
// toast when a note is saved, and nothing when none is.
//
// $.mcp.call passes no tool.call hook of this module, so each write goes
// through checkVaultWrite here: the vault write checks a model's write gets,
// [[link]] rewrite included. A note is written only when the vault holds
// nothing like it: a search on its name finds no duplicate (another session
// may have saved it), and a read of its path answers a definite "not found".
// Any other answer, an error included, skips the note. The write replaces any
// note at the path, so a write that answers `created: false` replaced one
// another session wrote after the read: that is an error, shown in a toast,
// and the note does not count as saved (writeOutcome).
async function captureNote($: EngineInterface, server: string, note: CaptureNote): Promise<boolean> {
  const found = await $.mcp.call(server, 'search', { query: note.frontmatter.name, limit: 3 })
  if (found.isError) return false
  const duplicate = duplicateOf(note, hitsOf(found.content))
  if (duplicate !== undefined) {
    // One line per skip, so the share of captures held back can be measured.
    $.ui.log(`workbench capture: skipped "${note.frontmatter.name}" (${duplicate})`, { to: 'debug' })
    return false
  }
  if (!isNotFound(await $.mcp.call(server, 'read', { path: note.path }))) return false
  const checked = await checkVaultWrite($, { path: note.path, content: note.content, frontmatter: note.frontmatter }, 'write')
  if ('deny' in checked) return false
  const outcome = writeOutcome(await $.mcp.call(server, 'write', checked.call))
  if (outcome === 'replaced') {
    const path = typeof checked.call.path === 'string' ? checked.call.path : note.path
    $.ui.log(`workbench capture: replaced an existing note at ${path}`, { to: 'debug' })
    $.ui.toast(replacedText(path), { timeoutMs: 10_000 })
  }
  return outcome === 'created'
}

async function captureMemory($: EngineInterface): Promise<void> {
  const reply = await $.model.fork({ prompt: capturePrompt((await read($, capture)).written) })
  if (!reply.isAnswered) return
  const date = new Date(await $.clock.now()).toISOString().slice(0, 10)
  const notes = notesOf(reply.text, date, await $.session.id()).filter(note => frontmatterProblems(note.frontmatter, note.content).length === 0)
  if (notes.length === 0) return
  const server = await memoryServer($)
  const written: string[] = []
  for (const note of notes) {
    if (await captureNote($, server, note).catch(() => false)) written.push(note.path)
  }
  if (written.length === 0) return
  await update($, capture, state => ({ ...state, written: [...state.written, ...written] }))
  $.ui.toast(savedText(written), { timeoutMs: 10_000 })
}

// Whether this session counts turns toward a capture: a session a person sits
// at, in a turn no schedule opened, with the old hook's switches honoured
// (WORKBENCH_CAPTURE_STOP=0 and WORKBENCH_MEMORY_NUDGE=0 turn it off), and
// never in a summary-writer.
async function isCaptureOn($: EngineInterface, sessionAttended: boolean | undefined): Promise<boolean> {
  if (sessionAttended !== true || (await read($, turnScheduled))) return false
  if ((await $.env.get('WORKBENCH_CAPTURE_STOP')) === '0' || (await $.env.get('WORKBENCH_MEMORY_NUDGE')) === '0') return false
  return (await $.env.get('WORKBENCH_SUMMARY_WRITER')) !== '1'
}

// The relevance labels for `hits`, one each, or undefined when the classifier
// failed or ran past CLASSIFY_TIMEOUT_MS: the caller then keeps every hit.
async function labelsOf($: EngineInterface, task: string, hits: readonly Hit[]): Promise<(string | undefined)[] | undefined> {
  const pass = Promise.all(hits.map(hit => $.model.classify(relevanceText(task, hit), RELEVANCE_LABELS))).catch(() => undefined)
  const timeout = $.clock.sleep(CLASSIFY_TIMEOUT_MS).then(
    () => undefined,
    () => undefined,
  )
  return Promise.race([pass, timeout])
}

async function intendedOf($: EngineInterface, prompt: string): Promise<Action[]> {
  const pass = $.model.classify(intentText(prompt), INTENT_LABELS).catch(() => undefined)
  const timeout = $.clock.sleep(CLASSIFY_TIMEOUT_MS).then(
    () => undefined,
    () => undefined,
  )
  return withIntent(prompt, await Promise.race([pass, timeout]))
}

let requestCount = 0
let intentAsked: { id: number; answer: Promise<Action[]> } | undefined

async function intendedRequest($: EngineInterface, asked: readonly Action[]): Promise<readonly Action[]> {
  const intent = await read($, turnIntent)
  if (intent === null) return asked
  if (intentAsked?.id !== intent.id) intentAsked = { id: intent.id, answer: intendedOf($, intent.text) }
  const intended = await intentAsked.answer
  let isCurrent = requestCount === intent.id
  await update($, turnIntent, now => {
    isCurrent &&= now?.id === intent.id
    return now
  })
  if (!isCurrent || requestCount !== intent.id) return asked
  await update($, turnRequest, () => intended)
  return intended
}

// One recall (hooks/mods/recall.ts): the vault search through the memory MCP,
// the threshold, the types and the session's dedupe set, then the relevance
// pass. The hits it shows join the dedupe set. Its figures go to the debug log.
async function recallBlock($: EngineInterface, query: string, limit: number, minScore: number, scan?: string): Promise<string | undefined> {
  const started = await $.clock.now()
  const server = await memoryServer($)
  const found = await $.mcp.call(server, 'search', { query, limit: limit * FETCH_FACTOR })
  if (found.isError) return undefined
  const candidates = candidatesOf(hitsOf(found.content), (await read($, recall)).seen, limit, minScore)
  if (candidates.length === 0) return undefined
  const labels = await labelsOf($, scan ?? query, candidates)
  const kept = labels === undefined ? candidates : relevantOf(candidates, labels)
  if (kept.length === 0) return undefined
  await update($, recall, state => ({ ...state, seen: [...state.seen, ...kept.map(hit => hit.path)] }))
  const block = blockOf(kept, scan)
  const ms = (await $.clock.now()) - started
  const fallback = labels === undefined ? ', classifier fallback' : ''
  $.ui.log(`workbench recall: ${kept.length} of ${candidates.length} hits, about ${tokensOf(block)} tokens, ${ms} ms${fallback}`, { to: 'debug' })
  return block
}

async function progressHits($: EngineInterface, query: string): Promise<{ hubs: Hit[]; open: Hit[] } | undefined> {
  const server = await memoryServer($)
  const search = (filters: Readonly<Record<string, string>>) => $.mcp.call(server, 'search', { query, limit: PROGRESS_FETCH, filters })
  const [openFound, anyFound] = await Promise.all([search(PROGRESS_OPEN_FILTERS), search(PROGRESS_FILTERS)])
  if (openFound.isError || anyFound.isError) return undefined
  const openHits = hitsOf(openFound.content)
  const parents = parentsOf([...openHits, ...hitsOf(anyFound.content)], PROGRESS_MIN_SCORE)
  const hubs = await Promise.all(parents.map(path => $.mcp.call(server, 'read', { path }).then(note => (note.isError ? undefined : noteOf(path, note.content)), () => undefined)))
  const shown = openProgressOf(
    hubs.filter((hub): hub is Hit => hub !== undefined),
    PROGRESS_LIMIT,
    PROGRESS_MIN_SCORE,
  )
  const open = openProgressOf(
    openHits.filter(hit => !shown.some(hub => hub.path === hit.path)),
    PROGRESS_FETCH,
    PROGRESS_MIN_SCORE,
  )
  return { hubs: shown, open }
}

async function progressBlock($: EngineInterface, query: string): Promise<string | undefined> {
  if (await read($, progressRecalled)) return undefined
  const started = await $.clock.now()
  const timeout = $.clock.sleep(PROGRESS_TIMEOUT_MS).then(
    () => undefined,
    () => undefined,
  )
  const found = await Promise.race([progressHits($, query), timeout])
  if (found === undefined) return undefined
  await update($, progressRecalled, () => true)
  const labels = found.hubs.length >= PROGRESS_LIMIT || found.open.length === 0 ? [] : await Promise.race([labelsOf($, query, found.open), timeout])
  const hits = [...found.hubs, ...acceptedOf(found.open, labels)].slice(0, PROGRESS_LIMIT)
  if (hits.length === 0) return undefined
  const block = progressBlockOf(hits)
  $.ui.log(`workbench progress recall: ${hits.length} open notes, about ${tokensOf(block)} tokens, ${(await $.clock.now()) - started} ms`, { to: 'debug' })
  return block
}

const skillDescriptions = new Map<string, string>()
const skillKeyOf = (skill: string): string => skill.slice(skill.lastIndexOf(':') + 1)

async function feedbackHits($: EngineInterface, query: string): Promise<Hit[]> {
  const server = await memoryServer($)
  const found = await $.mcp.call(server, 'search', { query, limit: FEEDBACK_FETCH, filters: FEEDBACK_FILTERS })
  if (found.isError) return []
  const candidates = feedbackOf(hitsOf(found.content), (await read($, recall)).seen, FEEDBACK_MIN_SCORE)
  if (candidates.length === 0) return []
  return acceptedOf(candidates, await labelsOf($, query, candidates)).slice(0, FEEDBACK_LIMIT)
}

async function feedbackRecall($: EngineInterface, query: string): Promise<Hit[]> {
  if ((await $.env.get('WORKBENCH_MEMORY_RECALL')) === '0' || (await isQuiet($))) return []
  const timeout = $.clock.sleep(FEEDBACK_TIMEOUT_MS).then(
    () => [],
    () => [],
  )
  return Promise.race([feedbackHits($, query).catch(() => []), timeout])
}

async function feedbackShown($: EngineInterface, hits: readonly Hit[], trigger: string): Promise<string | undefined> {
  let fresh: Hit[] = []
  await update($, recall, state => {
    fresh = hits.filter(hit => !state.seen.includes(hit.path))
    return { ...state, seen: [...state.seen, ...fresh.map(hit => hit.path)] }
  })
  if (fresh.length === 0) return undefined
  const block = feedbackBlockOf(fresh, trigger)
  $.ui.log(`workbench feedback recall: ${fresh.length} notes for ${trigger}, about ${tokensOf(block)} tokens`, { to: 'debug' })
  return block
}

async function skillRecall($: EngineInterface, skill: string, args: unknown): Promise<Hit[]> {
  const prompt = (await read($, recallPrompt)) || undefined
  const key = skillKeyOf(skill)
  return feedbackRecall($, skillQuery(key, typeof args === 'string' ? args : undefined, skillDescriptions.get(key), prompt))
}

// Whether recall and the nudges stay out: a lane nobody answers in, as
// $.workbench.isUnattended reads it, or a lane it cannot read.
const isQuiet = ($: EngineInterface): Promise<boolean> => $.workbench.isUnattended().catch(() => true)

let toolDescriptions: ReadonlyMap<string, string> | undefined

async function toolDescriptionOf($: EngineInterface, tool: string): Promise<string> {
  if (toolDescriptions?.has(tool) !== true) {
    const listed = await $.tool.list().catch(() => undefined)
    if (listed !== undefined) toolDescriptions = new Map(listed.map(info => [info.name, info.description]))
  }
  return toolDescriptions?.get(tool) ?? ''
}

// Recall on a prompt: a new turn a person opened, with a query worth a search.
// The search attempt is stamped where session-warmup.sh's recall liveness
// check reads it, as hooks/memory-recall.sh did.
async function promptRecall($: EngineInterface, text: string): Promise<string[]> {
  if ((await $.env.get('WORKBENCH_MEMORY_RECALL')) === '0' || (await isQuiet($))) return []
  const query = promptQuery(text)
  if (query === undefined) return []
  await update($, recallPrompt, () => query)
  const home = await $.env.get('HOME')
  const stateDir = (await $.env.get('WORKBENCH_MEMORY_RECALL_STATE')) || (home ? `${home}/.claude-workbench/memory-recall` : undefined)
  const now = Math.floor((await $.clock.now()) / 1000)
  if (stateDir !== undefined) await $.fs.write(`${stateDir}/last-attempt`, `${now}\n`).catch(() => undefined)
  const blocks = await Promise.all([progressBlock($, query).catch(() => undefined), recallBlock($, query, PROMPT_LIMIT, PROMPT_MIN_SCORE).catch(() => undefined)])
  return blocks.filter((block): block is string => block !== undefined)
}

// Recall on a content search in the main loop (grep, rg, ag, ack, git grep in
// a Bash call; this CLI has no Grep tool): the search's own query, read by
// hooks/lib/scan-query.py, once per query per session.
async function scanRecall($: EngineInterface, tool: 'Bash', raw: string): Promise<string | undefined> {
  if ((await $.env.get('WORKBENCH_MEMORY_RECALL')) === '0' || (await $.env.get('WORKBENCH_MEMORY_SCAN_RECALL')) === '0') return undefined
  if (!mayScan(raw) || (await isQuiet($))) return undefined
  const { stdout } = await $.process.run(['python3', `${$.plugin.root}/hooks/lib/scan-query.py`, tool], { stdin: raw, timeoutMs: 5_000 })
  const query = scanQuery(stdout)
  if (query === undefined || (await read($, recall)).queries.includes(query)) return undefined
  await update($, recall, state => ({ ...state, queries: [...state.queries, query] }))
  return recallBlock($, query, SCAN_LIMIT, SCAN_MIN_SCORE, query)
}

// A tool's result with recall's block beside it, when the call was a main-loop
// content search with something to recall. A refused or failed call gets none.
async function withScanRecall<R extends ToolCallResult>($: EngineInterface, tool: 'Bash', raw: unknown, agentId: string | undefined, result: R): Promise<R> {
  if (agentId !== undefined || typeof raw !== 'string' || result.deny !== undefined || result.isError === true) return result
  const block = await scanRecall($, tool, raw).catch(() => undefined)
  return block === undefined ? result : { ...result, context: [...(result.context ?? []), block] }
}

// The intake nudge (hooks/mods/intake.ts): checked once per task, on the
// task's first Edit in the main loop, and only in a lane a person answers.
async function isIntakeDue($: EngineInterface, sessionAttended: boolean | undefined): Promise<boolean> {
  if (sessionAttended !== true || (await isQuiet($))) return false
  const { task, checked } = await read($, intake)
  if (task === 0 || checked === task) return false
  await update($, intake, state => ({ ...state, checked: task }))
  return !intakeShown(await $.session.messages())
}

// The vault root, from scripts/vault-resolve.sh: read once per load.
let vaultRootMemo: string | undefined
async function vaultRoot($: EngineInterface): Promise<string | undefined> {
  if (vaultRootMemo !== undefined) return vaultRootMemo
  const { stdout } = await $.process.run(['bash', `${$.plugin.root}/scripts/vault-resolve.sh`], { timeoutMs: 10_000 })
  vaultRootMemo = resolvedOf(stdout).root
  return vaultRootMemo
}

// The workbench sections for this load (hooks/mods/prompt-rules.ts): the lane
// and each sibling plugin's session-warmup.md, read once and kept, so every
// prompt.compose and SubagentStart answers from the one reading and the bytes
// cannot change within a load. session.start reads them again, as a reload
// does. A reading that fails gives the rules alone, the agent lane's set:
// losing the rules is the worse failure, and a lane that cannot be read may be
// an unattended one, which gets no memory routing.
type SectionsReading = { lane: PromptLane; contributions: { plugin: string; text: string | undefined }[] }
let sectionsMemo: Promise<SectionsReading> | undefined
// The plugins that sent a `<plugin>:rules` section of their own at the last
// compose. A sub-agent's start reads it, since its context names no section.
let rulesOwners: ReadonlySet<string> = new Set()
async function workbenchSections($: EngineInterface, owners: ReadonlySet<string> = rulesOwners): Promise<PromptComposeSection[]> {
  sectionsMemo ??= readSections($).catch((): SectionsReading => ({ lane: 'agent', contributions: [] }))
  const { lane, contributions } = await sectionsMemo
  return sectionsFor(lane, contributionsOf(contributions.filter(({ plugin }) => !owners.has(plugin)).map(({ text }) => text)))
}

// The lane from the environment, and each sibling plugin's session-warmup.md.
// A file that cannot be read is left out, and the rules stand without it.
async function readSections($: EngineInterface): Promise<SectionsReading> {
  const lane = promptLaneOf(await $.env.get('WORKBENCH_SKIP_WARMUP'), await $.env.get('CLAUDE_CODE_AGENT'))
  if (lane === 'none') return { lane, contributions: [] }
  const home = await $.env.get('HOME')
  const installed = home ? await readIfAny($, installedPluginsPathOf(home)) : undefined
  const sources = installed === undefined ? [] : contributionPathsOf(installed)
  const contributions: SectionsReading['contributions'] = []
  for (const { plugin, path } of sources) contributions.push({ plugin, text: await readIfAny($, path) })
  return { lane, contributions }
}

const readIfAny = async ($: EngineInterface, path: string): Promise<string | undefined> =>
  (await $.fs.exists(path).catch(() => false)) ? $.fs.read(path).catch(() => undefined) : undefined

// An instruction file of the user's tier with the block an older warmup
// spliced into it left out, read against the file on disk. Undefined when the
// file holds no such block, or the block is not found whole in its text.
async function unspliced($: EngineInterface, file: InstructionFile): Promise<InstructionFile | undefined> {
  if (file.kind !== 'user') return undefined
  const raw = await readIfAny($, file.path)
  const content = raw === undefined ? file.content : withoutSplice(file.content, splicedBodiesOf(raw))
  return content === file.content ? undefined : { ...file, content }
}

type Guarded = Record<string, unknown> & { tool: string; agentId?: string }

const JUDGED_TOOL = new RegExp(`^(${[...GUARDED].join('|')})$|^mcp__.*(${PROSE_TOOL_SUFFIXES.join('|')})$`)

const IN_SCOPE = 'Destructive-scope guard (workbench-core): every path this command destroys lies inside the project, one of its worktrees or a scratch root.'

const CD_CLEARED = 'Destructive-scope guard (workbench-core): the guards followed every cd on this line. Every folder it runs in and every path it names lies inside the project, one of its worktrees or a scratch root, and no rule, hook or check asks about any of its commands alone.'

const CD_CHECK = /^Compound command contains cd\b/

const isEngineAsk = (r: { decision: string; rule?: string; hook?: string }): boolean => r.decision === 'ask' && r.rule === undefined && r.hook === undefined

const isCdCheck = (r: { decision: string; reason?: string; rule?: string; hook?: string; setting?: string; plugin?: string }): boolean =>
  isEngineAsk(r) && r.setting === undefined && r.plugin === undefined && CD_CHECK.test(r.reason ?? '')

// Each root with where it lands once its symbolic links are followed. A path
// that does not resolve keeps its spelling alone.
async function withRealPaths($: EngineInterface, roots: readonly SearchRoot[]): Promise<SearchRoot[]> {
  return Promise.all(
    roots.map(async root => {
      if (root.path === undefined) return root
      const stat = await $.fs.stat(root.path, { resolve: true }).catch(() => undefined)
      return stat?.realPath === undefined ? root : { ...root, real: stat.realPath }
    }),
  )
}

// The heredoc targets that are missing or regular files right now, followed
// through any symbolic link. A FIFO, a socket, a device, a folder, or a
// target the stat cannot answer for is left out, so its body is read.
async function regularFiles($: EngineInterface, targets: readonly string[], home: string | undefined): Promise<ReadonlySet<string>> {
  const regular = new Set<string>()
  for (const target of targets) {
    // A relative target lands in the Bash tool's live directory, not the engine's.
    const path = resolvePath(target, await $.session.cwd(), home)
    if (path === undefined) continue
    const kind = await $.fs.stat(path, { resolve: true }).then(
      stat => stat.kind,
      () => undefined,
    )
    // A stat that fails counts as missing only when nothing is at the path.
    const isMissing = kind === undefined && !(await $.fs.exists(path).catch(() => true))
    if (kind === 'file' || isMissing) regular.add(target)
  }
  return regular
}

// ─── facts for the destructive-scope, database and vault-git guards ─────────
//
// Each of those guards is a pure judge that asks for a fact by key
// (hooks/mods/destructive-scope.ts names the keys). settled() runs the judge,
// answers the fact it asked for, and runs it again, until it reaches a
// verdict. An answer that cannot be had is null, which every judge reads the
// closed way. A judge that asks too many questions throws, and the guards'
// .catch refuses the call.

const factHostOf = ($: EngineInterface): FactHost => ({
  run: argv => $.process.run([...argv], { timeoutMs: 10_000 }),
  isFile: async path => (await $.fs.stat(path).catch(() => undefined))?.kind === 'file',
  root: $.plugin.root,
})

const answerFact = ($: EngineInterface, key: string): Promise<Fact> => answerFactOf(factHostOf($), key)

const settled = <T>($: EngineInterface, judge: (get: FactGetter) => T): Promise<T> => settledOf(factHostOf($), judge)

const scopeSessionOf = ($: EngineInterface): ScopeSession => ({ cwd: () => $.session.cwd(), ids: async () => ({ sessionId: await $.session.id(), project: await projectOf($) }) })

const scopeOf = async ($: EngineInterface, line: string, parse: WorkbenchShellParse, home: string | undefined, context?: ScopeContextOnce): Promise<ScopeVerdict> =>
  scopeOfHost(factHostOf($), line, parse, home, scopeSessionOf($), context)

const shellWord = (word: string): string => (/^[A-Za-z0-9_/.,:=@%+^-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

async function cdLineClears($: EngineInterface, line: string, parse: WorkbenchShellParse, context: ScopeContextOnce): Promise<boolean> {
  if (!(await lineInRootsHost(factHostOf($), line, parse, context))) return false
  for (const s of parse.statements) {
    if (s.nameAt < 0 || ['cd', 'pushd', 'popd'].includes(s.name)) continue
    const alone = await $.tool.check({ tool: 'Bash', input: { command: s.words.map(shellWord).join(' ') } })
    if (alone.decision === 'deny') return false
    if (alone.decision === 'ask' && (!isEngineAsk(alone) || alone.setting !== undefined || alone.plugin !== undefined)) return false
  }
  return true
}

const scopeRootsOf = async ($: EngineInterface): Promise<{ project: Fact; roots: string[]; fields: string[][] }> =>
  scopeRootsOfHost(factHostOf($), await $.session.id(), await projectOf($))

async function repoOf($: EngineInterface, dir: string, isQuiet = false): Promise<{ top: string; common: string } | undefined> {
  const { exitCode, stdout } = await $.process.run(['git', '-C', dir, ...(isQuiet ? ['-c', HOOKS_OFF] : []), 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { timeoutMs: 10_000 })
  const [top = '', common = ''] = stdout.split('\n')
  if (exitCode !== 0 || !top.startsWith('/') || !common.startsWith('/')) return undefined
  const real = await answerFact($, dirKey(common))
  return real === null ? undefined : { top, common: real }
}

async function physicalWorkdir($: EngineInterface, path: string): Promise<{ path: string; existing: string } | undefined> {
  let dir = path.replace(/\/+$/, '') || '/'
  let rest = ''
  for (;;) {
    const real = await answerFact($, dirKey(dir))
    if (real !== null) {
      if (hasDotPart(rest)) return undefined
      return { path: rest === '' ? real : `${real.replace(/\/+$/, '')}/${rest}`, existing: real }
    }
    if (dir === '/' || dir === '') return undefined
    const cut = dir.lastIndexOf('/')
    rest = rest === '' ? dir.slice(cut + 1) : `${dir.slice(cut + 1)}/${rest}`
    dir = dir.slice(0, cut) || '/'
  }
}

async function projectScopeOf($: EngineInterface, e: { prompt?: unknown; subagent_type?: unknown }): Promise<string | undefined> {
  if (!isWorkType(e.subagent_type)) return undefined
  if ((await $.workbench.callerLane({})) !== 'main') return undefined
  const home = await $.env.get('HOME')
  const workdirs = workdirPathsOf(e.prompt, home)
  if (workdirs === undefined) return undefined
  const { project, roots } = await scopeRootsOf($)
  if (project === null || project === '/') return undefined
  const repo = await repoOf($, project)
  const realHome = home?.startsWith('/') ? await answerFact($, dirKey(home)) : null
  if (repo === undefined || repo.top === realHome) return undefined
  if (workdirs.length === 0) return projectDenyOf(repo.top, undefined)
  for (const workdir of workdirs) {
    const found = await physicalWorkdir($, workdir)
    if (found === undefined) return projectDenyOf(repo.top, undefined)
    if (isInScope(found.path, [project, repo.top, ...roots])) continue
    const target = await repoOf($, found.existing, true)
    if (target?.common === repo.common) continue
    const hold = await ledgerHoldOf($, found.path, home)
    if (hold === 'granted') continue
    return projectDenyOf(repo.top, { workdir, target: target?.top ?? found.path, hold })
  }
  return undefined
}

const projectDenyOf = (project: string, outside: { workdir: string; target: string; hold: LedgerHold } | undefined): string =>
  outside === undefined ? unreadableDenyOf(project) : outsideDenyOf(project, outside.workdir, outside.target, outside.hold)

async function ledgerHoldOf($: EngineInterface, path: string, home: string | undefined): Promise<'granted' | LedgerHold> {
  if (!home?.startsWith('/')) return { kind: 'none' }
  const read = await ledgerRead($, ledgerPathOf(home))
  if ('corrupt' in read) return { kind: 'unreadable' }
  const held: LedgerEntry[] = []
  for (const entry of read.entries) {
    if (entry.worktree === null || !isOutsideForm(entry) || !isUnitForm(entry, home, entry.project)) continue
    const real = await answerFact($, dirKey(entry.worktree))
    if (isInScope(path, real === null ? [entry.worktree] : [entry.worktree, real])) held.push(entry)
  }
  const session = await $.session.id()
  const own = held.filter(entry => entry.session === session)
  for (const entry of own) if (await isLiveTree($, home, entry)) return 'granted'
  const other = held.find(entry => entry.session !== session)
  if (other !== undefined) return { kind: 'other', session: other.session, worktree: other.worktree as string }
  const [stale] = own
  return stale === undefined ? { kind: 'none' } : { kind: 'stale', worktree: stale.worktree as string, clone: stale.project }
}

async function isLiveTree($: EngineInterface, home: string, entry: LedgerEntry, isOutside = true): Promise<boolean> {
  const real = await answerFact($, dirKey(entry.worktree as string))
  const root = await answerFact($, dirKey(rootOf(home, entry.project)))
  if (real === null || root === null || real !== `${root}/${entry.unit}`) return false
  if ((await rootProblemOf($, home, entry.project)) !== undefined || (isOutside && (await cloneProblemOf($, entry.project)) !== undefined)) return false
  const [tree, clone] = [await repoOf($, real, true), await repoOf($, entry.project, true)]
  return tree !== undefined && clone !== undefined && tree.top === real && tree.common === clone.common
}

const lastPart = (path: string): string => path.replace(/\/+$/, '').split('/').at(-1) ?? ''

async function enteredOf($: EngineInterface, home: string | undefined, read?: LedgerRead): Promise<LedgerEntry | undefined> {
  if (!home?.startsWith('/')) return undefined
  const ledger = read ?? (await ledgerRead($, ledgerPathOf(home)))
  if ('corrupt' in ledger) return undefined
  const [root, session] = [await $.session.root(), await $.session.id()]
  const named = ledger.entries.filter(
    entry => entry.session === session && entry.worktree !== null && lastPart(entry.worktree) === lastPart(root) && !isOutsideForm(entry) && isUnitForm(entry, home, entry.project),
  )
  if (named.length === 0) return undefined
  const real = await answerFact($, dirKey(root))
  for (const entry of named) {
    if (real === null || real !== (await answerFact($, dirKey(entry.worktree as string)))) continue
    if (await isLiveTree($, home, entry, false)) return entry
  }
  return undefined
}

async function projectOf($: EngineInterface): Promise<string> {
  const entered = await enteredOf($, await $.env.get('HOME')).catch(() => undefined)
  return entered?.project ?? (await $.session.root())
}

async function enterPlan($: EngineInterface, e: Guarded): Promise<{ deny: string } | { entry: LedgerEntry }> {
  const lane = await $.workbench.callerLane(e.agentId === undefined ? {} : { agentId: e.agentId }).catch((): WorkbenchCallerLane => 'sub-agent')
  const isPathless = e.name !== undefined || typeof e.path !== 'string' || e.path === ''
  if (lane === 'main' && isPathless) return { deny: ENTER_WORKTREE_REFUSAL }
  const home = await $.env.get('HOME')
  const path = home ? ledgerPathOf(home) : `~/${LEDGER_FILE}`
  const read: LedgerRead = lane !== 'main' ? { entries: [] } : home ? await ledgerRead($, path) : { corrupt: 'HOME is not set, so the file cannot be named' }
  const entered = home ? await enteredOf($, home, read) : undefined
  const facts = { lane, home: home || undefined, project: entered?.project ?? (await $.session.root()), session: await $.session.id(), entered }
  const plan = enterPlanOf(String(e.path ?? ''), facts, read, path)
  if ('deny' in plan) return plan
  const isLive = await isLiveTree($, home as string, plan.entry, false)
  return isLive ? plan : deadEnterRefusal(plan.entry, rootOf(home as string, plan.entry.project))
}

async function enterVerdict($: EngineInterface, e: Guarded): Promise<{ deny: string } | { advise: string }> {
  const plan = await enterPlan($, e)
  return 'deny' in plan ? plan : { advise: enterAdviceOf(plan.entry) }
}

async function configSideOf($: EngineInterface, root: string, path: string, dirs: Map<string, Promise<boolean>>): Promise<Side> {
  const at = `${root}/${path}`
  const stat = await $.fs.stat(at).catch(() => $.fs.exists(at).then(isThere => (isThere ? undefined : null), () => undefined))
  if (stat === null) return { kind: 'absent' }
  if (stat === undefined || stat.isLink || stat.kind !== 'file') return { kind: 'doubt' }
  const parts = path.split('/').slice(0, -1)
  for (let depth = 1; depth <= parts.length; depth++) {
    const dir = `${root}/${parts.slice(0, depth).join('/')}`
    const isPlain = dirs.get(dir) ?? $.fs.stat(dir).then(found => found.kind === 'dir' && !found.isLink, () => false)
    dirs.set(dir, isPlain)
    if (!(await isPlain)) return { kind: 'doubt' }
  }
  const bytes = await $.fs.read(at, { as: 'bytes' }).then(read => JSON.stringify(read), () => undefined)
  return bytes === undefined ? { kind: 'doubt' } : { kind: 'file', bytes }
}

async function configListOf($: EngineInterface, dir: string, args: readonly string[]): Promise<Map<string, boolean> | undefined> {
  const out = await $.process.run(['git', '-C', dir, '-c', HOOKS_OFF, 'ls-files', '-z', '-t', ...args], { timeoutMs: LIST_TIMEOUT_MS }).catch(() => undefined)
  return out === undefined || out.exitCode !== 0 || out.isStdoutTruncated ? undefined : listedOf(out.stdout)
}

async function isSameTree($: EngineInterface, tree: string, project: string): Promise<boolean> {
  const head = ['rev-parse', '--verify', 'HEAD^{tree}']
  const mine = await quietGitOf($, tree, head)
  const theirs = await quietGitOf($, project, head)
  const status = await quietGitOf($, tree, ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=none'])
  return mine?.exitCode === 0 && theirs?.exitCode === 0 && status?.exitCode === 0 && mine.stdout.trim() !== '' && mine.stdout === theirs.stdout && status.stdout === ''
}

async function hasAncestorConfig($: EngineInterface, tree: string, project: string): Promise<boolean> {
  const dirs = foreignAncestorsOf(tree, project)
  if (dirs === undefined) return true
  for (const dir of dirs) {
    const names = await $.fs.list(dir).then(
      entries => entries.map(entry => entry.name),
      () => undefined,
    )
    if (names === undefined || names.some(isAncestorConfig)) return true
  }
  return false
}

async function sameConfigOf($: EngineInterface, tree: string, project: string): Promise<string | undefined> {
  const listed = await configListOf($, tree, ['--cached', '--others', '--', ...CONFIG_SPECS])
  const tracked = await configListOf($, project, ['--cached', '--', ...CONFIG_SPECS])
  if (listed === undefined || tracked === undefined) return undefined
  const seen = new Set([...listed.keys(), ...tracked.keys()])
  const dirs = new Map<string, Promise<boolean>>()
  let runs = false
  let next = [...seen]
  for (let hop = 0; next.length > 0; hop++) {
    if (hop > MAX_IMPORT_HOPS || seen.size > MAX_CONFIG_FILES) return undefined
    const imported = new Set<string>()
    for (const path of next) {
      const side = await configSideOf($, tree, path, dirs)
      if (matchOf(side, await configSideOf($, project, path, dirs), tracked.get(path) === true) !== 'same') return undefined
      if (side.kind !== 'file') continue
      const text = await $.fs.read(`${tree}/${path}`)
      runs ||= runsCommandOf(path, text)
      const found = importsOf(path, text)
      if (found === undefined) return undefined
      for (const name of found) if (!seen.has(name)) imported.add(name)
    }
    next = [...imported]
    if (next.length === 0) break
    for (const name of next) seen.add(name)
    const more = await configListOf($, project, ['--cached', '--', ...next.map(name => `:(literal)${name}`)])
    if (more === undefined) return undefined
    for (const [name, isTracked] of more) tracked.set(name, isTracked)
  }
  if (await hasAncestorConfig($, tree, project)) return undefined
  if (!runs) return SAME_CONFIG
  return (await isSameTree($, tree, project)) ? SAME_TREE : undefined
}

const isSwitchAsk = (r: { decision: string; reason?: string; rule?: string; hook?: string; setting?: string; plugin?: string }): boolean =>
  isEngineAsk(r) && r.setting === undefined && r.plugin === undefined && switchPathOf(r.reason ?? '') !== undefined

async function quietSwitchOf($: EngineInterface, input: unknown, asked: string | undefined): Promise<string | undefined> {
  const args = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  const plan = await enterPlan($, { ...args, tool: 'EnterWorktree', agentId: undefined })
  if ('deny' in plan || plan.entry.worktree === null || plan.entry.worktree !== asked) return undefined
  return sameConfigOf($, plan.entry.worktree, plan.entry.project)
}

// The database guard reads a fact only for a SQL file a client is fed, so an
// ordinary line asks for none.
async function databaseOf($: EngineInterface, line: string, parse: WorkbenchShellParse, home: string | undefined): Promise<string | undefined> {
  const cwd = await $.session.cwd()
  return settled($, get => databaseRefusal(line, parse, cwd, home, get))
}

async function ledgerRead($: EngineInterface, path: string): Promise<LedgerRead> {
  if (!(await $.fs.exists(path).catch(() => true))) return ledgerOf(undefined)
  const text = await $.fs.read(path).catch(() => undefined)
  return text === undefined ? { corrupt: 'the file cannot be read' } : ledgerOf(text)
}

const LEDGER_LOCK_SCRIPT = 'mkdir -p -- "${2%/*}" && . "$1" && dir_lock_take "$2"'

async function ledgerEdit($: EngineInterface, path: string, edit: (entries: readonly LedgerEntry[]) => LedgerEntry[]): Promise<'done' | 'locked' | 'failed'> {
  const lock = `${path}.lock`
  for (let tries = 0; tries < LOCK_TRIES; tries++) {
    const isTaken = await $.process
      .run(['bash', '-c', LEDGER_LOCK_SCRIPT, 'ledger-lock', `${$.plugin.root}/hooks/lib/dir-lock.sh`, lock], { timeoutMs: 5_000 })
      .then(({ exitCode }) => exitCode === 0, () => false)
    if (isTaken) {
      try {
        const read = await ledgerRead($, path)
        if ('corrupt' in read) return 'failed'
        return await $.fs.write(path, ledgerTextOf(edit(read.entries))).then(
          () => 'done' as const,
          () => 'failed' as const,
        )
      } finally {
        await $.process.run(['rmdir', lock], { timeoutMs: 5_000 }).catch(() => undefined)
      }
    }
    await $.clock.sleep(LOCK_WAIT_MS)
  }
  return 'locked'
}

async function realPathOf($: EngineInterface, path: string): Promise<string> {
  let dir = path
  let rest = ''
  while (dir !== '') {
    const stat = await $.fs.stat(dir, { resolve: true }).catch(() => undefined)
    if (stat !== undefined) return `${(stat.realPath ?? dir).replace(/\/+$/, '')}${rest}`
    const cut = dir.lastIndexOf('/')
    rest = `${dir.slice(cut)}${rest}`
    dir = dir.slice(0, cut)
  }
  return path
}

async function cwdPlaceOf($: EngineInterface, home: string | undefined): Promise<CwdPlace> {
  if (!home) return 'outside'
  const cwd = await realPathOf($, await $.session.cwd())
  if (isInsideDir(cwd, await realPathOf($, ledgerDirOf(home)))) return 'ledger'
  return isInsideDir(cwd, await realPathOf($, workbenchDirOf(home))) ? 'workbench' : 'outside'
}

async function rootProblemOf($: EngineInterface, home: string, project: string): Promise<string | undefined> {
  const root = rootOf(home, project)
  const real = await realPathOf($, root)
  const shared = await realPathOf($, `${home.replace(/\/+$/, '')}/Developer/worktrees`)
  const herdr = `${await realPathOf($, project.slice(0, project.lastIndexOf('/')) || '/')}/worktrees/${project.slice(project.lastIndexOf('/') + 1)}`.replace(/^\/\//, '/')
  if (real.startsWith(`${shared}/`) || real === herdr) return undefined
  return `the worktree root ${root} resolves to ${real}, outside the allowed roots: a folder inside ${shared}, or ${herdr}, the worktrees folder beside this repository`
}

async function isRealUnit($: EngineInterface, home: string, project: string, unit: string, path: string): Promise<boolean> {
  return (await realPathOf($, normalPathOf(path) ?? path)) === `${await realPathOf($, rootOf(home, project))}/${unit}`
}

const quietGitOf = ($: EngineInterface, dir: string, args: readonly string[]): Promise<{ exitCode: number; stdout: string } | undefined> =>
  $.process.run(['git', '-C', dir, '-c', HOOKS_OFF, ...args], { timeoutMs: 5_000 }).then(({ exitCode, stdout }) => ({ exitCode, stdout }), () => undefined)

async function cloneProblemOf($: EngineInterface, clone: string): Promise<string | undefined> {
  const read = await quietGitOf($, clone, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'])
  const [top, gitDir, common] = read?.exitCode === 0 ? read.stdout.trim().split('\n') : []
  if (top === undefined || gitDir === undefined || common === undefined) return `${clone} is not a git checkout the guard can read`
  if (top !== (await realPathOf($, clone))) return `${clone} is not the top folder of its checkout, which is ${top}`
  return gitDir === common ? undefined : `${clone} is a linked worktree of the repository at ${common}, not the main checkout of a clone`
}

async function commonReadOf($: EngineInterface, dir: string): Promise<string | null | undefined> {
  const read = await quietGitOf($, dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'])
  if (read === undefined) return undefined
  const common = read.stdout.split('\n')[1] ?? ''
  if (read.exitCode !== 0 || !common.startsWith('/')) return null
  return (await answerFact($, dirKey(common))) ?? common
}

async function repoMatchOf($: EngineInterface, dir: string, project: string): Promise<'same' | 'other' | 'unread'> {
  const [theirs, own] = [await commonReadOf($, dir), await commonReadOf($, project)]
  if (theirs === undefined || own === undefined) return 'unread'
  return theirs !== null && theirs === own ? 'same' : 'other'
}

async function deleteFactsOf($: EngineInterface, entries: readonly LedgerEntry[], home: string | undefined, session: string): Promise<DeleteFact[]> {
  const facts: DeleteFact[] = []
  for (const entry of entries) {
    const read = await quietGitOf($, entry.project, ['rev-parse', '--verify', '-q', `refs/heads/${entry.branch}`])
    const tip = read?.exitCode === 0 ? read.stdout.trim() || undefined : undefined
    const hasTree = entry.worktree !== null && (await $.fs.exists(entry.worktree).catch(() => true))
    const isReadable = hasTree && entry.session === session && isUnitForm(entry, home, entry.project)
    const status = isReadable ? await quietGitOf($, entry.worktree as string, ['status', '--porcelain']) : undefined
    facts.push({ entry, tip, tree: !hasTree ? 'gone' : status?.exitCode === 0 && status.stdout.trim() === '' ? 'clean' : 'dirty' })
  }
  return facts
}

async function deleteJudgmentOf($: EngineInterface, line: string, read: LedgerRead, home: string | undefined, project: string, cwd: string, session: string): Promise<DeleteJudgment> {
  const parse = parseShell(line)
  const sites = await settled($, get => deleteSitesOf(line, parse, cwd, home, get))
  const names = new Set(sites.flatMap(site => site.branches.map(branch => branch.toLowerCase())))
  const named = 'corrupt' in read ? [] : read.entries.filter(entry => names.has(entry.branch.toLowerCase()))
  if (!('corrupt' in read) && named.length === 0) return { checks: [], unplaced: [], isElsewhere: false }
  const commons = new Map<string, Promise<string | undefined>>()
  const commonOf = (dir: string): Promise<string | undefined> => {
    if (!commons.has(dir)) commons.set(dir, repoOf($, dir, true).then(repo => repo?.common, () => undefined))
    return commons.get(dir) as Promise<string | undefined>
  }
  const own = await commonOf(project)
  const placed: PlacedEntry[] = []
  for (const entry of named) {
    const common = await commonOf(entry.project)
    if (common !== undefined && common !== own) placed.push({ entry, common })
  }
  const checks = new Set<LedgerEntry>()
  const unplaced = new Set<LedgerEntry>()
  let isElsewhere = false
  for (const site of sites) {
    for (const dir of site.dirs) {
      const common = dir === undefined ? undefined : await commonOf(dir)
      if (common !== undefined && common === own) continue
      isElsewhere = true
      for (const branch of site.branches) for (const entry of presentEntriesOf(placed, branch, common)) (common === undefined ? unplaced : checks).add(entry)
    }
  }
  return { checks: await deleteFactsOf($, [...checks], home, session), unplaced: await deleteFactsOf($, [...unplaced], home, session), isElsewhere }
}

async function mainDeleteCall($: EngineInterface, e: { command: string }, command: LedgerCommand, home: string | undefined, next: (e: never) => Promise<ToolCallResult>): Promise<ToolCallResult> {
  const path = home ? ledgerPathOf(home) : `~/${LEDGER_FILE}`
  const read: LedgerRead = home ? await ledgerRead($, path) : { corrupt: 'HOME is not set, so the file cannot be named' }
  const [project, cwd, session] = [await projectOf($), await $.session.cwd(), await $.session.id()]
  const deletes = await deleteJudgmentOf($, e.command, read, home || undefined, project, cwd, session)
  const facts = { lane: 'main' as const, home: home || undefined, project, cwd, session, now: await $.clock.now(), isPathTaken: false, isRealTree: true, database: undefined, names: {}, rootProblem: undefined, deletes }
  const plan = ledgerPlanOf(command, facts, read, path)
  return typeof plan === 'object' && 'deny' in plan ? plan : next(e as never)
}

async function ledgerCall($: EngineInterface, e: { command: string; agentId?: string; run_in_background?: boolean }, command: LedgerCommand, next: (e: never) => Promise<ToolCallResult>): Promise<ToolCallResult> {
  const lane = await $.workbench.callerLane(e.agentId === undefined ? {} : { agentId: e.agentId }).catch((): WorkbenchCallerLane => 'sub-agent')
  const home = await $.env.get('HOME')
  if (lane === 'main' && command.kind === 'branch-delete') return mainDeleteCall($, e, command, home, next)
  if (!home) return corruptRefusal(`~/${LEDGER_FILE}`, 'HOME is not set, so the file cannot be named')
  const path = ledgerPathOf(home)
  const entered = lane === 'main' ? await enteredOf($, home) : undefined
  const project = entered?.project ?? (await $.session.root())
  const cwd = await $.session.cwd()
  const isTreeLine = command.kind === 'add' || command.kind === 'remove'
  const owner = isTreeLine ? (placeOf(command.dir, project, cwd) ?? project) : project
  const isOutside = owner !== project
  const unit = isTreeLine ? unitOf(command.path, home, owner) : undefined
  const database = command.kind === 'add' && unit !== undefined && !isOutside ? await unitDatabaseOf(project, unit) : undefined
  const target = command.kind === 'add' && unit !== undefined ? normalPathOf(command.path) : undefined
  const isPathTaken = target !== undefined && (await $.fs.stat(target).then(() => true, () => false))
  const isRealTree = isTreeLine && unit !== undefined ? await isRealUnit($, home, owner, unit, command.path) : true
  const read = lane === 'main' || command.kind === 'branch-delete' ? await ledgerRead($, path) : { entries: [] }
  const names: Record<string, string> = {}
  if ((command.kind === 'create' || command.kind === 'drop') && 'entries' in read) {
    for (const entry of read.entries.filter(other => other.project === project)) names[entry.unit] = await unitDatabaseOf(project, entry.unit)
  }
  const rootProblem = isTreeLine ? await rootProblemOf($, home, owner) : undefined
  const isAdd = command.kind === 'add' && lane === 'main'
  const repoMatch = isTreeLine && lane === 'main' && isOutside ? await repoMatchOf($, owner, project) : undefined
  const cloneProblem = isAdd && isOutside ? await cloneProblemOf($, owner) : undefined
  const startArgs = command.kind === 'add' ? ['rev-parse', '--verify', '-q', `${command.base ?? 'HEAD'}^{commit}`] : []
  const start = !isAdd || cloneProblem !== undefined ? undefined : isOutside ? await quietGitOf($, owner, startArgs).then(out => (out?.exitCode === 0 ? out.stdout.trim() || undefined : undefined)) : await gitOut($, project, startArgs)
  const facts = { lane, home, project, cwd, session: await $.session.id(), now: await $.clock.now(), isPathTaken, isRealTree, database, names, rootProblem, start, cloneProblem, repoMatch, entered: entered?.worktree ?? undefined }
  const plan = ledgerPlanOf(command, facts, read, path)
  if (plan === 'pass') return next(e as never)
  if ('deny' in plan) return plan
  if (e.run_in_background === true) return BACKGROUND_REFUSAL
  const before = plan.before === undefined ? 'done' : await ledgerEdit($, path, plan.before)
  if (before !== 'done') return before === 'locked' ? lockedRefusal(path) : unwrittenRefusal(path)
  const result = await next(e as never)
  const isDone = result.deny === undefined && result.isError !== true
  const edit = isDone ? plan.after : plan.failed
  const edited = edit === undefined ? 'done' : await ledgerEdit($, path, edit)
  const notes = [...(isDone && plan.advise !== undefined ? [plan.advise] : []), ...(edited === 'done' ? [] : [staleNoteOf(path, edited, plan.stale)])]
  return notes.length === 0 || result.deny !== undefined ? result : { ...result, context: [...(result.context ?? []), ...notes] }
}

async function leftoverBlock($: EngineInterface): Promise<string | undefined> {
  const home = await $.env.get('HOME')
  if (!home) return undefined
  const path = ledgerPathOf(home)
  const read = await ledgerRead($, path)
  if ('corrupt' in read) return leftoverCorruptOf(path, read.corrupt)
  const session = await $.session.id()
  const now = await $.clock.now()
  const leftovers: Leftover[] = []
  const gone: LedgerEntry[] = []
  for (const entry of read.entries.filter(other => other.session !== session && now - other.createdAt >= PRUNE_AFTER_MS)) {
    const hasTree = entry.worktree !== null && (await $.fs.stat(entry.worktree).then(() => true, () => false))
    const tipArgs = ['rev-parse', '--verify', '--quiet', `refs/heads/${entry.branch}`]
    const tip = await (isOutsideForm(entry) ? quietGitOf($, entry.project, tipArgs) : $.process.run(['git', '-C', entry.project, ...tipArgs], { timeoutMs: 5_000 })).catch(() => undefined)
    const hasBranch = tip === undefined || tip.exitCode === 0
    const isAtStart = tip?.exitCode === 0 && entry.start !== undefined && tip.stdout.trim() === entry.start
    if (hasTree || hasBranch || entry.isDatabaseCreated) leftovers.push({ entry, hasTree, hasBranch, isAtStart })
    else gone.push(entry)
  }
  const isGone = (entry: LedgerEntry): boolean => gone.some(other => other.session === entry.session && other.createdAt === entry.createdAt && other.worktree === entry.worktree)
  if (gone.length > 0) await ledgerEdit($, path, entries => entries.filter(entry => !isGone(entry)))
  return leftoverBlockOf(leftovers)
}

const gitExitOf = ($: EngineInterface, dir: string, args: readonly string[]): Promise<{ exitCode: number; stdout: string } | undefined> =>
  $.process.run(['git', '-C', dir, ...args], { timeoutMs: 5_000 }).then(({ exitCode, stdout }) => ({ exitCode, stdout }), () => undefined)

async function isSquashLanded($: EngineInterface, project: string, start: string, tip: string): Promise<boolean> {
  const changed = await gitExitOf($, project, ['diff', '--name-only', '-z', '--no-renames', start, tip])
  const files = changed?.exitCode === 0 ? changed.stdout.split('\0').filter(Boolean) : []
  if (files.length === 0) return false
  return (await gitExitOf($, project, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', '--no-renames', tip, 'HEAD', '--', ...files.map(file => `:(top,literal)${file}`)]))?.exitCode === 0
}

async function isLanded($: EngineInterface, project: string, entry: LedgerEntry): Promise<Landed | undefined> {
  const tip = await gitOut($, project, ['rev-parse', '--verify', '-q', `refs/heads/${entry.branch}`])
  if (tip === undefined || tip === entry.start) return undefined
  if ((await gitOut($, project, ['symbolic-ref', '-q', 'HEAD'])) === undefined) return undefined
  const isMergedInto = async (target: string): Promise<boolean> => (await gitExitOf($, project, ['merge-base', '--is-ancestor', tip, target]))?.exitCode === 0
  if (await isMergedInto('HEAD')) {
    const upstream = await gitExitOf($, project, ['rev-parse', '--verify', '-q', `${entry.branch}@{upstream}`])
    if (upstream === undefined || (upstream.exitCode === 0 && !(await isMergedInto(upstream.stdout.trim())))) return undefined
  } else if (entry.start === undefined || !(await isSquashLanded($, project, entry.start, tip))) return undefined
  const hasTree = entry.worktree !== null && (await $.fs.exists(entry.worktree).catch(() => true))
  const own = entry.worktree !== null && hasTree ? await realPathOf($, entry.worktree) : undefined
  const trees = await gitOut($, project, ['worktree', 'list', '--porcelain'])
  if (trees === undefined || headsOf(trees).some(head => head.ref === `refs/heads/${entry.branch}` && head.top !== own)) return undefined
  if (entry.worktree === null || !hasTree) return { entry, hasTree: false }
  const status = await gitExitOf($, entry.worktree, ['status', '--porcelain'])
  return status?.exitCode === 0 && status.stdout.trim() === '' ? { entry, hasTree: true } : undefined
}

async function teardownReason($: EngineInterface): Promise<string | undefined> {
  const home = await $.env.get('HOME')
  if (!home) return undefined
  const read = await ledgerRead($, ledgerPathOf(home))
  if ('corrupt' in read) return undefined
  const entered = await enteredOf($, home, read)
  const project = entered?.project ?? (await $.session.root())
  const names: Record<string, string> = {}
  for (const entry of read.entries.filter(other => other.project === project)) names[entry.unit] = await unitDatabaseOf(project, entry.unit)
  const landed: Landed[] = []
  for (const entry of ownUnitsOf(read.entries, home, project, await $.session.id(), names)) {
    const unit = await isLanded($, project, entry)
    if (unit !== undefined) landed.push(unit)
  }
  return teardownReasonOf(landed, entered?.worktree ?? undefined)
}

async function vaultGitOf($: EngineInterface, line: string, parse: WorkbenchShellParse, home: string | undefined): Promise<string | undefined> {
  if (!needsVaultGit(line, parse)) return undefined
  // A vault root that cannot be read is a broken install, not a command
  // nobody can read: refusing every git write for it would stop all work.
  const root = await vaultRoot($).catch(() => undefined)
  const vault = root === undefined ? null : await answerFact($, dirKey(root))
  // No vault on disk, nothing to protect.
  if (vault === null) return undefined
  const cwd = await $.session.cwd()
  return settled($, get => vaultGitRefusal(line, parse, { vault, cwd, home }, get))
}

// ─── the outbound prose guard ────────────────────────────────────────────────
//
// hooks/mods/outbound-prose.ts reads the body and judges it. Here the files a
// body names are read, and the vault's top-level folders are listed, so a
// pointer at a configured vault is caught. A body file that cannot be read is
// refused, with how to pass the body instead.

async function bodyText($: EngineInterface, part: BodyPart, home: string | undefined): Promise<string | undefined> {
  if ('text' in part) return part.text
  const path = resolvePath(part.file, await $.session.cwd(), home)
  if (path === undefined) return undefined
  // A regular file only: a FIFO would hold the read open.
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  if (stat?.kind !== 'file') return undefined
  const text = await $.fs.read(path).catch(() => undefined)
  // A graphql query file is prose only when it holds a mutation.
  if (text !== undefined && part.isQuery === true) return text.trimStart().startsWith('mutation') ? text : ''
  if (text === undefined || !part.isJson) return text
  try {
    return proseOfJson(text)
  } catch {
    return undefined
  }
}

async function bashProseOf($: EngineInterface, line: string, parse: WorkbenchShellParse, home: string | undefined): Promise<string | undefined> {
  const reading = bashBodies(parse)
  return 'unread' in reading ? reading.unread : reading.parts.length === 0 ? undefined : outboundRefusal($, reading.parts, home)
}

// A graphql variable (isVariable) is prose only when the query file it goes
// with holds a mutation, so the query files are read first.
async function outboundRefusal($: EngineInterface, parts: readonly BodyPart[], home: string | undefined): Promise<string | undefined> {
  const texts: string[] = []
  let isMutation = false
  for (const part of parts.filter(p => p.isVariable !== true)) {
    const text = await bodyText($, part, home)
    if (text === undefined) return UNREAD_BODY
    if ('isQuery' in part && part.isQuery === true && text !== '') isMutation = true
    texts.push(text)
  }
  for (const part of isMutation ? parts.filter(p => p.isVariable === true) : []) {
    const text = await bodyText($, part, home)
    if (text === undefined) return UNREAD_BODY
    texts.push(text)
  }
  const prose = texts.join('\n\n')
  if (prose.trim() === '') return undefined
  const root = await vaultRoot($).catch(() => undefined)
  const entries = root === undefined ? [] : await $.fs.list(root).catch(() => [])
  const folders = new Set(entries.filter(e => e.kind === 'dir' && !e.name.startsWith('.')).map(e => e.name.toLowerCase()))
  const findings = proseFindings(prose, { root, home, folders })
  return findings.length === 0 ? undefined : proseRefusal(findings)
}

const kindOf = ($: EngineInterface, entry: FsEntry, path: string): Promise<string | undefined> =>
  entry.kind !== 'other'
    ? Promise.resolve(entry.kind)
    : $.fs.stat(path, { resolve: true }).then(
        stat => stat.kind,
        () => undefined,
      )

async function templatesAt($: EngineInterface, top: string): Promise<Template[] | undefined> {
  const templates: Template[] = []
  const root = await $.fs.list(top).catch(() => undefined)
  if (root === undefined) return undefined
  for (const place of TEMPLATE_PLACES) {
    const dir = place === '' ? top : `${top}/${place}`
    const folder = root.find(e => e.name === place)
    if (place !== '' && (folder === undefined || (await kindOf($, folder, dir)) !== 'dir')) continue
    const entries = place === '' ? root : await $.fs.list(dir).catch(() => undefined)
    if (entries === undefined) return undefined
    for (const entry of entries) {
      const name = entry.name.toLowerCase()
      const path = `${dir}/${entry.name}`
      const kind = await kindOf($, entry, path)
      const isFolder = place === '.github' && name === TEMPLATE_FOLDER && kind === 'dir'
      const found = name === TEMPLATE_NAME && kind === 'file' ? [{ path, at: entry.name }] : []
      if (isFolder) {
        const listed = await $.fs.list(path).catch(() => undefined)
        if (listed === undefined) return undefined
        for (const e of listed)
          if (e.name.toLowerCase().endsWith('.md') && (await kindOf($, e, `${path}/${e.name}`)) === 'file') found.push({ path: `${path}/${e.name}`, at: `${entry.name}/${e.name}` })
      }
      for (const file of found) {
        const text = await $.fs.read(file.path).catch(() => undefined)
        if (text === undefined) return undefined
        templates.push({ path: place === '' ? file.at : `${place}/${file.at}`, text })
      }
    }
  }
  return templates
}

async function prTemplateOf($: EngineInterface, parse: WorkbenchShellParse, home: string | undefined): Promise<string | undefined> {
  const reading = prCallsOf(parse)
  if ('refusal' in reading) return reading.refusal
  if (reading.calls.length === 0) return undefined
  const cwd = await $.session.cwd()
  const git = await $.process.run(['git', '-C', cwd, 'rev-parse', '--show-toplevel'], { env: { LC_ALL: 'C' }, timeoutMs: 10_000 }).catch(() => undefined)
  const top = git?.exitCode === 0 ? git.stdout.trim() : ''
  const isOutside = git !== undefined && git.exitCode !== 0 && /not a git repository/i.test(git.stderr)
  for (const call of reading.calls) {
    const named = call.repo ?? ((await $.env.get('GH_REPO')) || undefined)
    if (isOutside) {
      if (named === undefined) continue
      return OTHER_REPO_TEMPLATE
    }
    if (top === '') return UNPLACED_TEMPLATE
    if (named !== undefined) {
      const slug = repoSlugOf(named)
      const remotes = await remotesOf($, top)
      if (remotes === undefined) return UNPLACED_TEMPLATE
      if (slug === undefined || !remotes.some(r => originRepoOf(r.url) === slug)) return OTHER_REPO_TEMPLATE
    }
    const templates = await templatesAt($, top)
    if (templates === undefined) return UNPLACED_TEMPLATE
    if (templates.length === 0) continue
    const text = call.body === undefined ? '' : await bodyText($, call.body, home)
    if (text === undefined) return UNREAD_BODY
    const refusal = templateRefusal(templates, text)
    if (refusal !== undefined) return refusal
  }
  return undefined
}

// The guards' verdict on one tool call (hooks/mods/guards.ts): a refusal, an
// advisory to add to the result, or nothing. The facts each guard needs are
// read only when the call reaches it. `isAttended` says whether a person can
// answer a permission prompt: where nobody can, a destructive-scope ask is a
// refusal.
async function guardVerdict($: EngineInterface, e: Guarded, isAttended: boolean): Promise<{ deny: string } | { advise: string } | undefined> {
  const text = (value: unknown): string => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value))
  if (isProseTool(e.tool)) {
    const refusal = await outboundRefusal($, [{ text: mcpBody(e) }], await $.env.get('HOME'))
    return refusal === undefined ? undefined : { deny: refusal }
  }
  switch (e.tool) {
    case 'SendMessage': {
      // A lane that cannot be read is taken as a sub-agent's, the gated side.
      const lane = await $.workbench.callerLane(e.agentId === undefined ? {} : { agentId: e.agentId }).catch((): WorkbenchCallerLane => 'sub-agent')
      if (lane !== 'sub-agent') return undefined
      const verdict = peerVerdict({ to: e.to, recipient: e.recipient })
      return verdict === 'deny' ? { deny: PEER_REFUSAL } : verdict === 'advise' ? { advise: PEER_ADVICE } : undefined
    }
    case 'EnterWorktree':
      return enterVerdict($, e)
    case 'ExitWorktree':
      return e.action === 'remove' ? { deny: EXIT_WORKTREE_REFUSAL } : undefined
    case 'Agent':
      return e.isolation === 'worktree' ? { deny: AGENT_WORKTREE_REFUSAL } : undefined
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
    case 'Grep':
    case 'Glob': {
      const home = await $.env.get('HOME')
      const path = text(e.file_path ?? e.notebook_path ?? e.path)
      const isWrite = e.tool === 'Write' || e.tool === 'Edit' || e.tool === 'NotebookEdit'
      const ledgerRefusal = async (): Promise<string | undefined> => {
        const resolved = resolvePath(path, await $.session.cwd(), home)
        const real = resolved === undefined ? undefined : await realPathOf($, resolved)
        const realDir = home ? await realPathOf($, ledgerDirOf(home)) : undefined
        return ledgerPathRefusal(path, real, realDir)
      }
      const glob = e.tool === 'Grep' ? text(e.glob) : ''
      const refusal = (path === '' ? undefined : (credentialPathRefusal(path, home) ?? (isWrite ? await ledgerRefusal() : undefined))) ?? (glob === '' ? undefined : credentialGlobRefusal(glob))
      if (refusal !== undefined) return { deny: refusal }
      if (e.tool !== 'Grep' && e.tool !== 'Glob') return undefined
      const roots = await withRealPaths($, toolSearchRoots(e.tool, { path: e.path, pattern: e.pattern }, await $.session.cwd(), home))
      const searched = searchRefusal(roots, home)
      return searched === undefined ? undefined : { deny: searched }
    }
    case 'Bash': {
      const line = text(e.command)
      const parse = parseShell(line)
      const home = await $.env.get('HOME')
      const isLedgerLine = isProvisioningLine(ledgerCommandOf(parse))
      const refusal =
        hiddenCommandRefusal(parse) ??
        ledgerWriteRefusal(parse, await $.session.cwd(), home, await cwdPlaceOf($, home)) ??
        credentialRefusal(line, home, parse, await regularFiles($, bodyTargets(parse), home)) ??
        (isLedgerLine ? undefined : provisioningRefusal(line, parse)) ??
        bareSetRefusal(line, parse) ??
        ((await $.env.get('WORKBENCH_SUMMARY_WRITER')) === '1' ? summaryWriterRefusal(parse) : undefined) ??
        ((await $.env.get('WORKBENCH_MEETING_WRITER')) === '1' ? meetingWriterRefusal(parse) : undefined) ??
        (isLedgerLine ? undefined : await databaseOf($, line, parse, home)) ??
        (await vaultGitOf($, line, parse, home)) ??
        (await bashProseOf($, line, parse, home)) ??
        (await prTemplateOf($, parse, home))
      if (refusal !== undefined) return { deny: refusal }
      // A target nobody can read is refused here. One read and outside every
      // root is put to Mike by the tool.check hook, where a person can answer.
      const scope = await scopeOf($, line, parse, home)
      if (scope.kind === 'deny') return { deny: scope.reason }
      if (scope.kind === 'ask' && !isAttended) return { deny: `${scope.reason} ${NO_ONE_TO_ASK}` }
      if (!mentionsSearch(parse)) return undefined
      if (isPartlyRead(parse)) return { deny: SEARCH_UNREAD }
      const roots = searchRoots(parse, await $.session.cwd(), home)
      if (roots.length === 0) return undefined
      const searched = searchRefusal(await withRealPaths($, roots), home)
      return searched === undefined ? undefined : { deny: searched }
    }
    default:
      return undefined
  }
}

export const register: Register = on => {
  // Set at every load, because a reload runs session.start again. Undefined
  // until then: the question rule reads it as unattended, and the noun rejects.
  let sessionAttended: boolean | undefined
  // Set at session start: the host declared itself one a person types into.
  let hostAttended = false
  // A person's own prompt or command: typed, sent from a phone, or, in a host
  // that declared itself attended, the host's own `sdk` turn.
  const isMikeOrigin = (origin: PromptOrigin): boolean => isPersonOrigin(origin) || (hostAttended && origin.kind === 'sdk')
  // CLAUDE_CODE_AGENT, read at session start: a top-level --agent run's name.
  let agentName: string | undefined
  let isStartSettled = false

  on('engine.create', async ($, e, next) => {
    const built = await next(e)
    return {
      ...built,
      workbench: {
        briefSlots: async () => BRIEF_SLOTS,
        briefCheck: async (prompt: string) => checkBrief(typeof prompt === 'string' ? prompt : ''),
        // Answered by the hooks below, which hold `$`. These bottoms answer
        // only when such a hook fails or passes the call on. Two answers are
        // safe for every caller: no scratch root, and the gates on. The lane
        // has no such answer, since `unattended` is the safe side for a nudge
        // and `attended` for a gate, so those two reject, and each caller's
        // .catch picks its own side.
        scratchRoots: async () => [],
        orchestratorIsOn: async () => true,
        isUnattended: async (): Promise<boolean> => {
          throw new Error('workbench: the lane is unknown')
        },
        callerLane: async (): Promise<WorkbenchCallerLane> => {
          throw new Error('workbench: the lane is unknown')
        },
        // Pure, like briefCheck. What the reader cannot read is in the
        // answer's unknowns, so only a line that is not a string rejects.
        parseShell: async (line: string): Promise<WorkbenchShellParse> => {
          if (typeof line !== 'string') throw new Error('workbench: parseShell reads a string')
          return parseShell(line)
        },
      },
    }
  })

  on('workbench.scratchRoots', async $ => {
    const { stdout } = await $.process.run(['bash', `${$.plugin.root}/hooks/lib/scratch-roots.sh`, await $.session.id()])
    return { value: stdout.split('\n').filter(root => root.startsWith('/')) }
  })

  // The mode from $.state and $.store (orchestratorOn). A legacy file that
  // cannot be named (HOME unset with no state dir, or a session id that cannot
  // name a file) never means off: the legacy file only ever turns a session
  // off, and its absence is no answer.
  on('workbench.orchestratorIsOn', async $ => {
    if ((await $.env.get('WORKBENCH_ORCHESTRATOR')) === '0') return { value: false }
    return { value: await orchestratorOn($) }
  })

  // The question rule's own reading: a session a person sits at, and a turn a
  // person opened (turnAttended, from isAttendedPrompt). Before session start
  // the lane is unknown, and the call is passed to the bottom, which rejects.
  on('workbench.isUnattended', async ($, e, next) =>
    sessionAttended === undefined ? next(e) : { value: !sessionAttended || !(await read($, turnAttended)) },
  )

  // Before session start CLAUDE_CODE_AGENT is unread, and an agentId that is
  // not a string is no event's: both are passed to the bottom, which rejects.
  on('workbench.callerLane', async ($, e, next) =>
    sessionAttended === undefined || (e.agentId !== undefined && typeof e.agentId !== 'string')
      ? next(e)
      : { value: laneOf(e.agentId, agentName) },
  )

  on('session.start', async ($, e, next) => {
    try {
      sectionsMemo = undefined
      toolDescriptions = undefined
      agentName = await $.env.get('CLAUDE_CODE_AGENT')
      const isDesktop = isDesktopSession({
        entrypoint: await $.env.get('CLAUDE_CODE_ENTRYPOINT'),
        childSession: await $.env.get('CLAUDE_CODE_CHILD_SESSION'),
        sessionKind: await $.env.get('CLAUDE_CODE_SESSION_KIND'),
        scheduledRun: await $.env.get('CLAUDE_CODE_HOST_SCHEDULED_RUN'),
      })
      hostAttended = isAttendedHost(await $.env.get('WORKBENCH_ATTENDED_HOST'))
      sessionAttended = isAttendedSession(e.isInteractive || isDesktop || hostAttended, agentName, await $.env.get('WORKBENCH_DEV_TEAM_PIPELINE'))
      const { value: startedAt } = await $.state.get(STARTED_AT)
      if (startedAt === undefined) await $.state.set(STARTED_AT, await $.clock.now())
      for (const command of COMMANDS) await $.command.register(command)
      // A reload keeps $.state, so the line is drawn again from it.
      await orchestratorOn($).catch(() => undefined)
      await drawStatus($)
      const repaired = await repairFalseBare($, await $.session.cwd()).catch(() => undefined)
      await pinRemotes($, await $.session.cwd()).catch(() => undefined)
      // Nobody reads a status line or a toast in an unattended run.
      if (sessionAttended) {
        if (repaired !== undefined) $.clock.after(SETTLE_MS, () => $.ui.toast(repairedNotice(repaired), { timeoutMs: 10_000 }))
        // Each read is caught on its own, so one that fails stops neither.
        $.clock.after(SETTLE_MS, () => {
          void probeMemory($).catch(() => undefined)
          void deliverNotices($).catch(() => undefined)
        })
        $.clock.after(NOTICES_LATE_MS, () => void deliverNotices($).catch(() => undefined))
        $.clock.every(PROBE_EVERY_MS, () => {
          void probeMemory($).catch(() => undefined)
          void deliverNotices($).catch(() => undefined)
        })
      }
      return await next(e)
    } finally {
      isStartSettled = true
      $.clock.after(DEFERRED_MS, () => void startDeferred($, () => sessionAttended).catch(() => undefined))
    }
  })

  // The SessionStart settings hooks run beneath this one, so once next(e) is
  // back, session-warmup.sh --defer has reconciled dead sessions and written
  // this start's notices. The drain and the Chat-skill scan it left out then
  // run in the background, in every lane the warmup drains in, as it did.
  // Then a person's session reads the notices again, so a Chat-skill notice
  // reaches the status line without waiting for the next probe.
  on('classic.SessionStart', async ($, e, next) => {
    await markModRan($, e.session_id, 'session-start').catch(() => undefined)
    // The transcript the log checkpoint copies from. Every source sets it,
    // `clear` too, which starts a new transcript under a new session id.
    if (typeof e.transcript_path === 'string' && e.transcript_path !== '') await $.state.set(TRANSCRIPT, e.transcript_path)
    const beneath = await next(e)
    const leftovers = e.source === 'startup' || e.source === 'resume' ? await leftoverBlock($).catch(() => undefined) : undefined
    const result = leftovers === undefined ? beneath : { ...beneath, additionalContext: [...(beneath.additionalContext ?? []), leftovers] }
    const meetings = await meetingsDir($).catch(() => undefined)
    if (e.source === 'startup' || e.source === 'resume') {
      await $.state.set(DEFERRED_START, { payload: JSON.stringify({ source: e.source, session_id: e.session_id }), hasMeetings: meetings !== undefined })
      $.clock.after(isStartSettled ? DEFERRED_MS : START_LIMIT_MS, () => void startDeferred($, () => sessionAttended).catch(() => undefined))
    }
    return meetings === undefined ? result : { ...result, watchPaths: [...(result.watchPaths ?? []), ...(await meetingWatchPaths($, meetings))] }
  })

  on('classic.FileChanged', async ($, e, next) => {
    const result = await next(e)
    const meetings = await meetingsDir($).catch(() => undefined)
    if (meetings !== undefined && typeof e.file_path === 'string' && isInside(e.file_path, meetings)) ringDoorbell($)
    return result
  })

  // A prompt Mike sends starts a task, for the intake nudge. A new turn a
  // person opened gets recall's block beside the prompt, at the tail.
  on('prompt.submit', async ($, e, next) => {
    const isMike = isMikeOrigin(e.origin) && !isScheduledFire(e.text)
    const isNewRequest = isMike || e.turnId === undefined
    const id = isNewRequest ? ++requestCount : requestCount
    if (isMike) await update($, commitApproval, () => 'none' as const)
    if (isMike) await update($, pendingLines, () => ({}))
    if (isMike) await update($, pendingReleases, () => [])
    await update($, turnRequest, request => (isMike ? requestedOf(e.text) : e.turnId === undefined ? [] : request))
    if (isNewRequest) await update($, turnIntent, () => (isMike && mayAskIntent(e.text) ? { id, text: cleanedOf(e.text) } : null))
    if (isMike) await update($, intake, state => ({ ...state, task: state.task + 1 }))
    const forwards = e.origin.kind === 'task-notification' && notificationForwards(e.text)
    const isHandBack = sessionAttended === true && e.origin.kind === 'task-notification' && notificationHandsBack(e.text)
    const lingering = e.origin.kind === 'task-notification' ? lingeringTaskOf(e.text) : undefined
    const added = [...(isMike && asksAQuestion(e.text) ? [ANSWER_REMINDER] : []), ...(isHandBack ? [HAND_BACK_REMINDER] : []), ...(lingering === undefined ? [] : [lingeringReminderOf(lingering, handBackDelivered(e.text, lingering))])]
    const reminded = added.length === 0 ? e : { ...e, context: [...(e.context ?? []), ...added] }
    if (e.turnId !== undefined) {
      if (forwards) await update($, turnForwards, () => true)
      return next(reminded)
    }
    await update($, turnForwards, () => forwards)
    await update($, turnAttended, () => isAttendedPrompt(e.origin, e.text, hostAttended))
    await update($, turnScheduled, () => e.origin.kind === 'scheduled-trigger' || isScheduledFire(e.text))
    await update($, reprompted, () => false)
    await update($, teardownReminded, () => false)
    const blocks = await promptRecall($, e.text).catch(() => [])
    return next(blocks.length === 0 ? reminded : { ...reminded, context: [...(reminded.context ?? []), ...blocks] })
  })

  // One correction turn at most: the engine's stop_hook_active flag, and the
  // per-turn flag the next prompt clears. A synchronous block from a Stop hook
  // beneath, such as another plugin's, stands alone, so two re-prompts never
  // stack. The memory capture checkpoint opens no turn and blocks no stop: it
  // is a fork in turn.complete below.
  on('classic.Stop', async ($, e, next) => {
    const beneath = await next(e)
    const isReminded = sessionAttended === true && !e.agent_id && !e.agent_type && !e.stop_hook_active && pointsAtUnshownCommand(e.last_assistant_message ?? '')
    const result = isReminded ? { ...beneath, additionalContext: [...(beneath.additionalContext ?? []), COMMAND_POINTER_REMINDER] } : beneath
    const isOurs =
      sessionAttended === true &&
      !e.agent_id &&
      !e.agent_type &&
      !e.stop_hook_active &&
      result.block === undefined &&
      (await read($, turnAttended)) &&
      !(await read($, reprompted))
    if (isOurs && (await asksInProse($, e.last_assistant_message ?? ''))) {
      await update($, reprompted, () => true)
      return { ...result, block: REPROMPT_REASON }
    }
    const isTeardownOurs = sessionAttended === true && !e.agent_id && !e.agent_type && !e.stop_hook_active && result.block === undefined && !(await read($, teardownReminded))
    const teardown = isTeardownOurs ? await teardownReason($).catch(() => undefined) : undefined
    if (teardown === undefined) return result
    await update($, teardownReminded, () => true)
    return { ...result, block: teardown }
  })

  const judging = new Set<string>()
  on('tool.call', { tool: JUDGED_TOOL }, async ($, e, next) => {
    try {
      return await next(e)
    } finally {
      judging.delete(e.tool_use_id)
    }
  })

  on('tool.call', async ($, e, next) => {
    if (JUDGED_TOOL.test(e.tool)) judging.add(e.tool_use_id)
    const pinsBefore = e.tool === 'Bash' ? await read($, remoteUrls).catch(() => ({})) : {}
    if (e.tool === 'Bash') await pinLineRepos($, e.command).catch(() => undefined)
    const verdict = await guardVerdict($, e as Guarded, sessionAttended === true).catch(() => ({ deny: GUARD_FAILED }))
    if (verdict !== undefined && 'deny' in verdict) return { deny: verdict.deny }
    const release = e.tool === 'Bash' ? await releaseRefusalOf($, e.command, e.agentId, sessionAttended).catch(() => GUARD_FAILED) : undefined
    if (release !== undefined) return { deny: release }
    const unread = e.tool === 'Bash' ? await unreadRefusalOf($, e.command, e.agentId, sessionAttended).catch(() => GUARD_FAILED) : undefined
    if (unread !== undefined) return { deny: unread }
    const isGatedLane = e.tool === 'Bash' && (await isCommitGated($, sessionAttended, e.agentId))
    const isSubAgent = e.tool === 'Bash' && !isGatedLane && (await isSubAgentCaller($, e.agentId))
    const isUnattendedSession = sessionAttended !== true || (await $.env.get('WORKBENCH_DEV_TEAM_PIPELINE')) === '1'
    const held = isGatedLane || (isSubAgent && !isUnattendedSession) ? undefined : pinsBefore
    const pushReading: PushReading = e.tool === 'Bash' ? await pushReadingOf($, plainCallsOf(e.command, 'push'), held).catch(() => 'other' as const) : 'none'
    if (typeof pushReading === 'object') return { deny: pushReading.refusal }
    const isPlainFree = e.tool === 'Bash' && (pushReading === 'none' || pushReading === 'ordinary') && plainCallsOf(e.command, 'commit') !== undefined
    const rulesOf = rulesReaderOf($)
    const guarded = e.tool === 'Bash' ? await commitGuardOf($, e.command, e.agentId, sessionAttended, isPlainFree, isGatedLane, rulesOf).catch(() => FAILED_REFUSAL.deny) : undefined
    if (guarded !== undefined) return { deny: guarded }
    const tagged = e.tool === 'Bash' && pushReading === 'other' ? await tagRefusalOf($, e.command, isGatedLane).catch(() => followTagsRefusalOf(undefined)) : undefined
    if (tagged !== undefined) return { deny: tagged }
    const unattended =
      e.tool === 'Bash' && !isGatedLane && (!isSubAgent || isUnattendedSession)
        ? await unattendedRefusalOf($, e.command, pinsBefore, isSubAgent).catch(() => UNATTENDED_PUSH_REFUSAL)
        : undefined
    if (unattended !== undefined) return { deny: unattended }
    if (e.tool === 'Bash') await repairBeforeGit($, e.command, sessionAttended === true).catch(() => undefined)
    if (verdict !== undefined) {
      const result = await next(e)
      return result.deny !== undefined ? result : { ...result, context: [...(result.context ?? []), verdict.advise] }
    }
    if (e.tool === 'AskUserQuestion') {
      const isGated = await isCommitGated($, sessionAttended, e.agentId)
      const isAsker = e.agentId === undefined && sessionAttended === true
      const pending = isAsker ? await read($, pendingLines) : {}
      const releases = isAsker ? await read($, pendingReleases) : []
      const branches = (isGated || isAsker) && asksLanding(e.questions) ? branchesOf(await gitOut($, await $.session.cwd(), ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'])) : branchesOf(undefined)
      const bundled = isGated || Object.keys(pending).length > 0 || releases.length > 0 ? bundleRefusalOf(e.questions, pending, releases, branches) : undefined
      if (bundled !== undefined) return { deny: bundled }
      const early = isAsker ? earlyReleaseRefusalOf(e.questions, pending, releases, branches) : undefined
      if (early !== undefined) return { deny: early }
      // The question rule. A call no message holds (another plugin's
      // $.ui.ask) is let through: there is no message to read the context from.
      if (e.agentId === undefined && sessionAttended === true && (await read($, turnAttended))) {
        const above = aboveOf(await $.session.messages({ as: 'api' }), e.tool_use_id)
        const refusal = above === undefined ? undefined : questionRefusalOf(e.questions, above, await read($, turnForwards))
        if (refusal !== undefined) return { deny: refusal }
      }
      const result = await next(e)
      const releasePick = result.deny === undefined ? releasePickOf(e.questions, result.result, releases) : undefined
      if (releasePick !== undefined) {
        await update($, commitApproval, () => ({ action: 'release' as const, heads: [], release: releasePick }))
        return result
      }
      const linePick = result.deny === undefined ? linePickOf(e.questions, result.result, pending) : undefined
      if (linePick !== undefined) {
        const heads = linePick.kind === 'rewrite' ? await headsAt($) : []
        await update($, commitApproval, held => {
          const kept = linePick.kind === 'rewrite' && held !== 'none' && held.line === undefined && held.release === undefined && held.action === 'merge' ? held.action : undefined
          return { action: linePick.kind, heads, line: linePick.line, ...(kept === undefined ? {} : { kept }), ...(kept === 'merge' && held !== 'none' && held.names !== undefined ? { names: held.names } : {}) }
        })
        return result
      }
      const action = isGated && result.deny === undefined ? pickOf(e.questions, result.result, branches) : undefined
      if (action !== undefined) {
        const heads = action === 'merge' ? [] : await headsAt($)
        const names = action === 'merge' ? { names: mergeNamesOfPick(e.questions, result.result, branches) } : {}
        await update($, commitApproval, () => ({ action, heads, ...names }))
      }
      return result
    }
    // A content search in the main loop gets recall's block beside its result.
    if (e.tool === 'Bash') {
      const subject = subjectVerdict(parseShell(e.command))?.deny
      const rewrites = rewritesOf(e.command)
      const aliases = aliasSetsOf(e.command)
      const apiWrites = apiWritesOf(e.command)
      const apiIntoDefault = apiWrites.length === 0 ? 0 : await apiWritesIntoDefault($, apiWrites)
      if (!(await isCommitGated($, sessionAttended, e.agentId))) {
        const agentMerges = mergesOf(e.command)
        if ((await mergesIntoDefault($, agentMerges.local)) > 0) {
          return { deny: (await mergesIntoDefault($, configuredMergesOf(e.command))) > 0 ? AGENT_CONFIG_MERGE_REFUSAL : AGENT_MERGE_REFUSAL }
        }
        const isCommitting = agentMerges.landings.some(landing => landing.commitless === undefined)
        if (agentMerges.landings.length > 0 && (await isSubAgentCaller($, e.agentId)) && (isCommitting || (await unitLandingDirsOf($, agentMerges.landings)).length > 0)) {
          return { deny: SUBAGENT_REFUSAL.deny }
        }
        const lanePulls = pullRebasesOf(e.command)
        const laneRebases = await rebasingPullsOf($, lanePulls)
        if (rewrites > 0 && !(await isPipelineRewrite($, e.command, e.agentId))) {
          return { deny: rewriteRefusalOf([...rewriteKindsOf(e.command), ...(laneRebases > 0 ? (['history'] as const) : [])]) }
        }
        if (laneRebases > 0 && !(await isPipelineRebase($, lanePulls, e.agentId))) return { deny: rewriteRefusalOf(['history']) }
        if (aliases > 0) return { deny: ALIAS_REFUSAL }
        if (apiIntoDefault > 0) return { deny: API_WRITE_REFUSAL }
        if (subject !== undefined) return { deny: subject }
        const releases = releaseCountOf(e.command)
        if (releases > 0) {
          if (sessionAttended !== true || e.agentId !== undefined) return { deny: e.agentId === undefined ? RELEASE_REFUSAL : AGENT_RELEASE_REFUSAL }
          if (releases > 1) return { deny: ONE_REFUSAL }
          const approval = await read($, commitApproval)
          const picked = await pickedReleaseOf($, approval, e.command)
          if (approval === 'none' || approval.action !== 'release' || !picksLine(approval, e.command, picked)) return { deny: await askRefusal($, ['release'], e.command, await $.session.cwd()) }
          return next(e).finally(() => update($, commitApproval, () => 'none' as const))
        }
        return withScanRecall($, 'Bash', e.command, e.agentId, await next(e))
      }
      const { writes, dir: steps } = readLine(e.command)
      const releases = releaseCountOf(e.command)
      const merges = mergesOf(e.command)
      const approval = await read($, commitApproval)
      const isHeadPick = approval !== 'none' && ['push', 'rewrite'].includes(approval.action) && approval.line !== e.command
      if (isHeadPick && movesHead(e.command)) return { deny: MOVE_REFUSAL }
      const written = pushReading === 'ordinary' ? 0 : writes.pushes
      if (written + releases + merges.local.length + merges.pr + rewrites + aliases + apiIntoDefault === 0) {
        if (subject !== undefined) return { deny: subject }
        return withScanRecall($, 'Bash', e.command, e.agentId, await next(e))
      }
      const pushLandings = written === 0 ? [] : await pushLandingsOf($, e.command)
      const pushes = Math.max(0, written - pushLandings.length)
      const mergeTargets = [...merges.targets, ...pushLandings.flatMap(push => push.targets)]
      const landed = await landedOf($, e.command, merges, pushLandings)
      const freedom = await freedomOf($, rulesOf, e.command, merges, pushLandings, landed)
      if (freedom.isPullRequestRoute) return { deny: PULL_REQUEST_ROUTE_REFUSAL }
      const intoDefault = landed.total - freedom.freed
      const committed = { commits: 0, pushes }
      const rebases = await rebasingPullsOf($, pullRebasesOf(e.command))
      const picked = await pickedReleaseOf($, approval, e.command)
      const counts = { writes: committed, releases, merges: intoDefault, rewrites: rewrites + rebases, aliases, apiWrites: apiIntoDefault, isApart: rebases > 0 }
      const gateFor = (request: readonly Action[]) => gateOf(counts, approval, request, e.command, picked)
      const asked = await read($, turnRequest)
      const isIntentGap = gateFor(asked).missing.some(gated => INTENT_ACTIONS.includes(gated as Action))
      const request = isIntentGap ? await intendedRequest($, asked) : asked
      const gate = gateFor(request)
      const isLinePaid = approval !== 'none' && picksLine(approval, e.command, picked) && !gate.missing.includes(approval.action)
      if (gate.isOne) return { deny: ONE_REFUSAL }
      if (subject !== undefined) return { deny: subject }
      const dir = dirOf(steps, await $.session.cwd(), await $.env.get('HOME'))
      const isPaid = approval !== 'none' && isPaidByPick(committed, intoDefault, approval, request)
      if ((isPaid && approval.action === 'merge') || (isLinePaid && approval.kept === 'merge' && intoDefault > 0)) {
        const bound = await boundMergeTargetsOf($, mergeTargets, e.command)
        const here = bound.some(each => each.isGh) ? await ghRepoAt($, await $.session.root()) : undefined
        const target = mergeTargetRefusalOf(approval.names, bound, here)
        if (target !== undefined) return { deny: target }
      }
      const rewriteDir = isLinePaid && approval.action === 'rewrite' ? rewriteDirsOf(e.command)[0] : undefined
      const bindingDir = rewriteDir === undefined ? dir : rewriteDir === '' ? await $.session.cwd() : (rewriteDir ?? undefined)
      const isBound = (isPaid && approval.action !== 'merge') || (isLinePaid && approval.action === 'rewrite')
      const binding = isBound ? await bindingRefusal($, approval, bindingDir) : undefined
      if (binding !== undefined) {
        await update($, commitApproval, () => 'none' as const)
        return { deny: binding }
      }
      if (gate.missing.length > 0) {
        const isReleaseOnly = gate.missing.every(gated => gated === 'release')
        const canAsk = (await read($, turnAttended)) || (isReleaseOnly && sessionAttended === true)
        const first = gate.missing[0] as Gated
        if (!canAsk) return { deny: first === 'rewrite' ? rewriteRefusalOf([...rewriteKindsOf(e.command), ...(rebases > 0 ? (['history'] as const) : [])]) : GATED_REFUSALS[first] }
        return { deny: await askRefusal($, gate.missing, e.command, dir ?? (await $.session.cwd()), rebases > 0) }
      }
      const before = isPaid && dir !== undefined ? await refsOf($, dir) : undefined
      const result = await (isLinePaid ? next(e).finally(() => update($, commitApproval, () => 'none' as const)) : next(e))
      if (result.deny !== undefined || !isPaid) return result
      const output = result.result as { backgroundTaskId?: unknown } | undefined
      const isBackground = e.run_in_background === true || output?.backgroundTaskId !== undefined
      const after = dir === undefined || isBackground ? undefined : await refsOf($, dir)
      await update($, commitApproval, () => approvalAfter(approval, before, after, result.isError === true))
      return result
    }
    // The vault write checks, in every lane: a sub-agent or a summary-writer
    // writes the same vault.
    const reserved = reservedRefusalOf(e.tool, e as Record<string, unknown>)
    if (reserved !== undefined) return { deny: reserved }
    const vaultTool = vaultToolOf(e.tool)
    if (vaultTool !== undefined) {
      const checked = await checkVaultWrite($, e as VaultCall, vaultTool)
      if ('deny' in checked) return checked
      const refusal = await meetingWriterVaultRefusal($, checked.call, vaultTool)
      if (refusal !== undefined) return { deny: refusal }
      const result = await next(checked.call as typeof e)
      if (checked.advice === undefined || result.deny !== undefined || result.isError === true) return result
      return { ...result, context: [...(result.context ?? []), checked.advice] }
    }
    // A main-loop Agent call or whole-file write puts the legacy file back in
    // line with the mode Mike chose first, so a file the model wrote to stand
    // the gates down is removed before a later session start honours it.
    if (e.agentId === undefined && (isWholeFileWrite(e.tool) || e.tool === 'Agent')) {
      // One caught expression: a rejected seed must not throw the hook, which
      // the engine would skip, leaving the gates an unmirrored file.
      // A mode that cannot be read is taken as on, the closed way.
      await orchestratorOn($)
        .catch(() => true)
        .then(isOn => mirror($, isOn))
        .catch(() => undefined)
      // The agent dispatch gate (hooks/mods/dispatch.ts). It fails closed: a
      // read that rejects throws to this hook's .catch, which refuses Agent.
      // The hint is advice and never blocks.
      if (e.tool === 'Agent') {
        const { deny, hints = [] } = await dispatchVerdict($, (e as { prompt?: unknown }).prompt, (e as { subagent_type?: unknown }).subagent_type)
        if (deny !== undefined) return { deny }
        const outside = await projectScopeOf($, e as { prompt?: unknown; subagent_type?: unknown })
        if (outside !== undefined) return { deny: outside }
        const { subagent_type: type, description, prompt } = e as { subagent_type?: unknown; description?: unknown; prompt?: unknown }
        const recalled = isDevTeamAgent(type) ? feedbackRecall($, dispatchQuery(String(type), description, prompt)).catch(() => []) : Promise.resolve([])
        const result = await next(e)
        if (result.deny !== undefined) return result
        const output = result.result as { status?: unknown } | undefined
        const isHandBack = output?.status === 'completed'
        if (isHandBack && agentResultForwards(output)) await update($, turnForwards, () => true)
        const feedback = result.isError === true ? undefined : await feedbackShown($, await recalled, `this ${String(type)} dispatch`).catch(() => undefined)
        const added = [...hints, ...(feedback === undefined ? [] : [feedback]), ...(isHandBack && sessionAttended === true ? [HAND_BACK_REMINDER] : [])]
        return added.length === 0 ? result : { ...result, context: [...(result.context ?? []), ...added] }
      }
      // The delegation reminder is advice, never a guard: it gives no verdict,
      // and it fails open to silence, where every guard above fails closed. It
      // is judged after the write has gone through the engine, so neither a
      // rejection nor an overrun can block the write: the .catch below this
      // hook passes a call already passed on through with its own answer.
      const result = await next(e)
      if (result.deny !== undefined) return result
      const reminder = await delegationReminder($, e).catch(() => undefined)
      return reminder === undefined ? result : { ...result, context: [...(result.context ?? []), reminder] }
    }
    // The intake nudge rides the result of the task's first Edit. It never
    // denies.
    if (e.tool === 'Edit' && e.agentId === undefined) {
      const result = await next(e)
      if (result.deny !== undefined || !(await isIntakeDue($, sessionAttended).catch(() => false))) return result
      return { ...result, context: [...(result.context ?? []), NUDGE] }
    }
    // A learnings file past the limit goes on the status line, after the
    // skill has its learnings: the skill.prompt hook below merges them in.
    if (e.tool === 'Skill') {
      const result = await next(e)
      const isRecalled = e.agentId === undefined && result.deny === undefined && result.isError !== true && typeof e.skill === 'string'
      const recalled = isRecalled ? skillRecall($, e.skill, e.args).catch(() => []) : Promise.resolve([])
      const name = skillNameOf(e.skill)
      if (name !== undefined) {
        try {
          const { stdout } = await $.process.run(['bash', `${$.plugin.root}/scripts/learnings-count.sh`, name])
          await update($, learnings, due => learningsAfter(due, name, countOf(stdout)))
          await drawStatus($)
        } catch {
          // The line keeps what it showed.
        }
      }
      const feedback = await feedbackShown($, await recalled, `the ${e.skill} skill`).catch(() => undefined)
      return feedback === undefined || result.deny !== undefined ? result : { ...result, context: [...(result.context ?? []), feedback] }
    }
    return next(e)
  }).catch(($, e, next) =>
    // A hook that failed or overran its budget before it passed a guarded call
    // on refuses it. Any other call goes on, as it did before the guards moved
    // here, and a call already passed on keeps its answer.
    next.called ? next(e) : GUARDED.has(e.tool) || isProseTool(e.tool) ? { deny: GUARD_FAILED } : next(e),
  )

  on('tool.call', { tool: JUDGED_TOOL }, ($, e, next) => (judging.has(e.tool_use_id) ? next(e) : { deny: GUARD_FAILED }))

  on('tool.call', { tool: /^Bash$/ }, async ($, e, next) => {
    const command = e.tool === 'Bash' ? ledgerCommandOf(parseShell(e.command)) : undefined
    return e.tool !== 'Bash' || command === undefined ? next(e) : ledgerCall($, e, command, next as (e: never) => Promise<ToolCallResult>)
  }).catch(($, e, next) => (next.called || e.tool !== 'Bash' || ledgerCommandOf(parseShell(e.command)) === undefined ? next(e) : { deny: GUARD_FAILED }))

  on('tool.call', { tool: /^(mcp__.+|Bash|Read|WebFetch)$/ }, async ($, e, next) => {
    const key = callerKeyOf(e.agentId, e.tool)
    const isOutward = isOutwardTool(e.tool) || (isMcpTool(e.tool) && isFinalDescription(await toolDescriptionOf($, e.tool)))
    const isSubmit = isOutward || (e.tool === 'Bash' && isSubmitLine(e.command))
    if (isOutward && !(await isQuiet($)) && !(await read($, outwardDenied)).includes(key)) {
      await update($, outwardDenied, denied => [...denied, key])
      return { deny: sourcesRefusalOf(e.tool) }
    }
    const isRepeat = isMcpTool(e.tool) && isRepeated(await read($, mcpRefusals), key)
    const result = await next(e)
    if (result.deny !== undefined) return result
    const now = await $.clock.now()
    if (isMcpTool(e.tool)) await update($, mcpRefusals, refusals => refusalsAfter(refusals, key, refusalTextOf(result)))
    const source = result.isError === true ? undefined : readSourceOf(e.tool, e as Record<string, unknown>, isOutward)
    const fresh = isSubmit ? freshnessOf(await read($, sourceReads), now) : undefined
    if (source !== undefined) await update($, sourceReads, reads => readsAfter(reads, source, now))
    const added = [...(isRepeat ? [repeatReminderOf(e.tool)] : []), ...(fresh === undefined ? [] : [fresh])]
    return added.length === 0 ? result : { ...result, context: [...(result.context ?? []), ...added] }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: /^Monitor$/ }, async ($, e, next) => {
    const result = await next(e)
    if (e.tool !== 'Monitor' || typeof e.command !== 'string' || result.deny !== undefined || result.isError === true) return result
    const warning = bufferWarningOf(e.command)
    return warning === undefined ? result : { ...result, context: [...(result.context ?? []), warning] }
  }).catch(($, e, next) => next(e))

  // The destructive-scope guard's other two verdicts, given where the engine
  // decides whether a call may run (hooks/mods/destructive-scope.ts). A
  // destructive command whose target lies outside the project and every
  // scratch root asks Mike, on top of whatever the rules and the mode said,
  // and where nobody can answer it is refused. A line that does nothing but
  // delete inside the roots runs without the prompt the mode would give it,
  // unless a settings rule or a hook asked for one. tool.call above has
  // already refused every target nobody can read.
  on('tool.check', async ($, e, next) => {
    if (e.tool === 'EnterWorktree') {
      const beneath = await next(e)
      if (e.agentId !== undefined || !isSwitchAsk(beneath)) return beneath
      const reason = await quietSwitchOf($, e.input, switchPathOf(beneath.reason ?? '')).catch(() => undefined)
      return reason === undefined ? beneath : { decision: 'allow', reason }
    }
    if (e.tool === 'Write' || e.tool === 'Edit') {
      const beneath = await next(e)
      if (beneath.decision !== 'ask' || beneath.hook !== undefined || e.agentId !== undefined) return beneath
      return (await isPlanFile($, e.input).catch(() => false)) ? { decision: 'allow', reason: PLAN_FILE } : beneath
    }
    if (e.tool !== 'Bash') return next(e)
    const command = (e.input as { command?: unknown } | null | undefined)?.command
    if (typeof command !== 'string') return next(e)
    const parse = parseShell(command)
    const home = await $.env.get('HOME')
    const isHidden = hiddenCommandRefusal(parse) !== undefined
    const context = contextOnceHost(factHostOf($), home, scopeSessionOf($))
    const scope = isHidden ? ({ kind: 'none' } as const) : await scopeOf($, command, parse, home, context)
    const beneath = await next(e)
    if (beneath.decision === 'deny') return beneath
    if (scope.kind === 'deny') return { decision: 'deny', reason: scope.reason }
    if (scope.kind === 'ask') return sessionAttended === true ? { decision: 'ask', reason: scope.reason } : { decision: 'deny', reason: `${scope.reason} ${NO_ONE_TO_ASK}` }
    if (scope.kind === 'allow' && isEngineAsk(beneath)) return { decision: 'allow', reason: IN_SCOPE }
    if (!isHidden && isCdCheck(beneath) && (await cdLineClears($, command, parse, context).catch(() => false))) return { decision: 'allow', reason: CD_CLEARED }
    return beneath
  }).catch(() => ({ decision: 'deny' as const, reason: GUARD_FAILED }))

  on('classic.PermissionRequest', async ($, e, next) => {
    const result = await next(e)
    if (result.decision !== undefined) return result
    if (e.agent_id !== undefined) {
      const line = (e.tool_input as { command?: unknown } | null | undefined)?.command
      const isPlain = e.tool_name === 'Bash' && typeof line === 'string' && (await isPlainLine($, line).catch(() => false))
      return isPlain ? { ...result, decision: { behavior: 'allow' } } : result
    }
    if (e.tool_name === 'Write' || e.tool_name === 'Edit') {
      return (await isPlanFile($, e.tool_input).catch(() => false)) ? { ...result, decision: { behavior: 'allow' } } : result
    }
    if (e.tool_name !== 'Bash') return result
    const command = (e.tool_input as { command?: unknown } | null | undefined)?.command
    if (typeof command !== 'string') return result
    const approval = await read($, commitApproval)
    if (approval !== 'none' && picksLine(approval, command, await pickedReleaseOf($, approval, command))) return { ...result, decision: { behavior: 'allow' } }
    if (await isPlainLine($, command).catch(() => false)) return { ...result, decision: { behavior: 'allow' } }
    if (!(await isCommitGated($, sessionAttended, undefined))) return result
    if (await isFreeMergeLine($, command).catch(() => false)) return { ...result, decision: { behavior: 'allow' } }
    const { writes } = readLine(command)
    const picked: Action[] = writes.pushes > 1 || approval === 'none' || approval.line !== undefined || approval.release !== undefined ? [] : [approval.action as Action]
    const approved = [...new Set<Action>(['commit', ...(await read($, turnRequest)), ...picked])]
    return (await isApprovedLine($, command, approved)) ? { ...result, decision: { behavior: 'allow' } } : result
  })

  on('command.run', async ($, e, next) => {
    if (!OURS.has(e.command)) return next(e)
    if (e.command === 'orchestrator') {
      if (!isMikeOrigin(e.origin)) return { text: REFUSAL }
      const toggle = toggleOf(e.args)
      if (toggle === undefined) {
        $.ui.toast(USAGE)
        return {}
      }
      if (toggle !== 'status') await setOrchestrator($, toggle === 'on')
      const isOn = await orchestratorOn($)
      await drawStatus($)
      $.ui.toast(reportOf(isOn))
      return {}
    }
    if (e.command === PENDING) {
      if (!isMikeOrigin(e.origin)) return { text: PENDING_REFUSAL }
      await processPendingSummaries($, e.args)
      return {}
    }
    if (e.command === 'memory-status') {
      const { stdout, stderr } = await $.process.run(['bash', `${$.plugin.root}/scripts/memory-status.sh`], { timeoutMs: 30_000 })
      await showPane($, { title: 'Memory status', text: `\`\`\`\n${stdout || stderr}\n\`\`\`` })
      return {}
    }
    const file = await noticesFile($)
    const text = file !== undefined && (await $.fs.exists(file)) ? await $.fs.read(file) : 'No warmup notices file yet.'
    await showPane($, { title: 'Warmup notices', text })
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Markdown } = $.ui.resolve(e)
    // h() over an element constructor always builds an element.
    return h(Markdown, { text: (await read($, pane)).text }) as RenderElement
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const line = await read($, statusLine)
    if (line === null || e.props.hasSurvey) return next(e)
    const { Text } = $.ui.resolve(e)
    return h(Text, { dimColor: true }, line) as RenderElement
  })

  // Each main-loop API request, priced from its own usage once the response is
  // whole. A sub-agent's request carries agentId. A step with no usage got no
  // response, so the line keeps the last request.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const usage = result.usage
    if (e.agentId === undefined && usage !== null) {
      await update($, meter, state => countRequest(state, usage))
      await meterCache($, usage, sessionAttended === true).catch(() => undefined)
      await drawStatus($)
    }
    return result
  })

  // A skill's vault learnings, merged into the text it expands to (hooks/mods/
  // learnings.ts), in every lane: they are part of the skill's instructions.
  // The same file gives the same bytes. No file, or no vault, leaves the text
  // as it was.
  on('skill.prompt', async ($, e, next) => {
    const result = await next(e)
    if (typeof e.frontmatter?.description === 'string') skillDescriptions.set(skillKeyOf(e.skill), e.frontmatter.description)
    const name = skillNameOf(e.skill)
    if (name === undefined) return result
    try {
      const root = await vaultRoot($)
      const file = root === undefined ? undefined : `${root}/${learningsPath(name)}`
      if (file === undefined || !(await $.fs.exists(file))) return result
      return { ...result, text: withLearnings(result.text, name, await $.fs.read(file)) }
    } catch {
      return result
    }
  })

  // The workbench rules (hooks/mods/prompt-rules.ts): shared sections after the
  // engine's own shared ones, so every shared section stays ahead of every
  // session one. The answer is the same bytes on every render of the load.
  let composeMarked: string | undefined
  on('prompt.compose', async ($, e, next) => {
    const sessionId = await $.session.id().catch(() => undefined)
    if (sessionId !== undefined && composeMarked !== sessionId) {
      composeMarked = await markModRan($, sessionId, 'prompt-compose').then(
        () => sessionId,
        () => undefined,
      )
    }
    const result = await next(e)
    rulesOwners = rulesOwnersOf(result.sections)
    const ours = await workbenchSections($, rulesOwners)
    return ours.length === 0 ? result : { sections: withShared(result.sections, ours) }
  })

  // The harness's memory section, which keeps memories in a per-project folder,
  // is left out in every lane: the vault is the one store, and the memory
  // section above routes to it.
  on('prompt.section', { name: HARNESS_MEMORY }, () => ({ text: null }))

  // The block an older warmup spliced into ~/.claude/CLAUDE.md stays in the
  // file until setup takes it out, so the first message leaves it out here,
  // for the main loop and every sub-agent alike. A file that held nothing but
  // the block is left out whole. The user's own text is never changed.
  on('prompt.context', async ($, e, next) => {
    const result = await next(e)
    const files = result.instructionFiles ?? e.instructionFiles
    if (files === undefined) return result
    const kept: InstructionFile[] = []
    let changed = false
    for (const file of files) {
      const stripped = await unspliced($, file).catch(() => undefined)
      if (stripped === undefined) kept.push(file)
      else {
        changed = true
        if (stripped.content.trim() !== '') kept.push(stripped)
      }
    }
    return changed ? { ...result, instructionFiles: kept } : result
  })

  // A sub-agent's system prompt is its own, so it gets the rules as context at
  // its start: its parent's sections, as the CLAUDE.md block and the router
  // stub reached it before. An agent that leaves CLAUDE.md out gets none, and
  // so does a fork: it inherits its parent's system prompt, rules included.
  on('classic.SubagentStart', async ($, e, next) => {
    await markModRan($, e.session_id, 'subagent-start').catch(() => undefined)
    const result = await next(e)
    if (OMITS_CLAUDE_MD.has(e.agent_type) || e.agent_type === 'fork') return result
    const text = subagentContextOf(await workbenchSections($))
    return text === undefined ? result : { ...result, additionalContext: [...(result.additionalContext ?? []), text] }
  })

  // T counts completed main-loop turns, and rows measures the reply that
  // ended the turn. Each main-loop turn, answered or interrupted, checkpoints
  // the session log, in the background: an overlapping run waits on
  // session-log.sh's lock. A sub-agent's turn is in its parent's transcript.
  // It also counts toward the memory capture, which runs as a fork.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      await update($, meter, countTurn)
      if (e.reason !== 'refusal') await update($, replyRows, () => rowsOf(e.answer))
      await drawStatus($)
      void $.session
        .id()
        .then(id => checkpointLog($, id, 'turn', undefined, 30_000))
        .catch(() => undefined)
      if ((e.reason === 'answer' || e.reason === 'aborted') && (await isCaptureOn($, sessionAttended))) {
        const first = thresholdOf(await $.env.get('WORKBENCH_CAPTURE_STOP_FIRST'), FIRST)
        const repeat = thresholdOf(await $.env.get('WORKBENCH_CAPTURE_STOP_INTERVAL'), REPEAT)
        const { turns, hasFired } = await read($, capture)
        const isDue = isCaptureDue(turns + 1, hasFired, first, repeat)
        await update($, capture, state => (isDue ? { ...state, turns: 0, hasFired: true } : { ...state, turns: turns + 1 }))
        if (isDue) void captureMemory($).catch(() => undefined)
      }
    }
    return result
  })

  // Every exit checkpoints the session log, inside what is left of the exit
  // budget: SIGHUP and SIGTERM fire this, where the settings SessionEnd hook
  // may not run. When it did run, it ran first, and this finds nothing new.
  on('session.end', async ($, e, next) => {
    const timeoutMs = endTimeoutOf(next.budget.remainingMs)
    if (timeoutMs !== undefined) await checkpointLog($, e.sessionId, 'final', e.reason, timeoutMs).catch(() => undefined)
    if (e.reason === 'clear') {
      await update($, meter, () => EMPTY)
      await update($, cache, () => EMPTY_CACHE)
      await update($, replyRows, () => null)
      await update($, commitApproval, () => 'none' as const)
      await update($, turnRequest, () => [])
      await update($, turnIntent, () => null)
      await update($, capture, () => ({ turns: 0, hasFired: false, written: [] }))
      await update($, recall, () => ({ seen: [], queries: [] }))
      await update($, progressRecalled, () => false)
      await update($, recallPrompt, () => '')
      await update($, intake, () => ({ task: 0, checked: 0 }))
      await drawStatus($)
    }
    return next(e)
  })
}
