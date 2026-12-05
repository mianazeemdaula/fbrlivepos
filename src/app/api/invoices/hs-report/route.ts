import { NextRequest, NextResponse } from 'next/server'
import { getTenantFromSession } from '@/lib/tenant/context'
import { prisma } from '@/lib/db/prisma'

// Quantity and value sold per HS code from FBR-confirmed invoices.
// Confirmed Debit Notes reverse sales, so their lines are subtracted.
export async function GET(req: NextRequest) {
    const { tenant } = await getTenantFromSession()
    const { searchParams } = new URL(req.url)
    const from = searchParams.get('from')
    const to = searchParams.get('to')
    const hsCode = searchParams.get('hsCode')?.trim()

    const diCreds = await prisma.dICredentials.findUnique({ where: { tenantId: tenant.id }, select: { environment: true } })
    const diEnvironment = diCreds?.environment ?? 'SANDBOX'

    const invoiceWhere = {
        tenantId: tenant.id,
        diEnvironment,
        status: 'CONFIRMED' as const,
        ...(from || to ? {
            invoiceDate: {
                ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
                ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
            },
        } : {}),
    }
    const itemWhere = hsCode ? { hsCode: { contains: hsCode } } : {}

    const groupFor = (debit: boolean) => prisma.invoiceItem.groupBy({
        by: ['hsCode', 'unit'],
        where: {
            ...itemWhere,
            invoice: { ...invoiceWhere, invoiceType: debit ? 'Debit Note' : { not: 'Debit Note' } },
        },
        _sum: { quantity: true, lineTotal: true, taxAmount: true },
        _count: { invoiceId: true },
    })

    const [sales, debits] = await Promise.all([groupFor(false), groupFor(true)])

    const rows = new Map<string, { hsCode: string; unit: string; lines: number; quantity: number; value: number; tax: number; returnedQty: number }>()
    for (const [list, sign] of [[sales, 1], [debits, -1]] as const) {
        for (const g of list) {
            const key = `${g.hsCode}|${g.unit}`
            const row = rows.get(key) ?? { hsCode: g.hsCode, unit: g.unit, lines: 0, quantity: 0, value: 0, tax: 0, returnedQty: 0 }
            const qty = Number(g._sum.quantity ?? 0)
            row.quantity += sign * qty
            row.value += sign * Number(g._sum.lineTotal ?? 0)
            row.tax += sign * Number(g._sum.taxAmount ?? 0)
            if (sign > 0) row.lines += g._count.invoiceId
            else row.returnedQty += qty
            rows.set(key, row)
        }
    }

    const data = [...rows.values()].sort((a, b) => b.value - a.value)
    return NextResponse.json({ rows: data })
}
