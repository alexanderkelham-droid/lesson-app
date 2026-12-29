// Automatic attendance: when a score is recorded in a lesson, the student was
// clearly there, so the lesson is marked attended without the tutor having to.
//
// It is marked attended when the lesson FINISHES, not the moment the first
// score goes in: marking attended moves unfinished work on to the next lesson,
// and doing that mid-lesson would pull the remaining sheets away while the
// tutor is still teaching them. So a score only flags the lesson
// (autoAttendPending); settleAutoAttendance() then marks flagged lessons that
// are over, the same way "Mark attended" does.
const prisma = require('../prisma');
const { carryOverIncompleteItems } = require('./lessons');

const EARLY_MS = 30 * 60 * 1000; // scores from 30 minutes before the start count
const endOf = s => s.scheduledAt.getTime() + (s.durationMins || 60) * 60 * 1000;

// Mark one lesson attended (attendedAt = when it was due), then carry its
// unfinished work on, exactly as the manual button does.
async function attend(session) {
  const { count } = await prisma.lessonSession.updateMany({
    where: { id: session.id, attendedAt: null },
    data: { attendedAt: session.scheduledAt, autoAttendPending: false },
  });
  await prisma.lessonSession.updateMany({ where: { id: session.id }, data: { autoAttendPending: false } });
  if (count) await carryOverIncompleteItems(session.id, session.lessonPlanId);
  return count > 0;
}

// Call after a score is saved for an item. by: 'tutor' (live lesson, planner,
// "Mark done") or 'student' (finished a sheet on their own device).
// A student's own score only counts while the lesson is on, so homework done
// at home before or after the lesson doesn't mark them present.
async function noteScoreRecorded(sessionId, { by = 'tutor', now = new Date() } = {}) {
  if (!sessionId) return;
  const s = await prisma.lessonSession.findUnique({
    where: { id: sessionId },
    select: { id: true, lessonPlanId: true, scheduledAt: true, durationMins: true, attendedAt: true, autoAttendPending: true },
  });
  if (!s || s.attendedAt) return;
  const t = now.getTime();
  if (t < s.scheduledAt.getTime() - EARLY_MS) return; // lesson hasn't started
  if (by === 'student' && t > endOf(s) + EARLY_MS) return; // homework after the lesson
  if (t >= endOf(s)) return attend(s); // scored after the lesson: mark it now
  if (!s.autoAttendPending) await prisma.lessonSession.update({ where: { id: s.id }, data: { autoAttendPending: true } });
}

// Mark flagged lessons that have now finished. Cheap; runs before lists of
// lessons are read, at most every 30 seconds per server.
let lastRun = 0;
async function settleAutoAttendance({ force = false, now = new Date() } = {}) {
  if (!force && Date.now() - lastRun < 30 * 1000) return 0;
  lastRun = Date.now();
  const due = await prisma.lessonSession.findMany({
    where: { autoAttendPending: true, attendedAt: null, scheduledAt: { lte: now } },
    select: { id: true, lessonPlanId: true, scheduledAt: true, durationMins: true },
  });
  let n = 0;
  for (const s of due) if (endOf(s) <= now.getTime() && await attend(s)) n++;
  return n;
}

// For routes: never let settling break the page that triggered it
const settleQuietly = () => settleAutoAttendance().catch(err => console.error('auto-attend:', err.message));

module.exports = { noteScoreRecorded, settleAutoAttendance, settleQuietly };
