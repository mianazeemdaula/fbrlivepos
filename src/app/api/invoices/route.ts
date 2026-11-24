import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getTenantFromSession } from '@/lib/tenant/context'
import { prisma } from '@/lib/db/prisma'
import { getNextInvoiceNumber } from '@/lib/invoices/numbering'
import { checkPlanLimit } from '@/lib/features/flags'
import { isValidMobile, isValidNtnCnic, normalizeMobile, normalizeNtnCnic } from '@/lib/validation/pakistan'
import { resolveDIRateDescriptor } from '@/lib/di/rate'
import { calculateSalesTaxApplicable } from '@/lib/di/tax'
import { getDefaultHSCode } from '@/lib/hscode'
import { getSubscriptionBlockReason } from '@/lib/billing/subscription'

const DEFAULT_FALLBACK_UOM = 'Numbers, pieces, units'

function normalizeOptionalText(value?: string | null) {
    const trimmed = value?.trim()
    return trimmed?.length ? trimmed : undefined
}

// Prefix the failing field path so a 400 is self-diagnosing in the network tab,
// e.g. "items.0.sroScheduleNo: Invalid input: expected string, received null".
function formatValidationError(error: z.ZodError) {
    const issue = error.issues[0]
    if (!issue) return 'Invalid invoice input.'
    const path = issue.path.join('.')
    return path ? `${path}: ${issue.message}` : issue.message
}

// FBR DI expects invoiceDate as "YYYY-MM-DD". Store it at UTC midnight so the
// payload builder's toISOString() round-trip yields the same calendar day.
function parseInvoiceDate(value?: string) {
    if (!value) return undefined
    return new Date(`${value}T00:00:00.000Z`)
}

const CreateInvoiceSchema = z.object({
    terminalId: z.string().optional(),
    invoiceDate: z.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Invoice date must be in YYYY-MM-DD format')
        .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()), 'Invoice date is not a valid date')
        .optional(),
    buyerNTN: z.string().optional().transform((value) => {
        const normalized = normalizeNtnCnic(value)
        return normalized || undefined
    }).refine((value) => value === undefined || isValidNtnCnic(value), 'Buyer NTN/CNIC must be 7 or 13 digits'),
    buyerName: z.string().optional(),
    buyerPhone: z.string().optional().transform((value) => {
        const normalized = normalizeMobile(value)
        return normalized || undefined
    }).refine((value) => value === undefined || isValidMobile(value), 'Buyer phone must be a valid Pakistani mobile number'),
    buyerProvince: z.string().optional(),
    buyerAddress: z.string().optional(),
    buyerRegistrationType: z.enum(['Registered', 'Unregistered']).optional(),
    customerId: z.string().optional(),
    paymentMethod: z.enum(['CASH', 'CARD', 'BANK_TRANSFER']),
    items: z.array(
        z.object({
            productId: z.string().optional(),
            name: z.string().optional(),
            hsCode: z.string().optional(),
            price: z.number().min(0).optional(),
            taxRate: z.number().min(0).max(100).optional(),
            unit: z.string().optional(),
            diRate: z.string().optional(),
            diSaleType: z.string().optional(),
            diFixedNotifiedValueOrRetailPrice: z.number().min(0).nullable().optional(),
            // Local-only POS items send `null` for unset SRO fields, and zod's
            // `.optional()` rejects null — so these must be nullish.
            sroScheduleNo: z.string().nullish(),
            sroItemSerialNo: z.string().nullish(),
            quantity: z.number().positive(),
            discount: z.number().min(0).default(0),
            valueSalesExcludingST: z.number().min(0).optional(),
            salesTaxApplicable: z.number().min(0).optional(),
            furtherTax: z.number().min(0).optional(),
            fedPayable: z.number().min(0).optional(),
            extraTax: z.number().min(0).optional(),
            totalTax: z.number().min(0).optional(),
            totalInvoiceValue: z.number().min(0).optional(),
        }).superRefine((value, ctx) => {
            if (value.productId) return

            if (!normalizeOptionalText(value.name)) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: 'Product name is required when productId is not provided.',
                    path: ['name'],
                })
            }

            if (value.price == null) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: 'Price is required when productId is not provided.',
                    path: ['price'],
                })
            }

            if (value.taxRate == null) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: 'Tax rate is required when productId is not provided.',
                    path: ['taxRate'],
                })
            }
        }),
    ).min(1),
    invoiceType: z.enum(['Sale Invoice', 'Debit Note']).default('Sale Invoice'),
    // FBR-issued number of the original invoice; required for a Debit Note
    invoiceRefNo: z.string().trim().optional(),
}).refine(
    (value) => value.invoiceType !== 'Debit Note' || !!value.invoiceRefNo,
    { message: 'A Debit Note needs the original FBR invoice number.', path: ['invoiceRefNo'] },
)

