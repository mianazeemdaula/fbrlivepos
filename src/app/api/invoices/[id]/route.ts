import { NextRequest, NextResponse } from 'next/server'
import { getTenantFromSession } from '@/lib/tenant/context'
import { prisma } from '@/lib/db/prisma'
import { reversedQuantities } from '@/lib/invoices/reversal-service'
import { REVERSAL_WINDOW_DAYS } from '@/lib/invoices/reversal'

export async function DELETE(
    _req: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    const { tenant } = await getTenantFromSession()
    const { id } = await params

    const invoice = await prisma.invoice.findFirst({
        where: { id, tenantId: tenant.id },
        select: { id: true, status: true, invoiceNumber: true },
    })

    if (!invoice) {
        return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    }

    const deletableStatuses = ['DRAFT', 'FAILED']
    if (!deletableStatuses.includes(invoice.status)) {
        return NextResponse.json(
            { error: `Only DRAFT or FAILED invoices can be deleted. This invoice is ${invoice.status}.` },
            { status: 409 },
        )
    }

    // Delete submission logs then invoice (items are cascade-deleted via schema)
    await prisma.$transaction([
        prisma.fBRSubmissionLog.deleteMany({ where: { invoiceId: id, tenantId: tenant.id } }),
        prisma.invoiceItem.deleteMany({ where: { invoiceId: id } }),
        prisma.invoice.delete({ where: { id } }),
    ])

    return NextResponse.json({ success: true, deleted: invoice.invoiceNumber })
}

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    const { tenant } = await getTenantFromSession()
    const { id } = await params

    const [invoice, acceptedReversed, allReversed, latestSubmissionLog] = await Promise.all([
        prisma.invoice.findFirst({
            where: { id, tenantId: tenant.id },
            include: {
                items: {
                    include: {
                        product: {
                            select: {
                                name: true,
                                sku: true,
                            },
                        },
                    },
                },
                user: { select: { name: true, email: true } },
                terminal: { select: { name: true } },
                tenant: {
                    select: {
                        name: true,
                        address: true,
                        logoUrl: true,
                        diCredentials: {
                            select: {
                                sellerNTN: true,
                                sellerBusinessName: true,
                                sellerProvince: true,
                            },
                        },
                    },
                },
                customer: {
                    select: {
                        id: true,
                        name: true,
                        ntnCnic: true,
                        phone: true,
                        email: true,
                        province: true,
                        address: true,
                        registrationType: true,
                    },
                },
                reversalOf: { select: { id: true, invoiceNumber: true, diInvoiceNumber: true } },
                reversals: {
                    orderBy: { createdAt: 'asc' },
                    select: {
                        id: true,
                        invoiceNumber: true,
                        invoiceDate: true,
                        status: true,
                        diInvoiceNumber: true,
                        totalAmount: true,
                        reversalReason: true,
                    },
                },
            },
        }),
        reversedQuantities(prisma, tenant.id, id, true),
        reversedQuantities(prisma, tenant.id, id, false),
        prisma.fBRSubmissionLog.findFirst({
            where: {
                tenantId: tenant.id,
                invoiceId: id,
            },
            orderBy: { createdAt: 'desc' },
            select: {
                attempt: true,
                responseCode: true,
                responseBody: true,
                requestBody:true,
                error: true,
                durationMs: true,
                createdAt: true,
            },
        }),
    ])

    if (!invoice) {
        return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    }

    return NextResponse.json({
        invoice: {
            id: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            buyerName: invoice.buyerName,
            buyerNTN: invoice.buyerNTN,
            buyerCNIC: null,
            buyerPhone: invoice.buyerPhone,
            buyerProvince: invoice.buyerProvince,
            buyerAddress: invoice.buyerAddress,
            buyerRegistrationType: invoice.buyerRegistrationType,
            customer: invoice.customer,
            subtotal: Number(invoice.subtotal),
            totalTax: Number(invoice.taxAmount),
            totalAmount: Number(invoice.totalAmount),
            paymentMethod: invoice.paymentMethod,
            status: invoice.status,
            submissionError: invoice.submissionError,
            diInvoiceNumber: invoice.diInvoiceNumber,
            diInvoiceDate: invoice.diInvoiceDate,
            diStatusCode: invoice.diStatusCode,
            diStatus: invoice.diStatus,
            diItemStatuses: invoice.diItemStatuses,
            diErrorCode: invoice.diErrorCode,
            diErrorMessage: invoice.diErrorMessage,
            qrCodeData: invoice.qrCodeData,
            createdAt: invoice.createdAt,
            invoiceType: invoice.invoiceType ?? 'Sale Invoice',
            invoiceDate: invoice.invoiceDate,
            diEnvironment: invoice.diEnvironment,
            reversalReason: invoice.reversalReason,
            reversedAt: invoice.reversedAt,
            reversalWindowDays: REVERSAL_WINDOW_DAYS,
            reversalOf: invoice.reversalOf,
            reversals: invoice.reversals.map((note) => ({ ...note, totalAmount: Number(note.totalAmount) })),
            latestSubmissionLog,
            seller: {
                name: invoice.tenant.name,
                address: invoice.tenant.address,
                ntn: invoice.tenant.diCredentials?.sellerNTN ?? null,
                businessName: invoice.tenant.diCredentials?.sellerBusinessName ?? null,
                province: invoice.tenant.diCredentials?.sellerProvince ?? null,
            },
            items: invoice.items.map((item) => ({
                id: item.id,
                hsCode: item.hsCode,
                name: item.name,
                quantity: Number(item.quantity),
                unit: item.unit,
                unitPrice: Number(item.unitPrice),
                gstRate: Number(item.taxRate),
                discount: item.discount != null ? Number(item.discount) : 0,
                taxAmount: Number(item.taxAmount),
                totalPrice: Number(item.lineTotal),
                // Quantity reversed by Debit Notes FBR accepted / including notes not yet submitted
                reversedQuantity: acceptedReversed.get(item.id) ?? 0,
                reservedQuantity: allReversed.get(item.id) ?? 0,
                product: {
                    name: item.product.name,
                    sku: item.product.sku ?? '',
                },
            })),
        },
    })
}
