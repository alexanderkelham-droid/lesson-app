import { useState, useEffect, useId } from 'react'
import { X, PauseCircle } from 'lucide-react'
import api from '../../lib/api'
import { todayUk, fmtDayLong } from '../../lib/datetime'

const REASONS = [
  { key: 'holiday', label: 'On holiday' },
  { key: 'illness', label: 'Ill' },
  { key: 'other',   label: 'Other break' },
]

const addDays = (key, n) => {
  const d = new Date(`${key}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// Pause "needs attention" warnings for one or more students (holiday, illness)
// until a date, optionally cancelling their lessons in that period. Their
// planned work moves to the first lesson after the break.
//   students: [{ id, name }]
//   defaultUntil: 'YYYY-MM-DD' (defaults to two weeks from today)
//   cancelFrom: 'YYYY-MM-DD' — earliest lesson to cancel (e.g. first missed one)
export default function PauseAlertsModal({ students, defaultUntil, cancelFrom, onClose, onDone }) {
  const today = todayUk()
  const [until, setUntil] = useState(defaultUntil && defaultUntil > today ? defaultUntil : addDays(today, 14))
  const [reason, setReason] = useState('holiday')
  const [cancelLessons, setCancelLessons] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const titleId = useId()
  const from = cancelFrom && cancelFrom < today ? cancelFrom : today
  const many = students.length > 1

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !busy) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await api.post('/users/alerts/pause', {
        studentIds: students.map(s => s.id), until, reason, cancelLessons, from,
      })
      onDone?.(r.data)
      onClose()
    } catch (err) {
      setError(err.response?.data?.error || 'Could not pause the warnings')
    } finally {
      setBusy(false)
    }
  }

  const untilLabel = until ? fmtDayLong(new Date(`${until}T12:00:00Z`)) : ''

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 p-4" onClick={() => !busy && onClose()}>
      <form role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={submit}
        className="modal-panel w-full max-w-md p-6" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-2">
            <span className="w-9 h-9 rounded-full bg-redwood-50 text-redwood-700 flex items-center justify-center"><PauseCircle className="icon" aria-hidden /></span>
            <h2 id={titleId} className="section-title">
              {many ? `Pause warnings for ${students.length} students` : `${students[0]?.name.split(' ')[0]} is away`}
            </h2>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="btn-ghost btn-sm" aria-label="Close"><X className="icon-sm" aria-hidden /></button>
        </div>

        <p className="text-sm text-gray-600 mb-4">
          No “needs attention” warnings until they're back. The clock for “no recent work” restarts from that date, so they won't be flagged on their first day back.
        </p>

        {many && (
          <p className="text-xs text-gray-500 mb-4 max-h-20 overflow-y-auto">{students.map(s => s.name).join(', ')}</p>
        )}

        <fieldset className="mb-4">
          <legend className="label">Reason</legend>
          <div className="flex flex-wrap gap-2">
            {REASONS.map(r => (
              <label key={r.key} className={`btn-sm ${reason === r.key ? 'btn-primary' : 'btn-secondary'} cursor-pointer`}>
                <input type="radio" name="reason" value={r.key} checked={reason === r.key} onChange={() => setReason(r.key)} className="sr-only" />
                {r.label}
              </label>
            ))}
          </div>
        </fieldset>

        <label className="label" htmlFor={`${titleId}-until`}>Away until (warnings come back the day after)</label>
        <input id={`${titleId}-until`} type="date" className="input mb-1" required
          min={addDays(today, 1)} max={addDays(today, 120)} value={until} onChange={e => setUntil(e.target.value)} />
        <div className="flex flex-wrap gap-1.5 mb-4">
          {[7, 14, 21].map(n => (
            <button key={n} type="button" className="btn-ghost btn-sm" onClick={() => setUntil(addDays(today, n))}>{n / 7} week{n > 7 ? 's' : ''}</button>
          ))}
        </div>

        <label className="flex items-start gap-2 text-sm text-gray-700 mb-5 cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={cancelLessons} onChange={e => setCancelLessons(e.target.checked)} />
          <span>
            Also cancel their lessons from {fmtDayLong(new Date(`${from}T12:00:00Z`))} to {untilLabel}
            <span className="block text-xs text-gray-500">Lessons already marked attended or with finished work are kept. Planned work moves to the first lesson after the break.</span>
          </span>
        </label>

        {error && <p role="alert" className="text-sm text-red-700 mb-3">{error}</p>}

        <div className="flex gap-3">
          <button type="button" onClick={onClose} disabled={busy} className="btn-secondary flex-1">Cancel</button>
          <button type="submit" disabled={busy || !until} className="btn-primary flex-1">{busy ? 'Saving…' : 'Pause warnings'}</button>
        </div>
      </form>
    </div>
  )
}

export { addDays }
