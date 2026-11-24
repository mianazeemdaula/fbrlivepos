import { prisma } from '@/lib/db/prisma'
import { getNextInvoiceNumber } from '@/lib/invoices/numbering'
import { checkReversalDate, planReversal, todayPKT, type ReversibleItem } from './reversal'

// Statuses meaning FBR accepted the invoice and issued its number
// (the UI confirm path sets CONFIRMED, the background queue sets SUBMITTED)
export const FBR_ACCEPTED_STATUSES = ['CONFIRMED', 'SUBMITTED'] as const

type InvoiceItemRow = {
    id: string
    productId: string
    hsCode: string
    name: string
    quantity: unknown
    unit: string
    unitPrice: unknown
    taxRate: unknown
    taxAmount: unknown
    lineTotal: unknown
    diRate: string | null
    diUOM: string | null
    diSaleType: string | null
    diFixedNotifiedValueOrRetailPrice: unknown
    diSalesTaxWithheldAtSource: unknown
    extraTax: unknown
    furtherTax: unknown
    fedPayable: unknown
    discount: unknown
    sroScheduleNo: string | null
    sroItemSerialNo: string | null
}

const num = (value: unknown) => Number(value ?? 0)
const numOrNull = (value: unknown) => (value == null ? null : Number(value))

export function toReversibleItem(item: InvoiceItemRow): ReversibleItem {
    return {
        id: item.id,
        productId: item.productId,
        hsCode: item.hsCode,
        name: item.name,
        quantity: num(item.quantity),
        unit: item.unit,
        unitPrice: num(item.unitPrice),
        taxRate: num(item.taxRate),
        taxAmount: num(item.taxAmount),
        lineTotal: num(item.lineTotal),
        diRate: item.diRate,
        diUOM: item.diUOM,
        diSaleType: item.diSaleType,
        diFixedNotifiedValueOrRetailPrice: numOrNull(item.diFixedNotifiedValueOrRetailPrice),
        diSalesTaxWithheldAtSource: numOrNull(item.diSalesTaxWithheldAtSource),
        extraTax: numOrNull(item.extraTax),
        furtherTax: numOrNull(item.furtherTax),
        fedPayable: numOrNull(item.fedPayable),
        discount: numOrNull(item.discount),
        sroScheduleNo: item.sroScheduleNo,
        sroItemSerialNo: item.sroItemSerialNo,
    }
}

// Quantity per original line already covered by reversal notes. `acceptedOnly` counts
// just notes FBR accepted; otherwise drafts count too, so two open drafts can't
// reverse the same quantity twice (delete a draft to free its quantity).
export async function reversedQuantities(
    db: Pick<typeof prisma, 'invoiceItem'>,
    tenantId: string,
    originalId: string,
    acceptedOnly: boolean,
) {
    const rows = await db.invoiceItem.findMany({
        where: {
            reversalOfItemId: { not: null },
            invoice: {
                tenantId,
                reversalOfId: originalId,
                ...(acceptedOnly ? { status: { in: [...FBR_ACCEPTED_STATUSES] } } : {}),
            },
        },
        select: { reversalOfItemId: true, quantity: true },
    })
    const totals = new Map<string, number>()
    for (const row of rows) {
        const key = row.reversalOfItemId as string
        totals.set(key, (totals.get(key) ?? 0) + Number(row.quantity))
    }
    return totals
}

export class ReversalError extends Error {
    constructor(message: string, readonly status = 422) {
        super(message)
    }
}

export type CreateReversalInput = {
    tenantId: string
    userId: string
    originalId: string
    reason: string
    invoiceDate?: string // "YYYY-MM-DD"; defaults to today (PKT)
    lines?: Array<{ itemId: string; quantity: number }> // omit for a full reversal
}

