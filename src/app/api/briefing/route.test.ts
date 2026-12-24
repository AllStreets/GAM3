/**
 * route.test.ts — Unit tests for /api/briefing fallback and validation paths.
 *
 * The Anthropic client is mocked, so no network or API key is needed.
 *
 * Covers:
 *  - No ANTHROPIC_API_KEY → deterministic fallback, client never built
 *  - Malformed body (not JSON, or wrong shape) → 200 with the empty-request briefing
 *  - SDK throws, or returns no parsed output → 200 fallback
 *  - Missions whose eventId was not in the request are dropped
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { parse, construct } = vi.hoisted(() => ({ parse: vi.fn(), construct: vi.fn() }))

vi.mock('@anthropic-ai/sdk', () => ({
  default: class MockAnthropic {
    messages = { parse }
    constructor(options: unknown) { construct(options) }
  },
}))

import { POST } from './route'

// ─── Helpers ─────────────────────────────────────────────────────────────────

const VALID_BODY = {
  profile: { burns: 4, aborts: 1, dvSpent: 12, avgQuality: 0.75, favoriteKind: null, sessions: 2, lastSeen: null },
  fleet: [{ name: 'SAT-1', altKm: 550, fuelPct: 80 }],
  events: [
    { id: 'evt-low', kind: 'quake', title: 'Minor quake', severity: 1, time: '2026-01-01T00:00:00Z' },
    { id: 'evt-high', kind: 'storm', title: 'Major storm', severity: 5, time: '2026-01-01T00:00:00Z' },
  ],
}

function mission(eventId: string) {
  return { title: `Watch ${eventId}`, eventId, objective: 'Image it.', archetype: 'relief', preferredCapability: 'imaging' }
}

function aiOutput(eventIds: string[]) {
  return {
    parsed_output: { headline: 'AI HEADLINE', situation: 'S', advisory: 'A', missions: eventIds.map(mission) },
  }
}

async function post(body: unknown) {
  const res = await POST(new Request('http://localhost/api/briefing', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
  return { status: res.status, body: await res.json() }
}

function missionIds(body: { briefing: { missions: { eventId: string }[] } }) {
  return body.briefing.missions.map((m) => m.eventId)
}

// ─── Tests ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('/api/briefing without an API key', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
  })

  it('returns a 200 fallback built from the events, most severe first, without building the client', async () => {
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(body.briefing.headline).toBe('THE WATCH CONTINUES')
    expect(missionIds(body)).toEqual(['evt-high', 'evt-low'])
    expect(construct).not.toHaveBeenCalled()
    expect(parse).not.toHaveBeenCalled()
  })

  it('is deterministic for the same request', async () => {
    expect((await post(VALID_BODY)).body).toEqual((await post(VALID_BODY)).body)
  })
})

describe('/api/briefing with a malformed body', () => {
  it.each([
    ['not JSON', '{nope'],
    ['empty', ''],
    ['JSON null', 'null'],
    ['wrong shape', { events: 'lots' }],
    ['too many events', { ...VALID_BODY, events: Array(26).fill(VALID_BODY.events[0]) }],
  ])('returns a 200 quiet-world briefing when the body is %s and there is no key', async (_label, raw) => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { status, body } = await post(raw)
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(body.briefing.situation).toBe('The world is quiet. All feeds nominal.')
    expect(body.briefing.missions).toEqual([])
  })

  it('whitelists against the empty request, so no model-supplied eventId survives', async () => {
    parse.mockResolvedValueOnce(aiOutput(['evt-high']))
    const { status, body } = await post('{nope')
    expect(status).toBe(200)
    expect(body.briefing.missions).toEqual([])
  })
})

describe('/api/briefing when the model call fails', () => {
  it('returns a 200 fallback when the SDK throws', async () => {
    parse.mockRejectedValueOnce(new Error('overloaded'))
    const { status, body } = await post(VALID_BODY)
    expect(parse).toHaveBeenCalledOnce()
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(missionIds(body)).toEqual(['evt-high', 'evt-low'])
  })

  it('returns a 200 fallback when the client constructor throws', async () => {
    construct.mockImplementationOnce(() => { throw new Error('bad config') })
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
  })

  it('returns a 200 fallback when there is no parsed output', async () => {
    parse.mockResolvedValueOnce({ parsed_output: null })
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
  })
})

describe('/api/briefing eventId whitelisting', () => {
  it('drops missions whose eventId was not in the request', async () => {
    parse.mockResolvedValueOnce(aiOutput(['evt-low', 'evt-invented']))
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body.source).toBe('ai')
    expect(missionIds(body)).toEqual(['evt-low'])
  })

  it('substitutes fallback missions when every eventId is invalid, keeping the AI text', async () => {
    parse.mockResolvedValueOnce(aiOutput(['evt-invented', 'EVT-HIGH']))
    const { body } = await post(VALID_BODY)
    expect(body.source).toBe('ai')
    expect(body.briefing.headline).toBe('AI HEADLINE')
    expect(missionIds(body)).toEqual(['evt-high', 'evt-low'])
  })
})
