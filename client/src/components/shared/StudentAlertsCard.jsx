import { useState, useEffect, useCallback } from 'react'
import { AlertTriangle, CalendarCheck, CalendarDays, CalendarX, Check, History, PauseCircle, Sparkles } from 'lucide-react'
import api from '../../lib/api'
import { fmtDay, fmtDayLong, fmtTime, todayUk, ukDateKey } from '../../lib/datetime'
import { subjectLabel } from '../../lib/sessions'
import PauseAlertsModal, { addDays } from './PauseAlertsModal'

const REASON_LABEL = { holiday: 'on holiday', illness: 'ill', checked: 'hidden', other: 'away' }

// Explains why a student is flagged "needs attention" and offers the fixes
// that clear it. Renders nothing when there's nothing to say.
//   onRecordLesson / onPlanAi / onShowHistory / onEditLessons: page actions
//   onChanged: called after a fix so the page can refresh
export default function StudentAlertsCard({ studentId, studentName, onRecordLesson, onPlanAi, onShowHistory, onEditLessons, onChanged, refreshKey }) {
  const [data, setData] = useState(null)
  const [pausing, setPausing] = useState(null) // { defaultUntil, cancelFrom }
  const [busyId, setBusyId] = useState(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [picked, setPicked] = useState(() => new Set()) // missed lesson ids ticked

  const load = useCallback(() => {
    api.get(`/users/${studentId}/alerts`).then(r => setData(r.data)).catch(() => setData(null))
  }, [studentId])
  useEffect(() => { load() }, [load, refreshKey])
  useEffect(() => { setPicked(new Set()) }, [data])

  const togglePick = id => setPicked(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })

  async function act(id, fn, done) {
    setBusyId(id); setError(''); setNotice('')
    try {
      await fn()
      setNotice(done)
    } catch (e) {
      setError(e.response?.data?.error || 'That didn’t work, please try again')
    } finally {
      setBusyId(null)
      // Reload either way: a bulk action may have half-finished
      load(); onChanged?.()
    }
  }

  const resume = () => act('resume', () => api.post('/users/alerts/resume', { studentIds: [Number(studentId)] }), 'Warnings are back on.')
  const dismiss = () => act('dismiss', () => api.post('/users/alerts/pause', { studentIds: [Number(studentId)], until: addDays(todayUk(), 7), reason: 'checked' }), 'Hidden for 7 days. It comes back if there’s still nothing recorded by then.')
  const markAttended = l => act(`att-${l.id}`, () => api.put(`/sessions/${l.id}`, { attendedAt: l.scheduledAt }), `Marked ${fmtDay(l.scheduledAt)} as attended.`)
  const cancel = l => act(`can-${l.id}`, () => api.post(`/sessions/${l.id}/cancel`, { moveWork: 'next' }), `Cancelled ${fmtDay(l.scheduledAt)}.`)
  const plural = n => `${n} lesson${n === 1 ? '' : 's'}`
  // Several at once. Cancel latest first so planned work moves straight past them all.
  const markManyAttended = list => act('many', async () => {
    for (const l of list) await api.put(`/sessions/${l.id}`, { attendedAt: l.scheduledAt })
  }, `Marked ${plural(list.length)} as attended.`)
  const cancelMany = list => act('many', async () => {
    for (const l of [...list].sort((a, b) => new Date(b.scheduledAt) - new Date(a.scheduledAt))) {
      await api.post(`/sessions/${l.id}/cancel`, { moveWork: 'next' })
    }
  }, `Cancelled ${plural(list.length)}.`)

  if (!data) return null
  const first = (studentName || '').split(' ')[0] || 'This student'

  if (data.paused) {
    return (
      <div className="card mb-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-600 flex items-center gap-2">
          <PauseCircle className="icon text-gray-400" aria-hidden />
          Warnings paused until {fmtDayLong(data.paused.until)}
          {data.paused.reason ? ` (${REASON_LABEL[data.paused.reason] || data.paused.reason})` : ''}.
        </p>
        <div className="flex items-center gap-2">
          {notice && <span role="status" className="text-xs text-forest-700">{notice}</span>}
          {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
          <button type="button" onClick={resume} disabled={busyId === 'resume'} className="btn-ghost btn-sm">Turn warnings back on</button>
        </div>
      </div>
    )
  }

  if (!data.alerts?.length) {
    return notice ? <p role="status" className="text-sm text-forest-700 bg-forest-50 border border-forest-100 rounded-lg px-3 py-2 mb-6">{notice}</p> : null
  }

  return (
    <section className="card mb-6 border-amber-200" aria-labelledby="alerts-title">
      <h2 id="alerts-title" className="flex items-center gap-2 text-amber-800 font-semibold text-sm mb-3">
        <AlertTriangle className="icon" aria-hidden /> Why {first} needs attention
      </h2>

      <div className="space-y-4">
        {data.alerts.map(a => (
          <div key={a.code} className="border-t border-gray-100 pt-3 first:border-0 first:pt-0">
            <p className="font-medium text-gray-900">{a.title}</p>
            <p className="text-sm text-gray-600 mt-0.5">{a.summary}</p>

            {a.lessons?.length > 0 && (() => {
              const sel = a.lessons.filter(l => picked.has(l.id))
              const allOn = sel.length === a.lessons.length
              return (
                <div className="mt-2 border border-gray-100 rounded-lg">
                  {a.lessons.length > 1 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-gray-50 rounded-t-lg border-b border-gray-100">
                      <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                        <input type="checkbox" checked={allOn} ref={el => { if (el) el.indeterminate = sel.length > 0 && !allOn }}
                          onChange={() => setPicked(allOn ? new Set() : new Set(a.lessons.map(l => l.id)))} />
                        {sel.length ? `${sel.length} selected` : 'Select all'}
                      </label>
                      {sel.length > 0 && (
                        <span className="flex gap-1.5">
                          <button type="button" onClick={() => markManyAttended(sel)} disabled={!!busyId} className="btn-secondary btn-sm">
                            <Check className="icon-sm" aria-hidden /> {sel.length === 1 ? 'It happened' : `All ${sel.length} happened`}
                          </button>
                          <button type="button" onClick={() => cancelMany(sel)} disabled={!!busyId} className="btn-secondary btn-sm">
                            <CalendarX className="icon-sm" aria-hidden /> Cancel {sel.length === 1 ? 'it' : `all ${sel.length}`}
                          </button>
                        </span>
                      )}
                    </div>
                  )}
                  <ul className="divide-y divide-gray-100">
                    {a.lessons.map(l => (
                      <li key={l.id} className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm ${picked.has(l.id) ? 'bg-redwood-50/40' : ''}`}>
                        <label className="flex items-center gap-2 tabular-nums text-gray-700 cursor-pointer">
                          {a.lessons.length > 1 && <input type="checkbox" checked={picked.has(l.id)} onChange={() => togglePick(l.id)} aria-label={`Select ${fmtDay(l.scheduledAt)}`} />}
                          {fmtDay(l.scheduledAt)}, {fmtTime(l.scheduledAt)}{l.subject ? ` · ${subjectLabel(l.subject)}` : ''}
                        </label>
                        <span className="flex gap-1.5">
                          <button type="button" onClick={() => markAttended(l)} disabled={!!busyId} className="btn-ghost btn-sm">
                            <Check className="icon-sm" aria-hidden /> It happened
                          </button>
                          <button type="button" onClick={() => cancel(l)} disabled={!!busyId} className="btn-ghost btn-sm">
                            <CalendarX className="icon-sm" aria-hidden /> Cancel it
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })()}

            {a.lowest?.length > 0 && (
              <ul className="mt-2 text-sm text-gray-600 space-y-0.5">
                {a.lowest.map((x, i) => (
                  <li key={i} className="flex justify-between gap-3"><span className="truncate">{x.title}</span><span className="tabular-nums text-red-700">{x.score}%</span></li>
                ))}
              </ul>
            )}

            {a.nextLesson && a.cause === 'no_lessons' && (
              <p className="text-xs text-gray-500 mt-1.5 flex items-center gap-1.5">
                <CalendarDays className="icon-sm" aria-hidden /> Next lesson {fmtDay(a.nextLesson.scheduledAt)}, {fmtTime(a.nextLesson.scheduledAt)}
              </p>
            )}

            <p className="text-sm text-gray-500 mt-2">{a.hint}</p>

            <div className="flex flex-wrap gap-2 mt-3">
              {a.fixes.includes('away') && (
                <button type="button" className="btn-primary btn-sm" onClick={() => setPausing({
                  // Back the day before their next lesson; cancel from the first missed one
                  defaultUntil: a.nextLesson ? addDays(ukDateKey(a.nextLesson.scheduledAt), -1) : undefined,
                  cancelFrom: a.lessons?.length ? ukDateKey(a.lessons[0].scheduledAt) : undefined,
                })}>
                  <PauseCircle className="icon-sm" aria-hidden /> On holiday or away
                </button>
              )}
              {a.fixes.includes('record_lesson') && onRecordLesson && (
                <button type="button" className="btn-secondary btn-sm" onClick={onRecordLesson}>
                  <CalendarCheck className="icon-sm" aria-hidden /> Record what was done
                </button>
              )}
              {a.fixes.includes('weekly_lessons') && onEditLessons && (
                <button type="button" className="btn-secondary btn-sm" onClick={onEditLessons}>
                  <CalendarDays className="icon-sm" aria-hidden /> Set weekly lessons
                </button>
              )}
              {a.fixes.includes('plan_ai') && onPlanAi && (
                <button type="button" className="btn-secondary btn-sm" onClick={onPlanAi}>
                  <Sparkles className="icon-sm" aria-hidden /> Plan easier work with AI
                </button>
              )}
              {a.fixes.includes('history') && onShowHistory && (
                <button type="button" className="btn-secondary btn-sm" onClick={onShowHistory}>
                  <History className="icon-sm" aria-hidden /> See results
                </button>
              )}
              {a.fixes.includes('dismiss') && (
                <button type="button" className="btn-ghost btn-sm" onClick={dismiss} disabled={!!busyId}>
                  Looks fine, hide for 7 days
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {notice && <p role="status" className="text-sm text-forest-700 mt-3">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-700 mt-3">{error}</p>}

      {pausing && (
        <PauseAlertsModal
          students={[{ id: Number(studentId), name: studentName || 'Student' }]}
          defaultUntil={pausing.defaultUntil}
          cancelFrom={pausing.cancelFrom}
          onClose={() => setPausing(null)}
          onDone={r => { setNotice(`Warnings paused${r.cancelled ? `, ${r.cancelled} lesson${r.cancelled === 1 ? '' : 's'} cancelled` : ''}.`); load(); onChanged?.() }}
        />
      )}
    </section>
  )
}