// Creates the Debit Note as a DRAFT. Submitting it goes through the normal
// validate → confirm action, so it gets the same eligibility checks and logging.
export async function createReversal(input: CreateReversalInput) {
    const noteDate = input.invoiceDate ?? todayPKT()

    const original = await prisma.invoice.findFirst({
        where: { id: input.originalId, tenantId: input.tenantId },
        include: { items: true },
    })
    if (!original) throw new ReversalError('Invoice not found.', 404)
    if (original.invoiceType === 'Debit Note') throw new ReversalError('A Debit Note cannot itself be reversed.')
    if (!FBR_ACCEPTED_STATUSES.includes(original.status as (typeof FBR_ACCEPTED_STATUSES)[number]) || !original.diInvoiceNumber) {
        throw new ReversalError('Only invoices accepted by FBR (with an FBR invoice number) can be reversed. Unsubmitted invoices can simply be deleted.', 409)
    }
    if (original.reversedAt) throw new ReversalError('This invoice has already been fully reversed.', 409)

    const creds = await prisma.dICredentials.findUnique({ where: { tenantId: input.tenantId }, select: { environment: true } })
    if (creds && creds.environment !== original.diEnvironment) {
        throw new ReversalError(`This invoice was issued in ${original.diEnvironment}, but PRAL DI is currently set to ${creds.environment}. Switch environments to reverse it.`)
    }

    const dateError = checkReversalDate(original.invoiceDate, noteDate)
    if (dateError) throw new ReversalError(dateError)

    const requested = input.lines
        ? new Map(input.lines.filter((line) => line.quantity > 0).map((line) => [line.itemId, line.quantity]))
        : undefined

    const invoiceNumber = await getNextInvoiceNumber(input.tenantId)

    return prisma.$transaction(async (tx) => {
        // Serialise reversals of the same sale so concurrent requests can't over-reverse it
        await tx.$executeRaw`SELECT 1 FROM "Invoice" WHERE "id" = ${original.id} FOR UPDATE`

        const already = await reversedQuantities(tx, input.tenantId, original.id, false)
        const plan = planReversal(original.items.map(toReversibleItem), already, requested)
        if (!plan.ok) throw new ReversalError(plan.error)

        return tx.invoice.create({
            data: {
                tenantId: input.tenantId,
                userId: input.userId,
                terminalId: original.terminalId,
                customerId: original.customerId,
                invoiceNumber,
                invoiceDate: new Date(`${noteDate}T00:00:00.000Z`),
                invoiceType: 'Debit Note',
                invoiceRefNo: original.diInvoiceNumber,
                diReferenceInvoiceNo: original.diInvoiceNumber,
                reversalOfId: original.id,
                reversalReason: input.reason,
                buyerNTN: original.buyerNTN,
                buyerName: original.buyerName,
                buyerPhone: original.buyerPhone,
                buyerProvince: original.buyerProvince,
                buyerAddress: original.buyerAddress,
                buyerRegistrationType: original.buyerRegistrationType,
                diScenarioId: original.diScenarioId,
                diEnvironment: original.diEnvironment,
                paymentMethod: original.paymentMethod,
                subtotal: plan.subtotal,
                taxAmount: plan.taxAmount,
                discountAmount: plan.discountAmount,
                totalAmount: plan.totalAmount,
                status: 'DRAFT',
                items: { create: plan.lines },
            },
            select: { id: true, invoiceNumber: true, totalAmount: true },
        })
    })
}

// Call after a Debit Note is accepted by FBR: stamps the original sale as reversed
// once accepted notes cover every line in full.
export async function syncReversalState(tenantId: string, noteId: string) {
    const note = await prisma.invoice.findFirst({
        where: { id: noteId, tenantId },
        select: { reversalOfId: true },
    })
    if (!note?.reversalOfId) return

    const original = await prisma.invoice.findFirst({
        where: { id: note.reversalOfId, tenantId },
        select: { id: true, reversedAt: true, items: { select: { id: true, quantity: true } } },
    })
    if (!original || original.reversedAt) return

    const accepted = await reversedQuantities(prisma, tenantId, original.id, true)
    const complete = original.items.every((item) => Number(item.quantity) - (accepted.get(item.id) ?? 0) < 0.0005)
    if (complete) {
        await prisma.invoice.updateMany({ where: { id: original.id, tenantId }, data: { reversedAt: new Date() } })
    }
}