export async function POST(req: NextRequest) {
    const { tenant, userId } = await getTenantFromSession()

    const subscriptionBlock = await getSubscriptionBlockReason(tenant.id)
    if (subscriptionBlock) {
        return NextResponse.json({ error: subscriptionBlock, subscriptionRequired: true }, { status: 402 })
    }

    // Check plan limit
    const limit = await checkPlanLimit(tenant.id, 'maxInvoicesMonth')
    if (!limit.allowed) {
        return NextResponse.json(
            {
                error: `Monthly invoice limit reached (${limit.max}). Upgrade your plan.`,
                upgradeRequired: true,
            },
            { status: 403 },
        )
    }

    const parsed = CreateInvoiceSchema.safeParse(await req.json())
    if (!parsed.success) {
        return NextResponse.json({ error: formatValidationError(parsed.error) }, { status: 400 })
    }
    const body = parsed.data

    // Fetch catalog products with tenant guard
    const productIds = [...new Set(body.items.map((i) => i.productId).filter((id): id is string => Boolean(id)))]
    const products = await prisma.product.findMany({
        where: {
            tenantId: tenant.id,
            id: { in: productIds },
            isActive: true,
        },
    })

    if (products.length !== productIds.length) {
        return NextResponse.json({ error: 'One or more products not found' }, { status: 400 })
    }

    const productMap = new Map(products.map((p) => [p.id, p]))

    // Calculate totals
    let subtotal = 0
    let taxAmount = 0
    let discountAmount = 0

    const invoiceNumber = await getNextInvoiceNumber(tenant.id)
    const invoiceDate = parseInvoiceDate(body.invoiceDate)

    // Stamp the invoice with the tenant's current DI environment so sandbox and live invoices are separated
    const diCreds = await prisma.dICredentials.findUnique({ where: { tenantId: tenant.id }, select: { environment: true } })
    const diEnvironment = diCreds?.environment ?? 'SANDBOX'

    const invoice = await prisma.$transaction(async (tx) => {
        const invoiceItems = [] as Array<{
            productId: string
            hsCode: string
            name: string
            quantity: number
            unit: string
            unitPrice: number
            taxRate: number
            taxAmount: number
            diRate: string | null
            diUOM: string
            diSaleType: string | null
            diFixedNotifiedValueOrRetailPrice: number | null
            diSalesTaxWithheldAtSource: number | null
            extraTax: number | null
            furtherTax: number | null
            fedPayable: number | null
            sroScheduleNo: string | null
            sroItemSerialNo: string | null
            discount: number
            lineTotal: number
        }>

        for (const [index, item] of body.items.entries()) {
            let product = item.productId ? productMap.get(item.productId) : null

            if (!product) {
                const directName = normalizeOptionalText(item.name) ?? `POS Item ${index + 1}`
                let directHSCode = normalizeOptionalText(item.hsCode)
                if (!directHSCode) {
                    const defaultHS = await getDefaultHSCode()
                    directHSCode = defaultHS?.code
                }
                if (!directHSCode) {
                    throw new Error(`HS code could not be determined for item "${directName}" and no default HS code was found in database.`)
                }

                const directUnit = normalizeOptionalText(item.unit) ?? DEFAULT_FALLBACK_UOM
                const createdProduct = await tx.product.create({
                    data: {
                        tenantId: tenant.id,
                        name: directName,
                        sku: `POS-DRAFT-${Date.now()}-${index + 1}`,
                        hsCode: directHSCode,
                        price: item.price ?? 0,
                        taxRate: item.taxRate ?? 0,
                        unit: directUnit,
                        diUOM: directUnit,
                        diRate: normalizeOptionalText(item.diRate),
                        diSaleType: normalizeOptionalText(item.diSaleType),
                        diFixedNotifiedValueOrRetailPrice: item.diFixedNotifiedValueOrRetailPrice ?? null,
                        sroScheduleNo: normalizeOptionalText(item.sroScheduleNo),
                        sroItemSerialNo: normalizeOptionalText(item.sroItemSerialNo),
                        isActive: false,
                    },
                })
                product = createdProduct
            }

            const unitPrice = Number(item.price ?? product.price)
            const qty = item.quantity
            const itemDiscount = item.discount ?? 0
            const lineSubtotal = unitPrice * qty
            const taxableAmount = item.valueSalesExcludingST ?? (lineSubtotal - itemDiscount)
            const taxRate = Number(item.taxRate ?? product.taxRate)
            const directSaleType = normalizeOptionalText(item.diSaleType)
            const productSaleType = normalizeOptionalText(product.diSaleType)
            const resolvedSaleType = directSaleType ?? productSaleType ?? null
            const resolvedRate = resolveDIRateDescriptor({
                diRate: normalizeOptionalText(item.diRate) ?? product.diRate,
                taxRate,
                diSaleType: resolvedSaleType,
            })

            // The notified/retail price is stored per unit on the product; the DI tax base
            // (and the value we later send as fixedNotifiedValueOrRetailPrice) is the line total.
            const notifiedUnitPrice = item.diFixedNotifiedValueOrRetailPrice != null
                ? Number(item.diFixedNotifiedValueOrRetailPrice)
                : product.diFixedNotifiedValueOrRetailPrice != null
                    ? Number(product.diFixedNotifiedValueOrRetailPrice)
                    : null
            const notifiedLineValue = notifiedUnitPrice != null ? notifiedUnitPrice * qty : null
            const salesTaxApplicable = item.salesTaxApplicable ?? calculateSalesTaxApplicable({
                saleType: resolvedSaleType,
                taxRate,
                taxableValue: taxableAmount,
                retailPrice: notifiedLineValue,
            })
            const furtherTax = item.furtherTax ?? Number(product.furtherTax ?? 0)
            const fedPayable = item.fedPayable ?? Number(product.fedPayable ?? 0)
            const extraTax = item.extraTax ?? Number(product.extraTax ?? 0)
            const totalTaxLine = item.totalTax ?? (salesTaxApplicable + furtherTax + fedPayable + extraTax)
            const lineTotal = item.totalInvoiceValue ?? (taxableAmount + totalTaxLine)
            const unit = normalizeOptionalText(item.unit) ?? product.unit ?? DEFAULT_FALLBACK_UOM

            subtotal += lineSubtotal
            taxAmount += totalTaxLine
            discountAmount += itemDiscount

            invoiceItems.push({
                productId: product.id,
                hsCode: normalizeOptionalText(item.hsCode) ?? product.hsCode,
                name: normalizeOptionalText(item.name) ?? product.name,
                quantity: qty,
                unit,
                unitPrice,
                taxRate,
                taxAmount: totalTaxLine,
                diRate: resolvedRate || null,
                diUOM: unit,
                diSaleType: resolvedSaleType,
                diFixedNotifiedValueOrRetailPrice: notifiedLineValue,
                diSalesTaxWithheldAtSource: product.diSalesTaxWithheldAtSource != null
                    ? Number(product.diSalesTaxWithheldAtSource)
                    : null,
                extraTax: item.extraTax != null ? Number(item.extraTax) : product.extraTax != null ? Number(product.extraTax) : null,
                furtherTax: item.furtherTax != null ? Number(item.furtherTax) : product.furtherTax != null ? Number(product.furtherTax) : null,
                fedPayable: item.fedPayable != null ? Number(item.fedPayable) : product.fedPayable != null ? Number(product.fedPayable) : null,
                sroScheduleNo: normalizeOptionalText(item.sroScheduleNo) ?? product.sroScheduleNo,
                sroItemSerialNo: normalizeOptionalText(item.sroItemSerialNo) ?? product.sroItemSerialNo,
                discount: itemDiscount,
                lineTotal,
            })
        }

        const totalAmount = subtotal - discountAmount + taxAmount

        return tx.invoice.create({
            data: {
                tenantId: tenant.id,
                userId,
                terminalId: body.terminalId,
                invoiceNumber,
                // Falls back to the schema default (now()) when the client omits it
                ...(invoiceDate ? { invoiceDate } : {}),
                buyerNTN: body.buyerNTN,
                buyerName: body.buyerName,
                buyerPhone: body.buyerPhone,
                buyerProvince: body.buyerProvince,
                buyerAddress: body.buyerAddress,
                buyerRegistrationType: body.buyerRegistrationType,
                customerId: body.customerId,
                subtotal,
                taxAmount,
                discountAmount,
                totalAmount,
                paymentMethod: body.paymentMethod,
                status: 'DRAFT',
                invoiceType: body.invoiceType,
                ...(body.invoiceType === 'Debit Note'
                    ? { invoiceRefNo: body.invoiceRefNo, diReferenceInvoiceNo: body.invoiceRefNo }
                    : {}),
                diEnvironment,
                items: { create: invoiceItems },
            },
            include: { items: true },
        })
    })

    return NextResponse.json({ invoice }, { status: 201 })
}

