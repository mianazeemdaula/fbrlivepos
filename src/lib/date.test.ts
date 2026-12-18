import { describe, it, expect } from 'vitest'
import { parsePralDate, formatPKTDateTime } from './date'

describe('parsePralDate', () => {
    it('reads PRAL wall time as PKT regardless of server zone', () => {
        expect(parsePralDate('2025-05-13 12:01:41')?.toISOString()).toBe('2025-05-13T07:01:41.000Z')
        expect(formatPKTDateTime(parsePralDate('2026-12-18 16:57:59'))).toBe('18/12/2026, 04:57 PM')
    })

    it('keeps strings that already carry a zone', () => {
        expect(parsePralDate('2026-04-21T10:00:00.000Z')?.toISOString()).toBe('2026-04-21T10:00:00.000Z')
    })

    it('returns null for empty or junk input', () => {
        expect(parsePralDate(null)).toBeNull()
        expect(parsePralDate('')).toBeNull()
        expect(parsePralDate('not a date')).toBeNull()
    })
})
