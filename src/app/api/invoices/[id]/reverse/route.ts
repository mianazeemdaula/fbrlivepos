import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getTenantFromSession } from '@/lib/tenant/context'
import { createReversal, ReversalError } from '@/lib/invoices/reversal-service'

const ReverseSchema = z.object({
    reason: z.string().trim().min(3, 'Give a reason for the reversal (at least 3 characters).').max(500),
    invoiceDate: z.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
        .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()), 'Date is not valid')
        .optional(),
    // Omit for a full reversal of everything still outstanding
    lines: z.array(z.object({
        itemId: z.string().min(1),
        quantity: z.number().nonnegative(),
    })).min(1).max(500).optional(),
})

// POST /api/invoices/[id]/reverse  { reason, invoiceDate?, lines? }
// FBR DI has no cancel API, so this drafts a Debit Note against the confirmed sale
// (invoiceRefNo = original FBR number). The client then submits it with
// POST /api/invoices/[noteId]/action { action: 'validate' } and { action: 'confirm' }.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { tenant, userId } = await getTenantFromSession()
    const { id } = await params

    const parsed = ReverseSchema.safeParse(await req.json().catch(() => ({})))
    if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' }, { status: 400 })
    }

    try {
        const note = await createReversal({
            tenantId: tenant.id,
            userId,
            originalId: id,
            reason: parsed.data.reason,
            invoiceDate: parsed.data.invoiceDate,
            lines: parsed.data.lines,
        })
        return NextResponse.json({
            note: { id: note.id, invoiceNumber: note.invoiceNumber, totalAmount: Number(note.totalAmount) },
        }, { status: 201 })
    } catch (err) {
        if (err instanceof ReversalError) {
            return NextResponse.json({ error: err.message }, { status: err.status })
        }
        throw err
    }
}
