import { formatTimestamp, parseTimestamp, type TurnContract } from '@lens/domain'
import { DiagramSpecSchema, diagramProblems, MARKER_TYPES, type MessageAction } from '@lens/schemas'
import { z } from 'zod'
import type { ModelTool } from '../../ai/companion-model'
import type { PriorStudyItem } from '../memory/prior-study'

/**
 * Narrow, typed tools the companion may call (spec §60: never unrestricted app control).
 * Tools are side effects next to the text answer; there is no continuation round (ADR-005).
 */
export const SEEK_VIDEO_TOOL: ModelTool = {
  name: 'seek_video',
  description:
    'Move the video to a moment. Use when the user asks to go/return to a part, or when replaying a specific moment clearly helps. Set auto=true only if the user explicitly asked to go there; otherwise it is shown as a suggestion.',
  parameters: {
    type: 'object',
    properties: {
      time: { type: 'string', description: 'Timestamp from the provided context, formatted m:ss or h:mm:ss.' },
      reason: { type: 'string', description: 'Why this moment, in a few words, in the user language.' },
      auto: { type: 'boolean' },
    },
    required: ['time', 'reason', 'auto'],
    additionalProperties: false,
  },
}

const SeekArgsSchema = z.object({ time: z.string(), reason: z.string().max(300), auto: z.boolean() })

export const CREATE_MARKER_TOOL: ModelTool = {
  name: 'create_marker',
  description:
    'Add a marker to the video timeline. Use when the user asks to mark or save something, or, rarely, for a key concept they will want to find again. At most one per answer.',
  parameters: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: [...MARKER_TYPES] },
      title: { type: 'string', description: 'Short title (max ~8 words) in the user language.' },
      time: {
        type: ['string', 'null'],
        description: 'Timestamp m:ss or h:mm:ss from the context, or null for the current position.',
      },
    },
    required: ['type', 'title', 'time'],
    additionalProperties: false,
  },
}

const MarkerArgsSchema = z.object({
  type: z.enum(MARKER_TYPES),
  title: z.string().trim().min(1).max(200),
  time: z.string().nullable(),
})

// Strict structured outputs support no string-length keywords (only pattern/format):
// lengths are enforced by zod on the server, which clips instead of rejecting.
const str = () => ({ type: 'string' })
const nullableStr = () => ({ type: ['string', 'null'] })
const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

/** Spec §19 level 1 / §45: typed diagram specs rendered by the app as controlled SVG. */
export const RENDER_DIAGRAM_TOOL: ModelTool = {
  name: 'render_diagram',
  description:
    'Show a small diagram next to your answer when structure explains better than words: flows (auth flows, trust boundaries via groups, causal chains), sequences (protocol messages), timelines, role×permission matrices, side-by-side comparisons. Keep it minimal. Still write 1–2 sentences of text.',
  parameters: obj({
    diagram: {
      anyOf: [
        obj({
          kind: { type: 'string', enum: ['flow'] },
          title: str(),
          direction: { type: 'string', enum: ['down', 'right'] },
          nodes: { type: 'array', maxItems: 14, items: obj({ id: str(), label: str(), group: nullableStr() }) },
          edges: { type: 'array', maxItems: 20, items: obj({ from: str(), to: str(), label: nullableStr() }) },
          groups: { type: 'array', maxItems: 4, items: obj({ id: str(), label: str() }) },
        }),
        obj({
          kind: { type: 'string', enum: ['sequence'] },
          title: str(),
          actors: { type: 'array', maxItems: 5, items: str() },
          steps: { type: 'array', maxItems: 12, items: obj({ from: str(), to: str(), label: str() }) },
        }),
        obj({
          kind: { type: 'string', enum: ['timeline'] },
          title: str(),
          events: { type: 'array', maxItems: 10, items: obj({ when: str(), label: str(), detail: nullableStr() }) },
        }),
        obj({
          kind: { type: 'string', enum: ['matrix'] },
          title: str(),
          rows: { type: 'array', maxItems: 8, items: str() },
          columns: { type: 'array', maxItems: 6, items: str() },
          cells: { type: 'array', maxItems: 8, items: { type: 'array', maxItems: 6, items: str() } },
        }),
        obj({
          kind: { type: 'string', enum: ['comparison'] },
          title: str(),
          items: { type: 'array', maxItems: 3, items: str() },
          dimensions: { type: 'array', maxItems: 7, items: obj({ name: str(), values: { type: 'array', maxItems: 3, items: str() } }) },
        }),
      ],
    },
  }),
}

