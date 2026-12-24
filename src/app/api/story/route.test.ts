/**
 * route.test.ts — Unit tests for /api/story fallback and validation paths.
 *
 * The Anthropic client is mocked, so no network or API key is needed.
 * Dispatches carry no eventId, so there is no id whitelisting to test here.
 *
 * Covers:
 *  - No ANTHROPIC_API_KEY → deterministic fallback, client never built
 *  - Malformed body (not JSON, or wrong shape) → 200 with the empty-request dispatch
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
  agency: { name: 'Vela', archetype: 'research' },
  recent: { completed: 3, failed: 1, lastKinds: ['quake'] },
  events: [{ kind: 'storm', title: 'Major storm', severity: 5 }],
}

const VALID_FALLBACK = [
  { text: 'Science Directorate logs 3 taskings completed; the board stays active.', source: 'story' },
]

const EMPTY_FALLBACK = [
  { text: 'Agency Command logs 0 taskings completed; the board stays active.', source: 'story' },
]

async function post(body: unknown) {
  const res = await POST(new Request('http://localhost/api/story', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
  return { status: res.status, body: await res.json() }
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

describe('/api/story without an API key', () => {
  it('returns a 200 fallback from the recent record without building the client', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body).toEqual({ source: 'fallback', dispatches: VALID_FALLBACK })
    expect(construct).not.toHaveBeenCalled()
    expect(parse).not.toHaveBeenCalled()
  })
})

describe('/api/story with a malformed body', () => {
  it.each([
    ['not JSON', '{nope'],
    ['empty', ''],
    ['JSON null', 'null'],
    ['wrong shape', { recent: { completed: 'three' } }],
    ['too many events', { ...VALID_BODY, events: Array(16).fill(VALID_BODY.events[0]) }],
  ])('returns a 200 empty-request dispatch when the body is %s', async (_label, raw) => {
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    const { status, body } = await post(raw)
    expect(status).toBe(200)
    expect(body).toEqual({ source: 'fallback', dispatches: EMPTY_FALLBACK })
  })
})

describe('/api/story model call', () => {
  it('passes the parsed dispatches through', async () => {
    const output = { dispatches: [{ text: 'Pass complete.', source: 'story' }], arcTheme: 'Quiet Vigil' }
    parse.mockResolvedValueOnce({ parsed_output: output })
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body).toEqual({ source: 'ai', ...output })
  })

  it('returns a 200 fallback when the SDK throws', async () => {
    parse.mockRejectedValueOnce(new Error('overloaded'))
    const { status, body } = await post(VALID_BODY)
    expect(parse).toHaveBeenCalledOnce()
    expect(status).toBe(200)
    expect(body).toEqual({ source: 'fallback', dispatches: VALID_FALLBACK })
  })

  it('returns a 200 fallback when there is no parsed output', async () => {
    parse.mockResolvedValueOnce({ parsed_output: null })
    const { status, body } = await post(VALID_BODY)
    expect(status).toBe(200)
    expect(body).toEqual({ source: 'fallback', dispatches: VALID_FALLBACK })
  })
})
