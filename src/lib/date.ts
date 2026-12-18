/**
 * Utility functions for Pakistan Standard Time (PKT - UTC+5 / Asia/Karachi)
 */

/**
 * PRAL returns `dated` as PKT wall time with no zone ("2025-05-13 12:01:41"). `new Date()` would read it in the
 * server's own zone, shifting it by hours, so pin it to +05:00. Strings that already carry a zone pass through.
 */
export function parsePralDate(dated: string | null | undefined): Date | null {
    if (!dated) return null
    const s = dated.trim()
    const d = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)
        ? new Date(`${s.replace(' ', 'T')}+05:00`)
        : new Date(s)
    return isNaN(d.getTime()) ? null : d
}

export function formatPKTDateTime(dateInput: string | Date | number | null | undefined): string {
    if (!dateInput) return '—'
    const d = new Date(dateInput)
    if (isNaN(d.getTime())) return '—'

    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Karachi',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
        }).formatToParts(d)

        const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
        return `${get('day')}/${get('month')}/${get('year')}, ${get('hour')}:${get('minute')} ${get('dayPeriod').toUpperCase()}`
    } catch {
        return d.toLocaleString()
    }
}

export function formatPKTDate(dateInput: string | Date | number | null | undefined): string {
    if (!dateInput) return '—'
    const d = new Date(dateInput)
    if (isNaN(d.getTime())) return '—'

    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Karachi',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
        }).formatToParts(d)

        const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
        return `${get('day')}/${get('month')}/${get('year')}`
    } catch {
        return d.toLocaleDateString()
    }
}

export function formatPKTTime(dateInput: string | Date | number | null | undefined): string {
    if (!dateInput) return '—'
    const d = new Date(dateInput)
    if (isNaN(d.getTime())) return '—'

    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Karachi',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
        }).formatToParts(d)

        const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
        return `${get('hour')}:${get('minute')} ${get('dayPeriod').toUpperCase()}`
    } catch {
        return d.toLocaleTimeString()
    }
}