/** Validates a diagram against the contract and its structural rules. */
export function interpretDiagram(call: ToolCall): ToolResult {
  let raw: unknown
  try {
    raw = JSON.parse(call.arguments)
  } catch {
    return { ok: false, error: 'arguments are not valid JSON' }
  }
  const parsed = z.object({ diagram: DiagramSpecSchema }).safeParse(raw)
  if (!parsed.success) return { ok: false, error: 'invalid diagram spec' }
  const problems = diagramProblems(parsed.data.diagram)
  if (problems.length > 0) return { ok: false, error: problems.join('; ') }
  return { ok: true, action: { type: 'diagram', diagram: parsed.data.diagram } }
}

/**
 * Spec §42 step 7: offer to reopen a video studied before. The model only names a label
 * from <prior_study>; the server resolves it, so the model never invents video ids.
 */
export const OFFER_REOPEN_TOOL: ModelTool = {
  name: 'offer_reopen',
  description:
    'Offer to reopen a video the user studied before, at the moment related to this conversation. Use a label from <prior_study> (S1, S2…), only when going back there would genuinely help.',
  parameters: obj({ source: str(), reason: str() }),
}

export function interpretReopen(call: ToolCall, prior: readonly PriorStudyItem[]): ToolResult {
  let raw: unknown
  try {
    raw = JSON.parse(call.arguments)
  } catch {
    return { ok: false, error: 'arguments are not valid JSON' }
  }
  const args = z.object({ source: z.string(), reason: z.string() }).safeParse(raw)
  if (!args.success) return { ok: false, error: 'invalid offer_reopen arguments' }
  const index = Number(/^S(\d+)$/i.exec(args.data.source.trim())?.[1]) - 1
  const item = prior[index]
  if (!item?.videoId || !item.sourceId || !item.videoTitle || item.scope !== 'cross_video') return { ok: false, error: `unknown source ${args.data.source}` }
  return {
    ok: true,
    action: {
      type: 'open_video',
      videoId: item.videoId,
      sourceId: item.sourceId,
      title: item.videoTitle,
      ms: item.startMs,
      reason: args.data.reason.trim().slice(0, 200),
    },
  }
}

export interface MarkerIntent {
  type: (typeof MARKER_TYPES)[number]
  title: string
  ms: number
}

/** Validates create_marker arguments; the caller persists the marker. */
export function interpretMarker(
  call: ToolCall,
  context: ToolContext & { positionMs: number },
): { ok: true; marker: MarkerIntent } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(call.arguments)
  } catch {
    return { ok: false, error: 'arguments are not valid JSON' }
  }
  const args = MarkerArgsSchema.safeParse(raw)
  if (!args.success) return { ok: false, error: 'invalid create_marker arguments' }
  const ms = args.data.time === null ? context.positionMs : parseTimestamp(args.data.time)
  if (ms === null) return { ok: false, error: `invalid time ${args.data.time}` }
  if (context.durationMs !== null && ms > context.durationMs) return { ok: false, error: 'time beyond the end of the video' }
  return { ok: true, marker: { type: args.data.type, title: args.data.title, ms } }
}

export interface ToolCall {
  callId: string
  name: string
  arguments: string
}

export interface ToolContext {
  durationMs: number | null
}

export type ToolResult = { ok: true; action: MessageAction } | { ok: false; error: string }

/** Validates model-provided arguments; invalid calls are dropped, never executed. */
export function interpretSeek(call: ToolCall, context: ToolContext): ToolResult {
  let raw: unknown
  try {
    raw = JSON.parse(call.arguments)
  } catch {
    return { ok: false, error: 'arguments are not valid JSON' }
  }
  const args = SeekArgsSchema.safeParse(raw)
  if (!args.success) return { ok: false, error: 'invalid seek_video arguments' }
  const ms = parseTimestamp(args.data.time)
  if (ms === null) return { ok: false, error: `invalid time ${args.data.time}` }
  if (context.durationMs !== null && ms > context.durationMs) return { ok: false, error: 'time beyond the end of the video' }
  return { ok: true, action: { type: 'seek', ms, reason: args.data.reason.trim(), auto: args.data.auto } }
}

/**
 * What a tool does when it runs (dogfood RC, ADR-022). The model may propose any tool; whether it
 * runs is decided by `gateSeek` / `mayKeep` from the user's own words (TurnContract), never from
 * the model's arguments or its claim that the user asked.
 */
export type ToolEffect = 'read_only' | 'suggestion' | 'user_state_write' | 'player_control'

