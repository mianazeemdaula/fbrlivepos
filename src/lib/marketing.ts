type Limit = number | 'unlimited'

export type MarketingPlan = {
    id: string
    name: string
    tagline: string
    currency: string
    monthlyPrice: number | null
    annualPrice: number | null
    trialDays: number
    invoicesPerMonth: Limit
    users: Limit
    products: Limit
    posTerminals: Limit
    badge?: string
    highlight?: boolean
    features: string[]
}

// Product facts only: no customer counts or rates until they are real and measured.
export const trustStats = [
    { value: 'IRN + QR', label: 'On every accepted invoice' },
    { value: 'Sandbox', label: 'Test with FBR before going live' },
    { value: '<2s', label: 'DI response target' },
    { value: 'No setup fee', label: 'Local PKR pricing' },
]

export const featureHighlights = [
    {
        title: 'Real-time FBR submission',
        description: "Invoices are submitted in real time to FBR's Digital Invoicing system through PRAL, FBR's licensed integrator, with IRN and QR code on every receipt.",
    },
    {
        title: 'Multi-business workspace',
        description: 'Manage several businesses and teams with fully separated data.',
    },
    {
        title: 'Sandbox before live',
        description: 'Validate every scenario in FBR sandbox, then switch to production.',
    },
    {
        title: 'Audit-ready records',
        description: 'Every submission, response and change is logged for review.',
    },
]
