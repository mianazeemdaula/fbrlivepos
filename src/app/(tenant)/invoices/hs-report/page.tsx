'use client'

import { useEffect, useState } from 'react'

interface HSRow {
    hsCode: string
    unit: string
    lines: number
    quantity: number
    value: number
    tax: number
    returnedQty: number
}

function fmt(n: number, digits = 2) {
    return n.toLocaleString('en-PK', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

const inputCls = 'rounded-input border border-border bg-canvas px-3 py-2 text-sm text-ink focus:outline-none focus:border-primary'

export default function HSCodeReportPage() {
    const today = new Date().toISOString().slice(0, 10)
    const firstOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10)

    const [from, setFrom] = useState(firstOfMonth)
    const [to, setTo] = useState(today)
    const [hsCode, setHsCode] = useState('')
    const [rows, setRows] = useState<HSRow[]>([])
    const [loading, setLoading] = useState(false)

    // Each filter change aborts the previous request, so a slow reply for an older filter can't overwrite the table.
    useEffect(() => {
        const ctrl = new AbortController()
        const params = new URLSearchParams()
        if (from) params.set('from', from)
        if (to) params.set('to', to)
        if (hsCode.trim()) params.set('hsCode', hsCode.trim())
        setLoading(true)
        fetch(`/api/invoices/hs-report?${params}`, { signal: ctrl.signal })
            .then(async res => { if (res.ok) setRows((await res.json()).rows ?? []) })
            .catch(() => { /* aborted or offline */ })
            .finally(() => { if (!ctrl.signal.aborted) setLoading(false) })
        return () => ctrl.abort()
    }, [from, to, hsCode])

    const totals = rows.reduce(
        (acc, r) => ({ value: acc.value + r.value, tax: acc.tax + r.tax, lines: acc.lines + r.lines }),
        { value: 0, tax: 0, lines: 0 },
    )
    const hsCount = new Set(rows.map(r => r.hsCode)).size

    function handleDownloadCSV() {
        const headers = ['HS Code', 'UOM', 'Sale Lines', 'Qty Sold (net)', 'Qty Returned', 'Tax (PKR)', 'Value incl. Tax (PKR)']
        const body = rows.map(r => [r.hsCode, r.unit, r.lines, r.quantity.toFixed(3), r.returnedQty.toFixed(3), r.tax.toFixed(2), r.value.toFixed(2)])
        body.push(['TOTALS', '', totals.lines, '', '', totals.tax.toFixed(2), totals.value.toFixed(2)])
        const csv = [headers, ...body].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
        const a = document.createElement('a')
        a.href = url
        a.download = `HS-Code-Sales-${from}-to-${to}.csv`
        a.click()
        URL.revokeObjectURL(url)
    }

    return (
        <div className="p-4 lg:p-6">
            <style>{`@media print { .no-print { display: none !important; } }`}</style>
            <div className="no-print mb-4 flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-page-title font-semibold tracking-tight text-ink">HS Code Sales Report</h1>
                    <p className="text-xs text-muted">FBR-confirmed invoices by invoice date. Debit Notes are subtracted.</p>
                </div>
                <div className="flex items-center gap-2">
                    <button onClick={handleDownloadCSV} disabled={rows.length === 0}
                        className="rounded-lg border border-border bg-white px-4 py-2 text-ui-xs font-medium text-ink hover:bg-surface disabled:opacity-40 transition-colors">
                        Download CSV
                    </button>
                    <button onClick={() => window.print()} disabled={rows.length === 0}
                        className="rounded-lg bg-primary px-4 py-2 text-ui-xs font-medium text-white hover:bg-primary-dark disabled:opacity-40 transition-colors">
                        Print
                    </button>
                </div>
            </div>

            <div className="no-print mb-5 flex flex-wrap items-end gap-3 rounded-card border border-border bg-white p-4 shadow-card">
                <div>
                    <label htmlFor="hs-from" className="mb-1 block text-xs font-medium text-muted">From</label>
                    <input id="hs-from" type="date" value={from} onChange={e => setFrom(e.target.value)} className={inputCls} />
                </div>
                <div>
                    <label htmlFor="hs-to" className="mb-1 block text-xs font-medium text-muted">To</label>
                    <input id="hs-to" type="date" value={to} onChange={e => setTo(e.target.value)} className={inputCls} />
                </div>
                <div className="flex-1 min-w-[200px]">
                    <label htmlFor="hs-code" className="mb-1 block text-xs font-medium text-muted">HS Code</label>
                    <input id="hs-code" type="text" value={hsCode} onChange={e => setHsCode(e.target.value)}
                        placeholder="e.g. 0101.2100" className={`w-full ${inputCls} placeholder:text-muted`} />
                </div>
            </div>

            <div className="mb-5 grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                    { label: 'HS Codes', value: String(hsCount) },
                    { label: 'Sale Lines', value: String(totals.lines) },
                    { label: 'Tax', value: `PKR ${fmt(totals.tax)}` },
                    { label: 'Value (incl. tax)', value: `PKR ${fmt(totals.value)}` },
                ].map(card => (
                    <div key={card.label} className="rounded-card border border-border bg-white p-4 shadow-card">
                        <p className="text-xs font-medium uppercase tracking-caps text-muted">{card.label}</p>
                        <p className="mt-1 text-lg font-semibold text-ink truncate">{card.value}</p>
                    </div>
                ))}
            </div>

            <div className="rounded-card border border-border bg-white shadow-card overflow-x-auto">
                {loading ? (
                    <div className="p-8 text-center text-sm text-muted">Loading…</div>
                ) : rows.length === 0 ? (
                    <div className="p-12 text-center text-sm text-muted">No confirmed sales found for the selected filters.</div>
                ) : (
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="border-b border-border bg-surface-subtle">
                                {['HS Code', 'UOM', 'Sale Lines', 'Qty Sold (net)', 'Qty Returned', 'Tax', 'Value (incl. tax)'].map((h, i) => (
                                    <th key={h} className={`px-3 py-2 text-xs font-medium text-muted whitespace-nowrap ${i < 2 ? 'text-left' : 'text-right'}`}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(r => (
                                <tr key={`${r.hsCode}|${r.unit}`} className="border-b border-border-muted hover:bg-surface-subtle transition-colors">
                                    <td className="px-3 py-2 font-mono font-medium text-ink whitespace-nowrap">{r.hsCode}</td>
                                    <td className="px-3 py-2 text-xs text-muted">{r.unit}</td>
                                    <td className="px-3 py-2 text-right text-muted">{r.lines}</td>
                                    <td className="px-3 py-2 text-right font-semibold text-ink">{fmt(r.quantity, 3)}</td>
                                    <td className="px-3 py-2 text-right text-muted">{r.returnedQty ? fmt(r.returnedQty, 3) : '—'}</td>
                                    <td className="px-3 py-2 text-right text-ink">PKR {fmt(r.tax)}</td>
                                    <td className="px-3 py-2 text-right font-semibold text-ink">PKR {fmt(r.value)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr className="border-t-2 border-border bg-surface-subtle font-semibold">
                                <td colSpan={2} className="px-3 py-2 text-ink">Totals</td>
                                <td className="px-3 py-2 text-right text-ink">{totals.lines}</td>
                                <td colSpan={2} />
                                <td className="px-3 py-2 text-right text-ink">PKR {fmt(totals.tax)}</td>
                                <td className="px-3 py-2 text-right text-ink">PKR {fmt(totals.value)}</td>
                            </tr>
                        </tfoot>
                    </table>
                )}
            </div>
        </div>
    )
}