/** The authority table (documented in ADR-022). */
export const TOOL_AUTHORITY: Record<string, { effect: ToolEffect; authorizedBy: string }[]> = {
  seek_video: [
    { effect: 'player_control', authorizedBy: 'the user asked to move the video (TurnContract.navigate): "volta pra 43:20", "pula essa parte", "me mostra onde…"' },
    { effect: 'suggestion', authorizedBy: 'always: shown as "Rever a partir de…", moves only if the user clicks it' },
  ],
  create_marker: [{ effect: 'user_state_write', authorizedBy: 'the user asked to keep something (TurnContract.keep), or turned on proactive markers in Settings' }],
  render_diagram: [{ effect: 'read_only', authorizedBy: 'always: part of the answer, changes nothing' }],
  offer_reopen: [{ effect: 'suggestion', authorizedBy: 'always: a button, opens the other video only if the user clicks it' }],
}

/** Where a proposed tool call came from: the answer, or the text-only request after it (never a reflection). */
export type ToolSource = 'answer' | 'continuation'

/** What the trace keeps of every proposed tool call (dogfood RC). */
export interface ToolTrace {
  toolProposed: string
  effect: ToolEffect | null
  toolExecuted: boolean
  reason?: 'not_user_authorized' | 'text_only_continuation' | 'one_move_per_turn' | 'invalid_call'
  /** A player move the user did not ask for is offered instead. */
  shownAs?: 'suggestion'
  ms?: number
  detail?: string
}

/**
 * The video moves only when the user asked to move it (dogfood RC). Then the first proposed moment
 * is where it goes, whatever the model set `auto` to; any other proposal is a suggestion the user
 * may click. `auto` in an action is the server's decision, not the model's.
 */
export function gateSeek(proposed: Extract<MessageAction, { type: 'seek' }>, contract: TurnContract, moved: boolean): { action: MessageAction; trace: ToolTrace } {
  const base = { toolProposed: SEEK_VIDEO_TOOL.name, ms: proposed.ms }
  if (contract.navigate && !moved) return { action: { ...proposed, auto: true }, trace: { ...base, effect: 'player_control', toolExecuted: true } }
  const suggestion = { ...proposed, auto: false }
  if (!proposed.auto) return { action: suggestion, trace: { ...base, effect: 'suggestion', toolExecuted: true } }
  return {
    action: suggestion,
    trace: { ...base, effect: 'player_control', toolExecuted: false, reason: contract.navigate ? 'one_move_per_turn' : 'not_user_authorized', shownAs: 'suggestion' },
  }
}

/** Something is kept on the user's timeline only when they asked, or turned proactive markers on. */
export function mayKeep(contract: TurnContract, proactiveMarkers: boolean): boolean {
  return contract.keep || proactiveMarkers
}

/**
 * The model called tools and wrote nothing, but the user is owed words (pre-dogfood): the second,
 * text-only request is told what was already done, so it answers instead of acting again.
 */
export function actionsDoneNote(actions: readonly MessageAction[], refused = 0): string {
  if (actions.length === 0) {
    return `Your tool call${refused === 1 ? ' was' : 's were'} not carried out. Now write your answer to the user's message itself, in words; you may point at a moment as [m:ss]. Do not call tools.`
  }
  const done = actions.map((action) => {
    switch (action.type) {
      case 'seek':
        return action.auto ? `moved the video to [${formatTimestamp(action.ms)}]` : `suggested replaying from [${formatTimestamp(action.ms)}] (${action.reason})`
      case 'marker':
        return `added the marker "${action.title}" at [${formatTimestamp(action.ms)}]`
      case 'diagram':
        return `showed the diagram "${action.diagram.title}"`
      case 'open_video':
        return `offered to reopen "${action.title}"`
    }
  })
  const others = refused > 0 ? ' Your other tool calls were not carried out.' : ''
  return `The app already did what your tool calls asked: ${done.join('; ')}. The user sees it.${others} Now write your answer to the user's message itself, in words. Do not call tools; do not repeat or announce these actions.`
}

/** When the model only called tools and only an action was asked for, saying what was done is the reply (deterministic, no extra call). */
export function fallbackTextForActions(actions: readonly MessageAction[]): string {
  const parts = actions.map((action) => {
    switch (action.type) {
      case 'seek':
        return action.auto ? `Voltando para [${formatTimestamp(action.ms)}].` : `Vale rever a partir de [${formatTimestamp(action.ms)}].`
      case 'marker':
        return `Marquei [${formatTimestamp(action.ms)}]: ${action.title}.`
      case 'diagram':
        return `Aqui está um esquema: ${action.diagram.title}.`
      case 'open_video':
        return `Isso aparece em "${action.title}".`
    }
  })
  return parts.join(' ')
}
