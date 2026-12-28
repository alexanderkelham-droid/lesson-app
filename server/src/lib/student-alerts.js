// "Needs attention" warnings for students, with a plain-English diagnosis of
// why each one fired and the quick fixes that resolve it.
//
// Warnings can be paused per student until a date (holiday, illness, "I've
// checked this"): while paused nothing is flagged, and when the pause ends
// the "no recent work" clock starts again from that date, so a student back
// from a two-week holiday isn't flagged on their first day back.

const DAY = 24 * 60 * 60 * 1000;
const NO_WORK_DAYS = 7;
const LOW_SCORE = 60;

// Plan fields the diagnosis needs (use inside studentPlans: { ..., include })
function alertPlanInclude(now = new Date()) {
  return {
    items: {
      select: {
        id: true, status: true, sheetId: true, score: true, customTitle: true,
        sheet: { select: { title: true } },
        studentResponses: { orderBy: { createdAt: 'desc' }, take: 1, select: { score: true, createdAt: true } },
      },
    },
    sessions: {
      where: { scheduledAt: { gte: new Date(now.getTime() - 42 * DAY), lte: new Date(now.getTime() + 21 * DAY) } },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true, attendedAt: true, durationMins: true, subject: true, items: { select: { status: true } } },
    },
  };
}

const isOver = (s, now) => !!s.attendedAt || s.scheduledAt.getTime() + (s.durationMins || 60) * 60000 <= now.getTime();
const fmtDay = d => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: process.env.APP_TIMEZONE || 'Europe/London' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// student: { alertsPausedUntil, alertsPausedReason, lessonDays? }
// plan: an active plan loaded with alertPlanInclude(), or null
function diagnoseStudent(student, plan, now = new Date()) {
  const pausedUntil = student.alertsPausedUntil ? new Date(student.alertsPausedUntil) : null;
  const paused = pausedUntil && pausedUntil > now ? { until: pausedUntil, reason: student.alertsPausedReason || null } : null;
  if (!plan) return { flagged: false, paused, alerts: [], flagReasons: [], lastActivity: null, avgScore: null };

  const responses = plan.items.flatMap(i => i.studentResponses);
  const pastSessions = plan.sessions.filter(s => isOver(s, now));
  // Last sign of work: a submitted or marked sheet, or a past lesson that was
  // attended or had work planned in it
  const activity = [
    ...responses.map(r => r.createdAt),
    ...pastSessions.filter(s => s.attendedAt || s.items.length > 0).map(s => s.attendedAt || s.scheduledAt),
  ];
  const lastActivity = activity.length ? new Date(Math.max(...activity.map(d => d.getTime()))) : null;

  const scored = [
    ...plan.items.filter(i => i.studentResponses[0]?.score != null).map(i => ({ title: i.sheet?.title || i.customTitle || 'Sheet', score: i.studentResponses[0].score, at: i.studentResponses[0].createdAt })),
    ...plan.items.filter(i => !i.sheetId && i.status === 'completed' && i.score != null).map(i => ({ title: i.customTitle || 'Task', score: i.score, at: null })),
  ];
  const avgScore = scored.length ? scored.reduce((a, b) => a + b.score, 0) / scored.length : null;

  const alerts = [];

  // 1. No recent work. A holiday/illness pause that has ended restarts the
  //    clock; "hide for 7 days" (checked) doesn't, so it comes straight back
  //    if still nothing has been recorded.
  const restarts = pausedUntil && pausedUntil <= now && student.alertsPausedReason !== 'checked';
  const baseline = [lastActivity, restarts ? pausedUntil : null].filter(Boolean)
    .reduce((a, b) => (!a || b > a ? b : a), null);
  if (lastActivity && baseline && baseline < new Date(now.getTime() - NO_WORK_DAYS * DAY)) {
    const missed = pastSessions.filter(s => s.scheduledAt > baseline && !s.attendedAt && s.items.length === 0);
    const next = plan.sessions.find(s => !isOver(s, now)) || null;
    const days = Math.floor((now - baseline) / DAY);
    const lessons = missed.map(s => ({ id: s.id, scheduledAt: s.scheduledAt, subject: s.subject }));
    if (missed.length) {
      alerts.push({
        code: 'no_recent_work',
        cause: 'unrecorded_lessons',
        title: `Nothing recorded for ${days} days`,
        summary: `${plural(missed.length, 'lesson')} since ${fmtDay(baseline)} ${missed.length === 1 ? 'has' : 'have'} nothing recorded: not marked attended, and no work planned or ticked off.`,
        hint: 'If they were away or on holiday, pause the warning (and cancel those lessons if you like). If the lessons did happen, mark them attended or record what was done.',
        lessons,
        lastActivity,
        nextLesson: next && { id: next.id, scheduledAt: next.scheduledAt, subject: next.subject },
        fixes: ['away', 'mark_attended', 'record_lesson', 'cancel_lesson', 'dismiss'],
      });
    } else {
      const noSlots = Array.isArray(student.lessonDays) && student.lessonDays.length === 0;
      alerts.push({
        code: 'no_recent_work',
        cause: 'no_lessons',
        title: `No lessons for ${days} days`,
        summary: noSlots
          ? `Nothing since ${fmtDay(baseline)}, and they have no weekly lessons set, so no new lessons are being made for them.`
          : `Nothing since ${fmtDay(baseline)}, and there were no lessons in their timetable after that (they may have been cancelled).`,
        hint: next
          ? `Their next lesson is ${fmtDay(next.scheduledAt)}. If they're away until then, pause the warning.`
          : 'If they\'re away, pause the warning. If they should have lessons, check their weekly lessons.',
        lessons: [],
        lastActivity,
        nextLesson: next && { id: next.id, scheduledAt: next.scheduledAt, subject: next.subject },
        fixes: ['away', 'weekly_lessons', 'dismiss'],
      });
    }
  }

  // 2. Low average score
  if (avgScore !== null && Math.round(avgScore) < LOW_SCORE) {
    const lowest = [...scored].sort((a, b) => a.score - b.score).slice(0, 3)
      .map(x => ({ title: x.title, score: Math.round(x.score), at: x.at }));
    alerts.push({
      code: 'low_score',
      title: `Average score ${Math.round(avgScore)}%`,
      summary: `Across ${plural(scored.length, 'marked piece')} of work in this plan the average is ${Math.round(avgScore)}% (warning below ${LOW_SCORE}%).`,
      hint: 'Look at the lowest results and plan some easier or revision work, or pause the warning if you already have.',
      lowest,
      fixes: ['plan_ai', 'history', 'dismiss'],
    });
  }

  return {
    flagged: !paused && alerts.length > 0,
    paused,
    alerts: paused ? [] : alerts,
    pausedAlerts: paused ? alerts.map(a => a.code) : [],
    flagReasons: paused ? [] : alerts.map(a => a.title),
    lastActivity,
    avgScore,
  };
}

module.exports = { alertPlanInclude, diagnoseStudent, NO_WORK_DAYS, LOW_SCORE };
