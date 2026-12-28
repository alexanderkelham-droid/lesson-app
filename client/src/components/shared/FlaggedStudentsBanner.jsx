import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, ChevronDown, ChevronUp, EyeOff, PauseCircle, PlayCircle } from 'lucide-react'
import api from '../../lib/api'
import { fmtDay, todayUk } from '../../lib/datetime'
import PauseAlertsModal, { addDays } from './PauseAlertsModal'

const isAbsence = s => s.flagCodes?.some(c => c === 'unrecorded_lessons' || c === 'no_lessons')
const REASON_LABEL = { holiday: 'holiday', illness: 'ill', checked: 'hidden', other: 'away' }
const plural = (n, w = 'student') => `${n} ${w}${n === 1 ? '' : 's'}`

function useSelection(ids) {
  const [picked, setPicked] = useState(() => new Set())
  const key = ids.join(',')
  // Forget students that are no longer in the list
  useEffect(() => { setPicked(prev => new Set([...prev].filter(id => ids.includes(id)))) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = id => setPicked(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  const all = ids.length > 0 && ids.every(id => picked.has(id))
  const toggleAll = () => setPicked(all ? new Set() : new Set(ids))
  return { picked, toggle, all, some: picked.size > 0 && !all, toggleAll, clear: () => setPicked(new Set()) }
}

function SelectAll({ sel, count }) {
  return (
    <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
      <input type="checkbox" checked={sel.all} ref={el => { if (el) el.indeterminate = sel.some }} onChange={sel.toggleAll} />
      {sel.picked.size ? `${sel.picked.size} of ${count} selected` : 'Select all'}
    </label>
  )
}

// Dashboard summary of students flagged "needs attention": what's behind the
// flags, a link to each student's diagnosis, and fixes for one, several or
// all of them at once (pause for a holiday, hide for a week, turn back on).
//   students: the /users/students list; basePath: '/manager' | '/tutor'
export default function FlaggedStudentsBanner({ students, basePath, onChanged }) {
  const navigate = useNavigate()
  const [pausing, setPausing] = useState(null) // students to pause
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showPaused, setShowPaused] = useState(false)
  // Folded by default so today's lessons stay on screen
  const [expanded, setExpanded] = useState(false)

  const flagged = students.filter(s => s.flagged)
  const paused = students.filter(s => s.alertsPaused)
  const sel = useSelection(flagged.map(s => s.id))
  const pausedSel = useSelection(paused.map(s => s.id))
  const chosen = flagged.filter(s => sel.picked.has(s.id))
  const away = flagged.filter(isAbsence)

  const unrecorded = flagged.filter(s => s.flagCodes?.includes('unrecorded_lessons')).length
  const noLessons = flagged.filter(s => s.flagCodes?.includes('no_lessons')).length
  const lowScore = flagged.filter(s => s.flagCodes?.includes('low_score')).length

  async function run(fn, done) {
    setBusy(true); setError(''); setNotice('')
    try {
      await fn()
      setNotice(done)
      return true
    } catch (e) {
      setError(e.response?.data?.error || 'That didn’t work, please try again')
      return false
    } finally { setBusy(false); onChanged?.() }
  }

  const hideForWeek = list => run(
    () => api.post('/users/alerts/pause', { studentIds: list.map(s => s.id), until: addDays(todayUk(), 7), reason: 'checked' }),
    `Hidden ${plural(list.length)} for 7 days.`
  ).then(ok => ok && sel.clear())
  const resume = ids => run(
    () => api.post('/users/alerts/resume', { studentIds: ids }),
    `Warnings back on for ${plural(ids.length)}.`
  ).then(ok => ok && pausedSel.clear())

  if (!flagged.length && !paused.length && !notice) return null

  const parts = [
    unrecorded && `${unrecorded} with lessons where nothing was recorded`,
    noLessons && `${noLessons} with no recent lessons`,
    lowScore && `${lowScore} with a low average score`,
  ].filter(Boolean)

  return (
    <div className="mb-6">
      {flagged.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="flex items-center gap-2 text-amber-800 font-semibold text-sm">
                <AlertTriangle className="icon" aria-hidden />
                {flagged.length} student{flagged.length > 1 ? 's need' : ' needs'} attention
              </p>
              {parts.length > 0 && <p className="text-xs text-amber-800/80 mt-0.5 ml-6">{parts.join(', ')}.{expanded ? ' Open a student to see why, or tick several to deal with them together.' : ''}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {!expanded && away.length > 1 && (
                <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => setPausing(away)}
                  title="For a school holiday or centre break: hide these warnings until everyone is back">
                  <PauseCircle className="icon-sm" aria-hidden /> Holiday? Pause {away.length === flagged.length ? 'all' : `the ${away.length} with no lessons`}
                </button>
              )}
              <button type="button" className="btn-ghost btn-sm text-amber-900" aria-expanded={expanded} onClick={() => setExpanded(e => !e)}>
                {expanded ? <ChevronUp className="icon-sm" aria-hidden /> : <ChevronDown className="icon-sm" aria-hidden />}
                {expanded ? 'Hide list' : 'Show students'}
              </button>
            </div>
          </div>

          {expanded && <>
          <div className="flex flex-wrap items-center justify-between gap-2 mt-3 mb-2.5 min-h-8">
            <SelectAll sel={sel} count={flagged.length} />
            <div className="flex flex-wrap gap-2">
              {chosen.length > 0 ? (
                <>
                  <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => setPausing(chosen)}>
                    <PauseCircle className="icon-sm" aria-hidden /> Away or on holiday
                  </button>
                  <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => hideForWeek(chosen)}>
                    <EyeOff className="icon-sm" aria-hidden /> Hide for 7 days
                  </button>
                </>
              ) : away.length > 1 && (
                <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => setPausing(away)}
                  title="For a school holiday or centre break: hide these warnings until everyone is back">
                  <PauseCircle className="icon-sm" aria-hidden /> Holiday? Pause {away.length === flagged.length ? 'all' : `the ${away.length} with no lessons`}
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {flagged.map(s => {
              const on = sel.picked.has(s.id)
              return (
                <span key={s.id} className={`inline-flex items-center text-xs border rounded-md transition-colors ${on ? 'bg-amber-100 border-amber-300' : 'bg-white border-amber-200'}`}>
                  <label className="pl-2.5 pr-1 py-1 cursor-pointer flex items-center">
                    <input type="checkbox" checked={on} onChange={() => sel.toggle(s.id)} aria-label={`Select ${s.name}`} />
                  </label>
                  <button
                    type="button"
                    onClick={() => navigate(`${basePath}/students/${s.id}`)}
                    className="text-amber-900 pr-3 py-1 hover:underline underline-offset-2 text-left"
                    title={`See why: ${s.flagReasons?.join(' · ')}`}
                    aria-label={`Open ${s.name}, needs attention${s.flagReasons?.length ? `: ${s.flagReasons.join(', ')}` : ''}`}
                  >
                    <span className="font-medium">{s.name}</span>
                    {s.flagReasons?.length > 0 && <span className="text-amber-800/70"> · {s.flagReasons.join(' · ')}</span>}
                  </button>
                </span>
              )
            })}
          </div>
          </>}
        </div>
      )}

      {(notice || error) && (
        <p role={error ? 'alert' : 'status'} className={`text-xs mt-2 ${error ? 'text-red-700' : 'text-forest-700'}`}>{error || notice}</p>
      )}

      {paused.length > 0 && (
        <div className="mt-2">
          <button type="button" onClick={() => setShowPaused(v => !v)} className="text-xs text-gray-500 hover:text-gray-700 flex items-center gap-1.5" aria-expanded={showPaused}>
            <PauseCircle className="icon-sm" aria-hidden />
            Warnings paused for {plural(paused.length)}
            {showPaused ? <ChevronUp className="icon-sm" aria-hidden /> : <ChevronDown className="icon-sm" aria-hidden />}
          </button>
          {showPaused && (
            <div className="card mt-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2 min-h-8">
                <SelectAll sel={pausedSel} count={paused.length} />
                {pausedSel.picked.size > 0 && (
                  <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => resume([...pausedSel.picked])}>
                    <PlayCircle className="icon-sm" aria-hidden /> Turn warnings back on
                  </button>
                )}
              </div>
              <ul className="divide-y divide-gray-100">
                {paused.map(s => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                    <label className="flex items-center gap-2 cursor-pointer min-w-0">
                      <input type="checkbox" checked={pausedSel.picked.has(s.id)} onChange={() => pausedSel.toggle(s.id)} aria-label={`Select ${s.name}`} />
                      <button type="button" className="link truncate" onClick={() => navigate(`${basePath}/students/${s.id}`)}>{s.name}</button>
                    </label>
                    <span className="text-xs text-gray-500 whitespace-nowrap">
                      until {fmtDay(s.alertsPaused.until)}{s.alertsPaused.reason ? ` · ${REASON_LABEL[s.alertsPaused.reason] || s.alertsPaused.reason}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {pausing && (
        <PauseAlertsModal
          students={pausing}
          onClose={() => setPausing(null)}
          onDone={r => { sel.clear(); setNotice(`Paused warnings for ${plural(r.paused)}${r.cancelled ? `, ${plural(r.cancelled, 'lesson')} cancelled` : ''}.`); onChanged?.() }}
        />
      )}
    </div>
  )
}
