'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'

export interface ReversibleLine {
    id: string
    name: string
    quantity: number
    unitPrice: number
    totalPrice: number
    reservedQuantity: number
}

interface Props {
    invoiceId: string
    invoiceNumber: string
    diInvoiceNumber: string
    invoiceDate: string
    windowDays: number
    items: ReversibleLine[]
    onClose: () => void
    onDone: () => void
}

type Step = 'form' | 'creating' | 'validating' | 'confirming' | 'done' | 'failed'

const todayPKT = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date())
const round3 = (value: number) => Math.round(value * 1000) / 1000

async function postJson(url: string, body: unknown) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    return { ok: res.ok, json }
}

type FbrErrorBody = {
    error?: string
    errors?: Array<{ code: string; message: string; item?: string }>
    eligibility?: { issues?: Array<{ message: string }> }
}

function describeFbrErrors(json: FbrErrorBody) {
    if (json.errors?.length) {
        return json.errors.map((e) => `${e.code ? `[${e.code}] ` : ''}${e.item ? `${e.item}: ` : ''}${e.message}`).join('\n')
    }
    if (json.eligibility?.issues?.length) return json.eligibility.issues.map((issue) => issue.message).join('\n')
    return json.error ?? 'FBR rejected the Debit Note.'
}

export default function ReverseInvoiceModal({ invoiceId, invoiceNumber, diInvoiceNumber, invoiceDate, windowDays, items, onClose, onDone }: Props) {
    const [mode, setMode] = useState<'full' | 'partial'>('full')
    const [reason, setReason] = useState('')
    const [date, setDate] = useState(todayPKT())
    const [quantities, setQuantities] = useState<Record<string, string>>({})
    const [step, setStep] = useState<Step>('form')
    const [error, setError] = useState<string | null>(null)
    const [note, setNote] = useState<{ id: string; invoiceNumber: string; diInvoiceNumber?: string } | null>(null)

    const lines = useMemo(() => items.map((item) => ({ ...item, left: round3(Math.max(0, item.quantity - item.reservedQuantity)) })), [items])
    const minDate = invoiceDate.slice(0, 10)
    const busy = step === 'creating' || step === 'validating' || step === 'confirming'

    const estimate = useMemo(() => lines.reduce((sum, line) => {
        const qty = mode === 'full' ? line.left : Number(quantities[line.id] || 0)
        return sum + (line.quantity ? (line.totalPrice * Math.min(qty, line.left)) / line.quantity : 0)
    }, 0), [lines, mode, quantities])

    async function submit() {
        setError(null)
        if (reason.trim().length < 3) return setError('Give a reason for the reversal.')

        let selected: Array<{ itemId: string; quantity: number }> | undefined
        if (mode === 'partial') {
            selected = lines
                .map((line) => ({ itemId: line.id, quantity: Number(quantities[line.id] || 0) }))
                .filter((line) => line.quantity > 0)
            if (!selected.length) return setError('Enter a quantity for at least one line.')
            const over = selected.find((sel) => sel.quantity > (lines.find((l) => l.id === sel.itemId)?.left ?? 0))
            if (over) return setError('A quantity is more than what is left to reverse on that line.')
        }

        // 1. Draft the Debit Note
        setStep('creating')
        const created = await postJson(`/api/invoices/${invoiceId}/reverse`, { reason: reason.trim(), invoiceDate: date, lines: selected })
        if (!created.ok) {
            setStep('form')
            return setError(created.json.error ?? 'Could not create the Debit Note.')
        }
        const draft = created.json.note as { id: string; invoiceNumber: string }
        setNote(draft)

        // 2. Dry-run against FBR, 3. post it for real
        setStep('validating')
        const validated = await postJson(`/api/invoices/${draft.id}/action`, { action: 'validate' })
        if (!validated.ok || validated.json.valid === false) {
            setStep('failed')
            return setError(describeFbrErrors(validated.json))
        }

        setStep('confirming')
        const confirmed = await postJson(`/api/invoices/${draft.id}/action`, { action: 'confirm' })
        if (!confirmed.ok || !confirmed.json.valid) {
            setStep('failed')
            return setError(describeFbrErrors({ ...confirmed.json, error: confirmed.json.response?.validationResponse?.error ?? confirmed.json.error }))
        }

        setNote({ ...draft, diInvoiceNumber: confirmed.json.diInvoiceNumber })
        setStep('done')
        onDone()
    }

    const stepLabel: Record<Step, string> = {
        form: '',
        creating: 'Creating Debit Note…',
        validating: 'Validating with FBR…',
        confirming: 'Posting to FBR…',
        done: '',
        failed: '',
    }

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
            onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}
        >
            <div className="bg-card rounded-card shadow-card relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden">
                <div className="flex items-center justify-between border-b border-border px-6 py-4">
                    <div>
                        <p className="text-xs font-medium uppercase tracking-caps text-muted">Reverse sale in FBR</p>
                        <h2 className="mt-1 text-lg font-bold text-ink">{invoiceNumber}</h2>
                        <p className="text-xs font-mono text-muted break-all">FBR #{diInvoiceNumber}</p>
                    </div>
                    <button
                        onClick={onClose}
                        disabled={busy}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-surface text-muted hover:bg-surface-subtle hover:text-ink disabled:opacity-50"
                    >
                        ✕
                    </button>
                </div>

                <div className="flex-1 overflow-auto p-6 space-y-4 text-sm">
                    {step === 'done' && note ? (
                        <div className="rounded-input border border-success-bg bg-success-bg p-4 text-success space-y-1">
                            <p className="font-medium">FBR accepted Debit Note {note.invoiceNumber}.</p>
                            {note.diInvoiceNumber && <p className="font-mono text-xs break-all">FBR #{note.diInvoiceNumber}</p>}
                            <Link href={`/invoices/${note.id}`} className="text-xs underline">Open the Debit Note</Link>
                        </div>
                    ) : (
                        <>
                            <p className="text-muted">
                                FBR does not allow an issued invoice to be cancelled. This posts a <b className="text-ink">Debit Note</b> that
                                references the original FBR number. It must be dated on or after the invoice and within {windowDays} days of it.
                            </p>

                            <div className="flex gap-2">
                                {(['full', 'partial'] as const).map((m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        disabled={busy}
                                        onClick={() => setMode(m)}
                                        className={`rounded-lg px-3 py-1.5 text-xs font-medium border ${mode === m ? 'bg-primary text-white border-primary' : 'border-border text-muted hover:text-ink'}`}
                                    >
                                        {m === 'full' ? 'Full reversal' : 'Some items / quantities'}
                                    </button>
                                ))}
                            </div>

                            <table className="w-full">
                                <thead>
                                    <tr className="border-b border-border bg-surface-subtle text-xs text-muted">
                                        <th className="px-3 py-2 text-left font-medium">Item</th>
                                        <th className="px-3 py-2 text-right font-medium">Sold</th>
                                        <th className="px-3 py-2 text-right font-medium">Left</th>
                                        <th className="px-3 py-2 text-right font-medium">Reverse</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {lines.map((line) => (
                                        <tr key={line.id} className="border-b border-border">
                                            <td className="px-3 py-2 text-ink">{line.name}</td>
                                            <td className="px-3 py-2 text-right text-muted">{line.quantity}</td>
                                            <td className="px-3 py-2 text-right text-muted">{line.left}</td>
                                            <td className="px-3 py-2 text-right">
                                                {mode === 'full' ? (
                                                    <span className="text-ink">{line.left}</span>
                                                ) : (
                                                    <input
                                                        type="number"
                                                        min={0}
                                                        max={line.left}
                                                        step="any"
                                                        disabled={busy || line.left <= 0}
                                                        value={quantities[line.id] ?? ''}
                                                        onChange={(e) => setQuantities((q) => ({ ...q, [line.id]: e.target.value }))}
                                                        className="w-24 rounded-input border border-border bg-surface px-2 py-1 text-right text-ink"
                                                        placeholder="0"
                                                    />
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                                <label className="md:col-span-2 space-y-1">
                                    <span className="text-xs text-muted">Reason</span>
                                    <input
                                        value={reason}
                                        disabled={busy}
                                        onChange={(e) => setReason(e.target.value)}
                                        placeholder="e.g. Goods returned by customer"
                                        className="w-full rounded-input border border-border bg-surface px-3 py-2 text-ink"
                                    />
                                </label>
                                <label className="space-y-1">
                                    <span className="text-xs text-muted">Debit Note date</span>
                                    <input
                                        type="date"
                                        value={date}
                                        min={minDate}
                                        disabled={busy}
                                        onChange={(e) => setDate(e.target.value)}
                                        className="w-full rounded-input border border-border bg-surface px-3 py-2 text-ink"
                                    />
                                </label>
                            </div>

                            <p className="text-right text-ink">
                                Reversal value ≈ <b>PKR {estimate.toLocaleString(undefined, { maximumFractionDigits: 2 })}</b>
                            </p>
                        </>
                    )}

                    {error && (
                        <div className="rounded-input border border-error-bg bg-error-bg px-4 py-3 text-error whitespace-pre-wrap space-y-1">
                            <p>{error}</p>
                            {step === 'failed' && note && (
                                <p className="text-xs">
                                    The Debit Note was saved as{' '}
                                    <Link href={`/invoices/${note.id}`} className="underline">{note.invoiceNumber}</Link>.
                                    Fix it and resubmit from the invoices list, or delete it to free the quantity.
                                </p>
                            )}
                        </div>
                    )}
                </div>

                <div className="flex items-center justify-end gap-3 border-t border-border px-6 py-4">
                    {busy && <span className="mr-auto text-xs text-muted">{stepLabel[step]}</span>}
                    <button onClick={onClose} disabled={busy} className="rounded-lg px-4 py-2 text-ui-xs font-medium text-muted hover:text-ink disabled:opacity-50">
                        {step === 'done' ? 'Close' : 'Cancel'}
                    </button>
                    {step !== 'done' && step !== 'failed' && (
                        <button
                            onClick={submit}
                            disabled={busy}
                            className="rounded-lg bg-primary px-4 py-2 text-ui-xs font-medium text-white hover:bg-primary-dark disabled:opacity-50"
                        >
                            {busy ? 'Working…' : 'Reverse in FBR'}
                        </button>
                    )}
                </div>
            </div>
        </div>
    )
}