export async function GET(req: NextRequest) {
    const { tenant } = await getTenantFromSession()
    const { searchParams } = new URL(req.url)

    const page = Number(searchParams.get('page') ?? 1)
    const limit = Number(searchParams.get('limit') ?? 25)
    const status = searchParams.get('status')
    const q = searchParams.get('q')?.trim()
    const fromParam = searchParams.get('from')
    const toParam = searchParams.get('to')
    const paymentMethod = searchParams.get('paymentMethod')

    // Filter invoices by the tenant's current DI environment so sandbox and live invoices are separated
    const diCreds = await prisma.dICredentials.findUnique({ where: { tenantId: tenant.id }, select: { environment: true } })
    const diEnvironment = diCreds?.environment ?? 'SANDBOX'

    const dateFilter = fromParam || toParam ? {
        createdAt: {
            ...(fromParam ? { gte: new Date(fromParam) } : {}),
            ...(toParam ? { lte: new Date(new Date(toParam).setHours(23, 59, 59, 999)) } : {}),
        },
    } : {}

    const where = {
        tenantId: tenant.id,
        diEnvironment,
        ...(status ? { status: status as 'PENDING' | 'QUEUED' | 'SUBMITTED' | 'FAILED' | 'CONFIRMED' | 'DRAFT' | 'VALIDATED' | 'CANCELLED' } : {}),
        ...(paymentMethod ? { paymentMethod: paymentMethod as 'CASH' | 'CARD' | 'BANK_TRANSFER' } : {}),
        ...(q ? {
            OR: [
                { invoiceNumber: { contains: q, mode: 'insensitive' as const } },
                { buyerName: { contains: q, mode: 'insensitive' as const } },
                { buyerNTN: { contains: q, mode: 'insensitive' as const } },
            ],
        } : {}),
        ...dateFilter,
    }

    // Date boundaries for stats
    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)

    const [invoices, total, todayAgg, monthAgg, invoiceLimit] = await Promise.all([
        prisma.invoice.findMany({
            where,
            include: { items: true, user: { select: { name: true } } },
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit,
        }),
        prisma.invoice.count({ where }),
        prisma.invoice.aggregate({
            where: { tenantId: tenant.id, createdAt: { gte: todayStart } },
            _count: true,
            _sum: { totalAmount: true },
        }),
        prisma.invoice.aggregate({
            where: { tenantId: tenant.id, createdAt: { gte: monthStart } },
            _count: true,
            _sum: { totalAmount: true },
        }),
        checkPlanLimit(tenant.id, 'maxInvoicesMonth'),
    ])

    return NextResponse.json({
        invoices,
        data: invoices,
        total,
        page,
        pages: Math.ceil(total / limit),
        meta: {
            todayCount: todayAgg._count,
            todaySales: Number(todayAgg._sum.totalAmount ?? 0),
            monthCount: monthAgg._count,
            monthSales: Number(monthAgg._sum.totalAmount ?? 0),
            total,
            totalPages: Math.ceil(total / limit),
            invoiceLimit: {
                current: invoiceLimit.current,
                max: invoiceLimit.max,
                allowed: invoiceLimit.allowed,
            },
        },
    })
}
