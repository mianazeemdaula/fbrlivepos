import { describe, expect, it } from 'vitest'
import { checkReversalDate, planReversal, todayPKT, type ReversibleItem } from './reversal'

function item(overrides: Partial<ReversibleItem> = {}): ReversibleItem {
    return {
        id: 'a',
        productId: 'p1',
        hsCode: '0101.2100',
        name: 'Widget',
        quantity: 4,
        unit: 'Numbers, pieces, units',
        unitPrice: 100,
        taxRate: 18,
        taxAmount: 72,
        lineTotal: 472,
        diRate: '18%',
        diUOM: 'Numbers, pieces, units',
        diSaleType: 'Goods at standard rate (default)',
        diFixedNotifiedValueOrRetailPrice: null,
        diSalesTaxWithheldAtSource: 0,
        extraTax: null,
        furtherTax: 0,
        fedPayable: 0,
        discount: 0,
        sroScheduleNo: null,
        sroItemSerialNo: null,
        ...overrides,
    }
}

describe('planReversal', () => {
    it('copies every line exactly for a full reversal', () => {
        const items = [item(), item({ id: 'b', quantity: 1, unitPrice: 50, taxAmount: 9, lineTotal: 59 })]
        const plan = planReversal(items, new Map())
        expect(plan.ok).toBe(true)
        if (!plan.ok) return
        expect(plan.lines.map((l) => [l.reversalOfItemId, l.quantity, l.taxAmount, l.lineTotal])).toEqual([
            ['a', 4, 72, 472],
            ['b', 1, 9, 59],
        ])
        expect(plan.subtotal).toBe(450)
        expect(plan.taxAmount).toBe(81)
        expect(plan.totalAmount).toBe(531)
        expect(plan.completesReversal).toBe(true)
    })

    it('scales money fields for a partial quantity', () => {
        const plan = planReversal([item({ discount: 20, furtherTax: 8 })], new Map(), new Map([['a', 1]]))
        expect(plan.ok).toBe(true)
        if (!plan.ok) return
        expect(plan.lines[0]).toMatchObject({ quantity: 1, taxAmount: 18, lineTotal: 118, discount: 5, furtherTax: 2 })
        expect(plan.completesReversal).toBe(false)
    })

    it('only reverses what is left after earlier notes', () => {
        const plan = planReversal([item()], new Map([['a', 3]]))
        expect(plan.ok && plan.lines[0].quantity).toBe(1)
        expect(plan.ok && plan.completesReversal).toBe(true)
    })

    it('rejects more than the remaining quantity', () => {
        const plan = planReversal([item()], new Map([['a', 3]]), new Map([['a', 2]]))
        expect(plan).toEqual({ ok: false, error: expect.stringContaining('only 1 left') })
    })

    it('rejects an already fully reversed invoice and foreign lines', () => {
        expect(planReversal([item()], new Map([['a', 4]])).ok).toBe(false)
        expect(planReversal([item()], new Map(), new Map([['zzz', 1]])).ok).toBe(false)
    })
})

describe('checkReversalDate', () => {
    it('enforces FBR date rules', () => {
        const original = new Date('2026-06-01T00:00:00.000Z')
        expect(checkReversalDate(original, '2026-06-01')).toBeNull()
        expect(checkReversalDate(original, '2026-11-28')).toBeNull() // day 180
        expect(checkReversalDate(original, '2026-11-29')).toMatch(/180 days/)
        expect(checkReversalDate(original, '2026-05-31')).toMatch(/earlier/)
    })

    it('formats today in Pakistan time', () => {
        // 20:00 UTC is already the next day in Karachi (UTC+5)
        expect(todayPKT(new Date('2026-11-24T20:00:00.000Z'))).toBe('2026-11-25')
    })
})
