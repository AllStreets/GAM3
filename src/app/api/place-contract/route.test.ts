/**
 * route.test.ts — Unit tests for /api/place-contract fallback and validation paths.
 *
 * The Anthropic client is mocked, so no network or API key is needed.
 * The mission carries no eventId, so there is no id whitelisting to test here.
 *
 * Covers:
 *  - No ANTHROPIC_API_KEY → deterministic fallback, client never built
 *  - Malformed body (not JSON, or wrong shape) → 200 for 'Unknown Location'
 *  - SDK throws, or returns no parsed output → 200 fallback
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
  lat: 38.72,
  lon: -9.14,
  placeName: 'Lisbon',
  agency: { name: 'Vela', archetype: 'defense' },
}

async function post(body: unknown) {
  const res = await POST(new Request('http://localhost/api/place-contract', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
  return { status: res.status, body: await res.json() }
}

// ─── Tests ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('/api/place-contract without an API key', () => {
  it('returns a 200 fallback for the place without building the client', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(body.mission).toMatchObject({
      title: 'Lisbon — Observation Tasking',
      archetype: 'defense',
      preferredCapability: 'imaging',
    })
    expect(construct).not.toHaveBeenCalled()
    expect(parse).not.toHaveBeenCalled()
  })
})

describe('/api/place-contract with a malformed body', () => {
  it.each([
    ['not JSON', '{nope'],
    ['empty', ''],
    ['JSON null', 'null'],
    ['wrong shape', { ...VALID_BODY, lat: 'north' }],
    ['place name too long', { ...VALID_BODY, placeName: 'x'.repeat(81) }],
  ])('returns a 200 Unknown Location tasking when the body is %s', async (_label, raw) => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { status, body } = await post(raw)
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(body.mission).toMatchObject({
      title: 'Unknown Location — Observation Tasking',
      archetype: 'research',
      preferredCapability: 'imaging',
    })
  })
})

describe('/api/place-contract model call', () => {
  it('returns the parsed mission', async () => {
    const mission = {
      title: 'Lisbon harbour watch',
      objective: 'Image the Tagus estuary.',
      archetype: 'defense',
      preferredCapability: 'imaging',
    }
    parse.mockResolvedValueOnce({ parsed_output: mission })
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body).toEqual({ source: 'ai', mission })
  })

  it('returns a 200 fallback when the SDK throws', async () => {
    parse.mockRejectedValueOnce(new Error('overloaded'))
    const { status, body } = await post(VALID_BODY)
    expect(parse).toHaveBeenCalledOnce()
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(body.mission.title).toBe('Lisbon — Observation Tasking')
  })

  it('returns a 200 fallback when there is no parsed output', async () => {
    parse.mockResolvedValueOnce({ parsed_output: null })
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body.source).toBe('fallback')
  })
})
