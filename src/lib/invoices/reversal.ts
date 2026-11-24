// FBR Digital Invoicing has no cancel/void endpoint: once postinvoicedata issues an FBR
// number the sale is permanent. A sale is reversed by posting a Debit Note whose
// invoiceRefNo is the original FBR number. These helpers plan that note (pure, testable).

import { round2 } from '@/lib/di/tax'

// FBR rejects notes issued more than 180 days after the original (error 0034)
export const REVERSAL_WINDOW_DAYS = 180

const DAY_MS = 24 * 60 * 60 * 1000
const QTY_EPSILON = 0.0005 // quantities are stored with 3 decimals

export type ReversibleItem = {
    id: string
    productId: string
    hsCode: string
    name: string
    quantity: number
    unit: string
    unitPrice: number
    taxRate: number
    taxAmount: number
    lineTotal: number
    diRate: string | null
    diUOM: string | null
    diSaleType: string | null
    diFixedNotifiedValueOrRetailPrice: number | null
    diSalesTaxWithheldAtSource: number | null
    extraTax: number | null
    furtherTax: number | null
    fedPayable: number | null
    discount: number | null
    sroScheduleNo: string | null
    sroItemSerialNo: string | null
}

export type ReversalLine = Omit<ReversibleItem, 'id'> & { reversalOfItemId: string }

export type ReversalPlan =
    | {
        ok: true
        lines: ReversalLine[]
        subtotal: number
        taxAmount: number
        discountAmount: number
        totalAmount: number
        // True when this note plus earlier ones covers every original line in full
        completesReversal: boolean
    }
    | { ok: false; error: string }

// Today's calendar date in Pakistan as "YYYY-MM-DD"
export function todayPKT(now = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now)
}

function toDayNumber(value: Date | string): number {
    const iso = typeof value === 'string' ? value : value.toISOString().slice(0, 10)
    return Math.floor(new Date(`${iso.slice(0, 10)}T00:00:00.000Z`).getTime() / DAY_MS)
}

// Checks the note date against FBR's rules: not before the original (0029), within 180 days (0034)
export function checkReversalDate(originalDate: Date | string, noteDate: string): string | null {
    const days = toDayNumber(noteDate) - toDayNumber(originalDate)
    if (days < 0) return 'The reversal date cannot be earlier than the original invoice date.'
    if (days > REVERSAL_WINDOW_DAYS) {
        return `FBR only accepts a Debit Note within ${REVERSAL_WINDOW_DAYS} days of the original invoice (this one is ${days} days old).`
    }
    return null
}

// Remaining quantity per original line after notes already raised against it
export function remainingQuantities(items: ReversibleItem[], alreadyReversed: Map<string, number>) {
    return new Map(items.map((item) => [item.id, Math.max(0, item.quantity - (alreadyReversed.get(item.id) ?? 0))]))
}

const scale = (value: number | null, factor: number) => (value == null ? null : round2(value * factor))

/**
 * Builds the Debit Note lines. `requested` maps original item id → quantity to reverse;
 * omit it to reverse everything still outstanding. Money fields scale with the quantity,
 * so a full reversal copies the original values exactly.
 */
export function planReversal(
    items: ReversibleItem[],
    alreadyReversed: Map<string, number>,
    requested?: Map<string, number>,
): ReversalPlan {
    const remaining = remainingQuantities(items, alreadyReversed)

    if (requested) {
        for (const id of requested.keys()) {
            if (!remaining.has(id)) return { ok: false, error: 'A selected line does not belong to this invoice.' }
        }
    }

    const lines: ReversalLine[] = []
    for (const item of items) {
        const left = remaining.get(item.id) ?? 0
        const qty = requested ? (requested.get(item.id) ?? 0) : left
        if (qty <= 0) continue
        if (qty > left + QTY_EPSILON) {
            return { ok: false, error: `"${item.name}": only ${round3(left)} left to reverse, ${round3(qty)} requested.` }
        }

        const full = Math.abs(qty - item.quantity) < QTY_EPSILON
        const factor = full ? 1 : qty / item.quantity
        const { id, ...rest } = item
        lines.push({
            ...rest,
            reversalOfItemId: id,
            quantity: full ? item.quantity : round3(qty),
            taxAmount: round2(item.taxAmount * factor),
            lineTotal: round2(item.lineTotal * factor),
            diFixedNotifiedValueOrRetailPrice: scale(item.diFixedNotifiedValueOrRetailPrice, factor),
            diSalesTaxWithheldAtSource: scale(item.diSalesTaxWithheldAtSource, factor),
            extraTax: scale(item.extraTax, factor),
            furtherTax: scale(item.furtherTax, factor),
            fedPayable: scale(item.fedPayable, factor),
            discount: scale(item.discount, factor),
        })
    }

    if (!lines.length) {
        return { ok: false, error: requested ? 'Choose at least one line to reverse.' : 'This invoice has already been fully reversed.' }
    }

    // Same arithmetic as invoice creation: total = subtotal − discount + tax
    const subtotal = round2(lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0))
    const discountAmount = round2(lines.reduce((sum, line) => sum + (line.discount ?? 0), 0))
    const taxAmount = round2(lines.reduce((sum, line) => sum + line.taxAmount, 0))
    const totalAmount = round2(subtotal - discountAmount + taxAmount)

    const byItem = new Map(lines.map((line) => [line.reversalOfItemId, line.quantity]))
    const completesReversal = items.every((item) => (remaining.get(item.id) ?? 0) - (byItem.get(item.id) ?? 0) < QTY_EPSILON)

    return { ok: true, lines, subtotal, taxAmount, discountAmount, totalAmount, completesReversal }
}

function round3(value: number) {
    return Math.round(value * 1000) / 1000
}
