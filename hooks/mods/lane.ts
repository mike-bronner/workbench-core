// Who is at the other end of a turn. The question rule enforces only where Mike
// is there to answer AskUserQuestion. Everywhere else a re-prompt or a refusal
// would loop, because nobody can answer the dialog.
//
// Three levels, each with its own signal:
//
//   session   isInteractive is false for `claude -p` and the SDK. A top-level
//             `claude -p --agent` run (the Index pipeline) also sets
//             CLAUDE_CODE_AGENT. bin/dispatch-agent.sh exports
//             WORKBENCH_DEV_TEAM_PIPELINE=1, which is read as a backstop.
//   turn      The prompt that opened the turn: its origin, and the
//             `<scheduled-task ` wrapper a scheduled fire carries, since a
//             desktop scheduled task can run in a session that looks
//             interactive.
//   loop      A sub-agent's tool.call carries agentId, and its Stop is a
//             SubagentStop. A Stop from a top-level --agent run carries
//             agent_type.
//
// Every unknown reads as unattended, so the rule never fires on a guess.
//
// $.workbench.isUnattended() and callerLane() answer from these same functions,
// so the question rule and every dependent plugin read one lane definition.
//
// Pure functions only: the engine follows `$` into no imported function, so the
// hooks that read the signals live in hooks/register.ts.

import type { PromptOrigin } from 'claude-code'

import type { WorkbenchCallerLane } from '../../types'

// The prompt origins that open a turn a person in an interactive session
// answers: what they typed or clicked, and a background task's notification. A
// peer, a channel, an SDK host, or a scheduled trigger opens a turn nobody may
// be watching, so it is left out.
const ATTENDED_ORIGINS: ReadonlySet<PromptOrigin['kind']> = new Set([
  'composer',
  'bridge',
  'auto-continuation',
  'task-notification',
])

export const isScheduledFire = (text: string): boolean => text.trimStart().startsWith('<scheduled-task ')

// An SDK host a person types into, which declares itself by setting
// WORKBENCH_ATTENDED_HOST to its name when it starts Claude. Herdr's agent-chat
// is one: a chat pane Mike types into, which the engine sees only as an SDK
// session with `sdk` turns. Only a name listed here counts, so a scripted SDK
// run stays unattended unless it sets one of these names on purpose.
export const ATTENDED_HOSTS: ReadonlySet<string> = new Set(['herdr-agent-chat'])

export const isAttendedHost = (host: string | undefined): boolean => host !== undefined && ATTENDED_HOSTS.has(host)

// In an attended host's session, the host's own `sdk` turn is the person's
// message, so it counts as attended too. A scheduled fire never does.
export const isAttendedPrompt = (origin: PromptOrigin, text: string, isHostAttended = false): boolean =>
  (ATTENDED_ORIGINS.has(origin.kind) || (isHostAttended && origin.kind === 'sdk')) && !isScheduledFire(text)

export const isAttendedSession = (isInteractive: boolean, agent: string | undefined, pipeline: string | undefined): boolean =>
  isInteractive && !agent && pipeline !== '1'

export type SessionHost = {
  entrypoint: string | undefined
  childSession: string | undefined
  sessionKind: string | undefined
  scheduledRun: string | undefined
}

export const isDesktopSession = (host: SessionHost): boolean =>
  host.entrypoint === 'claude-desktop' && !host.childSession && !host.sessionKind && !host.scheduledRun

// Who makes a call, from the agentId the call's event carries and the session's
// CLAUDE_CODE_AGENT. A sub-agent's events carry agentId. A top-level
// `claude -p --agent` run carries none, and is told apart by CLAUDE_CODE_AGENT.
export const laneOf = (agentId: string | undefined, agent: string | undefined): WorkbenchCallerLane =>
  agentId ? 'sub-agent' : agent ? 'top-level-agent' : 'main'
