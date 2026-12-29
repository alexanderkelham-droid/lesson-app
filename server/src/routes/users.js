const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { settleQuietly } = require('../lib/auto-attend');
const prisma = require('../prisma');
const { auth, requireRole } = require('../middleware/auth');
const { httpError, parseId, validateIdParam, isValidDayOfWeek, isValidLessonTime, tutorPlanWhere } = require('../lib/access');
const { refreshStudentSessions, ensureRecurringSessions } = require('../lib/recurring-sessions');
const { alertPlanInclude, diagnoseStudent } = require('../lib/student-alerts');
const { cancelLessonSession } = require('../lib/lessons');
const { zonedDayRange, zonedDateKey } = require('../lib/time');

const router = express.Router();
router.param('id', validateIdParam);

const PUBLIC_USER_SELECT = {
  id: true, email: true, name: true, role: true, age: true,
  subjectFocus: true, schoolYear: true, ixlUsername: true, createdAt: true,
  lessonDays: { select: { id: true, dayOfWeek: true, time: true, subject: true, durationMins: true }, orderBy: [{ dayOfWeek: 'asc' }, { time: 'asc' }] }
};

const MIN_PASSWORD_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Memorable but reasonably strong temporary password, e.g. "sunny-otter-maple-47"
const WORDS = [
  'amber', 'apple', 'arrow', 'birch', 'bloom', 'brave', 'breeze', 'bright', 'cedar', 'cloud',
  'comet', 'coral', 'daisy', 'eagle', 'ember', 'fern', 'forest', 'frost', 'galaxy', 'harbor',
  'hazel', 'honey', 'island', 'jolly', 'lemon', 'lunar', 'maple', 'meadow', 'mint', 'ocean',
  'olive', 'orbit', 'otter', 'panda', 'pebble', 'pine', 'planet', 'quick', 'river', 'robin',
  'rocket', 'sunny', 'tiger', 'tulip', 'violet', 'willow', 'zebra', 'zesty'
];
function generatePassword() {
  const w = () => WORDS[crypto.randomInt(WORDS.length)];
  return `${w()}-${w()}-${w()}-${crypto.randomInt(10, 100)}`;
}

// Validate/normalise profile fields shared by create + update.
function profileFields(body, { isStudent }) {
  const data = {};
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) throw httpError(400, 'Name cannot be empty');
    data.name = body.name.trim().slice(0, 120);
  }
  if (body.email !== undefined) {
    const email = String(body.email).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw httpError(400, 'Please enter a valid email address');
    data.email = email;
  }
  if (isStudent) {
    if (body.age !== undefined) {
      if (body.age === null || body.age === '') data.age = null;
      else {
        const age = Number(body.age);
        if (!Number.isInteger(age) || age < 3 || age > 99) throw httpError(400, 'Age must be a whole number between 3 and 99');
        data.age = age;
      }
    }
    if (body.schoolYear !== undefined) data.schoolYear = body.schoolYear ? String(body.schoolYear).slice(0, 30) : null;
    if (body.ixlUsername !== undefined) data.ixlUsername = body.ixlUsername ? String(body.ixlUsername).trim().slice(0, 80) : null;
    if (body.subjectFocus !== undefined) {
      if (body.subjectFocus && !['maths', 'english', 'both'].includes(body.subjectFocus)) {
        throw httpError(400, 'subjectFocus must be maths, english or both');
      }
      data.subjectFocus = body.subjectFocus || null;
    }
  }
  return data;
}

const SLOT_SUBJECTS = ['maths', 'english', '11plus', 'other'];

// Weekly lesson slots. Accepts the old shape (array of day numbers) or
// [{ dayOfWeek, time: 'HH:MM', subject, durationMins }]. Several per day allowed.
function parseLessonDays(lessonDays) {
  if (lessonDays === undefined) return undefined;
  if (!Array.isArray(lessonDays)) throw httpError(400, 'lessonDays must be an array');
  const slots = lessonDays.map(d => (typeof d === 'object' && d !== null ? d : { dayOfWeek: d })).map(d => {
    const dayOfWeek = Number(d.dayOfWeek);
    if (!isValidDayOfWeek(dayOfWeek)) throw httpError(400, 'Lesson day must be 0 (Mon) to 6 (Sun)');
    const time = d.time ? String(d.time) : null;
    if (time && !isValidLessonTime(time)) throw httpError(400, 'Lesson time must be HH:MM (24h)');
    const subject = d.subject ? String(d.subject) : null;
    if (subject && !SLOT_SUBJECTS.includes(subject)) throw httpError(400, `Lesson subject must be one of ${SLOT_SUBJECTS.join(', ')}`);
    const durationMins = d.durationMins ? Number(d.durationMins) : null;
    if (durationMins != null && !(Number.isInteger(durationMins) && durationMins > 0 && durationMins <= 600)) throw httpError(400, 'Lesson length must be 1-600 minutes');
    return { dayOfWeek, time: time ? time.padStart(5, '0') : null, subject, durationMins };
  });
  const seen = new Set();
  for (const s of slots) {
    const k = `${s.dayOfWeek}|${s.time}`;
    if (seen.has(k)) throw httpError(400, 'Two lessons are set for the same day and time');
    seen.add(k);
  }
  return slots;
}

// Replace a student's slots, keeping unchanged ones (and their lessons)
async function syncSlots(tx, studentId, slots) {
  const current = await tx.studentLessonDay.findMany({ where: { studentId } });
  const key = s => `${s.dayOfWeek}|${s.time || ''}`;
  const wanted = new Map(slots.map(s => [key(s), s]));
  let changed = false;
  for (const c of current) {
    const w = wanted.get(key(c));
    if (!w) { await tx.studentLessonDay.delete({ where: { id: c.id } }); changed = true; }
    else {
      if (w.subject !== c.subject || w.durationMins !== c.durationMins) {
        await tx.studentLessonDay.update({ where: { id: c.id }, data: { subject: w.subject, durationMins: w.durationMins } });
        await tx.lessonSession.updateMany({ where: { slotId: c.id, attendedAt: null }, data: { subject: w.subject } });
      }
      wanted.delete(key(c));
    }
  }
  for (const w of wanted.values()) { await tx.studentLessonDay.create({ data: { studentId, ...w } }); changed = true; }
  return changed; // a slot was added or removed (the timetable needs regenerating)
}

// GET /api/users - managers see everyone.
// Tutors see themselves plus every student (so they can start a plan for a
// new student), but only get contact details for students they teach.
router.get('/', requireRole('manager', 'tutor'), async (req, res, next) => {
  try {
    const { role, userId } = req.user;
    if (role === 'manager') {
      return res.json(await prisma.user.findMany({ select: PUBLIC_USER_SELECT, orderBy: { name: 'asc' } }));
    }
    const [users, taught] = await Promise.all([
      prisma.user.findMany({ where: { OR: [{ role: 'student' }, { id: userId }] }, select: PUBLIC_USER_SELECT, orderBy: { name: 'asc' } }),
      prisma.lessonPlan.findMany({ where: tutorPlanWhere(userId), select: { studentId: true } }),
    ]);
    const mine = new Set(taught.map(p => p.studentId));
    res.json(users.map(u => (u.id === userId || mine.has(u.id))
      ? u
      : { id: u.id, name: u.name, role: u.role, lessonDays: u.lessonDays }));
  } catch (err) { next(err); }
});

// GET /api/users/students - students with their latest active plan stats
router.get('/students', requireRole('manager', 'tutor'), async (req, res, next) => {
  try {
    await settleQuietly();
    const { role, userId } = req.user;
    const planFilter = role === 'tutor' ? tutorPlanWhere(userId) : {};

    const now = new Date();
    const students = await prisma.user.findMany({
      where: { role: 'student' },
      select: {
        id: true, email: true, name: true, age: true, subjectFocus: true, createdAt: true,
        schoolYear: true, ixlUsername: true, alertsPausedUntil: true, alertsPausedReason: true,
        lessonDays: { select: { id: true, dayOfWeek: true, time: true, subject: true, durationMins: true }, orderBy: [{ dayOfWeek: 'asc' }, { time: 'asc' }] },
        studentPlans: {
          where: { status: 'active', ...planFilter },
          include: alertPlanInclude(now),
          orderBy: { createdAt: 'desc' },
          take: 1
        }
      },
      orderBy: { name: 'asc' }
    });

    const result = students.map(s => {
      const base = {
        id: s.id, email: s.email, name: s.name, age: s.age,
        subjectFocus: s.subjectFocus, createdAt: s.createdAt,
        schoolYear: s.schoolYear, ixlUsername: s.ixlUsername,
        lessonDays: [...new Set(s.lessonDays.map(d => d.dayOfWeek))],
        slots: s.lessonDays,
      };
      const plan = s.studentPlans[0] || null;
      const d = diagnoseStudent(s, plan, now);
      if (!plan) return { ...base, plan: null, progress: 0, lastActivity: null, avgScore: null, flagged: false, alertsPaused: d.paused };

      const total = plan.items.length;
      const done = plan.items.filter(i => i.status === 'completed').length;
      const progress = total > 0 ? Math.round((done / total) * 100) : 0;
      return {
        ...base,
        plan: { id: plan.id, title: plan.title, status: plan.status },
        progress, lastActivity: d.lastActivity, avgScore: d.avgScore,
        flagged: d.flagged, flagReasons: d.flagReasons,
        // Short codes so the dashboard can offer bulk fixes (e.g. pause for a holiday)
        flagCodes: d.alerts.map(a => a.cause || a.code),
        alertsPaused: d.paused,
      };
    });

    res.json(role === 'tutor' ? result.filter(s => s.plan !== null) : result);
  } catch (err) { next(err); }
});

// POST /api/users - create student or tutor (manager only)
router.post('/', requireRole('manager'), async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email and password are required' });
    }
    if (String(password).length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }
    const role = req.body.role === 'tutor' ? 'tutor' : 'student';
    const isStudent = role === 'student';
    const data = profileFields(req.body, { isStudent });
    const lessonDays = isStudent ? parseLessonDays(req.body.lessonDays) : undefined;

    const user = await prisma.user.create({
      data: {
        ...data,
        role,
        passwordHash: await bcrypt.hash(String(password), 10),
        ...(lessonDays && lessonDays.length > 0 && {
          lessonDays: { create: lessonDays }
        })
      },
      select: PUBLIC_USER_SELECT
    });
    res.status(201).json(user);
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ error: 'A user with that email already exists' });
    next(err);
  }
});

// GET /api/users/:id
// Students: only themselves. Tutors: themselves or students they teach. Managers: anyone.
router.get('/:id', auth, async (req, res, next) => {
  try {
    const { userId, role } = req.user;
    const targetId = parseId(req.params.id);
    if (role === 'student' && userId !== targetId) return res.status(403).json({ error: 'Forbidden' });

    const user = await prisma.user.findUnique({ where: { id: targetId }, select: PUBLIC_USER_SELECT });
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (role === 'tutor' && user.id !== userId) {
      const teaches = user.role === 'student' && await prisma.lessonPlan.count({ where: { studentId: user.id, ...tutorPlanWhere(userId) } });
      if (!teaches) return res.status(403).json({ error: 'You can only view students you teach' });
    }
    res.json(user);
  } catch (err) { next(err); }
});

// PUT /api/users/:id - update a student or tutor profile (manager only)
router.put('/:id', requireRole('manager'), async (req, res, next) => {
  try {
    const targetId = parseId(req.params.id);
    const target = await prisma.user.findUnique({ where: { id: targetId }, select: { role: true } });
    if (!target) return res.status(404).json({ error: 'User not found' });

    const isStudent = target.role === 'student';
    const data = profileFields(req.body, { isStudent });
    const lessonDays = isStudent ? parseLessonDays(req.body.lessonDays) : undefined;

    // Profile + lesson slots updated atomically
    const slotsChanged = await prisma.$transaction(async (tx) => {
      const changed = lessonDays !== undefined ? await syncSlots(tx, targetId, lessonDays) : false;
      await tx.user.update({ where: { id: targetId }, data });
      return changed;
    });
    // New / removed slots: regenerate the upcoming timetable
    if (slotsChanged) await refreshStudentSessions(targetId);
    res.json(await prisma.user.findUnique({ where: { id: targetId }, select: PUBLIC_USER_SELECT }));
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ error: 'A user with that email already exists' });
    next(err);
  }
});

// DELETE /api/users/:id - manager only, students or tutors
router.delete('/:id', requireRole('manager'), async (req, res, next) => {
  try {
    const targetId = parseId(req.params.id);
    const user = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true, role: true } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.role === 'manager') {
      return res.status(400).json({ error: 'Manager accounts cannot be deleted from the app' });
    }

    if (user.role === 'student') {
      // Deletes the student's whole history. Plans cascade to items + sessions.
      await prisma.$transaction([
        prisma.studentResponse.deleteMany({ where: { studentId: targetId } }),
        prisma.followUpLog.deleteMany({ where: { OR: [{ studentId: targetId }, { lessonPlan: { studentId: targetId } }] } }),
        prisma.lessonPlan.deleteMany({ where: { studentId: targetId } }),
        prisma.studentLessonDay.deleteMany({ where: { studentId: targetId } }),
        prisma.user.delete({ where: { id: targetId } })
      ]);
    } else {
      const [planCount, groupCount] = await Promise.all([
        prisma.lessonPlan.count({ where: { tutorId: targetId } }),
        prisma.groupSession.count({ where: { tutorId: targetId, scheduledAt: { gte: new Date() } } }),
      ]);
      if (groupCount > 0) {
        return res.status(409).json({ error: `This tutor leads ${groupCount} upcoming group session${groupCount === 1 ? '' : 's'}. Reassign or cancel them first.` });
      }
      if (planCount > 0) {
        return res.status(409).json({
          error: `This tutor has ${planCount} lesson plan${planCount === 1 ? '' : 's'} assigned. Reassign or delete those plans before deleting the tutor.`
        });
      }
      // Past group sessions they led are history; detach them before deleting
      await prisma.$transaction([
        prisma.lessonSession.updateMany({ where: { groupSession: { tutorId: targetId } }, data: { groupSessionId: null } }),
        prisma.groupSession.deleteMany({ where: { tutorId: targetId } }),
        prisma.user.delete({ where: { id: targetId } }),
      ]);
    }
    res.json({ success: true });
  } catch (err) { next(err); }
});

// POST /api/users/:id/reset-password  { password? }
// Manager: any student or tutor. Tutor: students on one of their plans.
// Passwords are bcrypt-hashed and can never be viewed; this sets a new one
// and returns it exactly once so staff can pass it on.
router.post('/:id/reset-password', requireRole('manager', 'tutor'), async (req, res, next) => {
  try {
    const { userId, role } = req.user;
    const targetId = parseId(req.params.id);

    const target = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true, role: true } });
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (target.role === 'manager') return res.status(403).json({ error: 'Manager passwords can only be reset by the administrator script' });

    if (role === 'tutor') {
      if (target.role !== 'student') return res.status(403).json({ error: 'Tutors can only reset student passwords' });
      const teaches = await prisma.lessonPlan.count({ where: { studentId: targetId, tutorId: userId } });
      if (!teaches) return res.status(403).json({ error: 'You can only reset passwords for students you teach' });
    }

    const provided = req.body.password;
    if (provided && String(provided).length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }
    const newPassword = provided ? String(provided) : generatePassword();
    await prisma.user.update({ where: { id: targetId }, data: { passwordHash: await bcrypt.hash(newPassword, 10) } });

    res.json({ success: true, newPassword });
  } catch (err) { next(err); }
});

// Students the caller may manage warnings for: managers any student, tutors
// students they teach. Throws 403 otherwise.
async function assertCanManageStudents(req, ids) {
  const students = await prisma.user.findMany({ where: { id: { in: ids }, role: 'student' }, select: { id: true } });
  if (students.length !== ids.length) throw httpError(404, 'Student not found');
  if (req.user.role === 'tutor') {
    const taught = await prisma.lessonPlan.findMany({ where: { studentId: { in: ids }, ...tutorPlanWhere(req.user.userId) }, select: { studentId: true } });
    const mine = new Set(taught.map(p => p.studentId));
    if (ids.some(id => !mine.has(id))) throw httpError(403, 'You can only manage students you teach');
  }
}

function parseStudentIds(raw) {
  const ids = [...new Set((Array.isArray(raw) ? raw : []).map(parseId).filter(Boolean))];
  if (!ids.length) throw httpError(400, 'Choose at least one student');
  if (ids.length > 300) throw httpError(400, 'Too many students at once');
  return ids;
}

const PAUSE_REASONS = ['holiday', 'illness', 'checked', 'other'];

// POST /api/users/alerts/pause  { studentIds, until: 'YYYY-MM-DD', reason, cancelLessons?: bool, from?: 'YYYY-MM-DD' }
// Pause "needs attention" warnings until the end of `until` (UK time). With
// cancelLessons, lessons from `from` (default today) to `until` that weren't
// attended and have no completed work are cancelled; their planned work moves
// to the next lesson after the break.
router.post('/alerts/pause', requireRole('manager', 'tutor'), async (req, res, next) => {
  try {
    const ids = parseStudentIds(req.body.studentIds);
    await assertCanManageStudents(req, ids);
    const reason = PAUSE_REASONS.includes(req.body.reason) ? req.body.reason : 'other';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.until || ''))) throw httpError(400, 'Choose the date to pause warnings until');
    const { end: until } = zonedDayRange(req.body.until);
    const now = new Date();
    if (until <= now) throw httpError(400, 'The pause has to end in the future');
    if (until > new Date(now.getTime() + 121 * 24 * 60 * 60 * 1000)) throw httpError(400, 'Warnings can be paused for up to 4 months');
    await prisma.user.updateMany({ where: { id: { in: ids } }, data: { alertsPausedUntil: until, alertsPausedReason: reason } });

    let cancelled = 0;
    if (req.body.cancelLessons) {
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.from || '')) ? zonedDayRange(req.body.from).start : zonedDayRange(zonedDateKey(new Date())).start;
      // Tutors only cancel lessons in their own plans
      const planWhere = { studentId: { in: ids }, status: { not: 'completed' }, ...(req.user.role === 'tutor' && { tutorId: req.user.userId }) };
      // Make sure the weekly lessons exist past the end of the break first, so
      // cancelling doesn't regenerate a lesson inside it and the moved work
      // lands on the first lesson after it
      const weeks = Math.ceil((until - now) / (7 * 24 * 60 * 60 * 1000)) + 2;
      for (const p of await prisma.lessonPlan.findMany({ where: planWhere, select: { id: true } })) {
        await ensureRecurringSessions(p.id, Math.max(8, weeks));
      }
      const sessions = await prisma.lessonSession.findMany({
        where: {
          lessonPlan: planWhere,
          attendedAt: null, groupSessionId: null,
          scheduledAt: { gte: from, lte: until },
          items: { none: { status: 'completed' } },
        },
        // Earliest first: each lesson's work moves on to the next, ending at
        // the first lesson after the break
        orderBy: { scheduledAt: 'asc' },
        select: { id: true, lessonPlanId: true, scheduledAt: true, notes: true },
      });
      for (const s of sessions) { await cancelLessonSession(s, 'next'); cancelled++; }
    }
    res.json({ paused: ids.length, until, reason, cancelled });
  } catch (err) { next(err); }
});

// POST /api/users/alerts/resume  { studentIds } - turn warnings back on now
router.post('/alerts/resume', requireRole('manager', 'tutor'), async (req, res, next) => {
  try {
    const ids = parseStudentIds(req.body.studentIds);
    await assertCanManageStudents(req, ids);
    await prisma.user.updateMany({ where: { id: { in: ids } }, data: { alertsPausedUntil: null, alertsPausedReason: null } });
    res.json({ resumed: ids.length });
  } catch (err) { next(err); }
});

// GET /api/users/:id/alerts - why this student is flagged, and how to fix it
router.get('/:id/alerts', requireRole('manager', 'tutor'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    await assertCanManageStudents(req, [id]);
    const now = new Date();
    const student = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true, alertsPausedUntil: true, alertsPausedReason: true,
        lessonDays: { select: { id: true } },
        studentPlans: {
          where: { status: 'active', ...(req.user.role === 'tutor' ? tutorPlanWhere(req.user.userId) : {}) },
          include: alertPlanInclude(now), orderBy: { createdAt: 'desc' }, take: 1,
        },
      },
    });
    const d = diagnoseStudent(student, student.studentPlans[0] || null, now);
    res.json({ studentId: id, planId: student.studentPlans[0]?.id || null, ...d });
  } catch (err) { next(err); }
});

// GET /api/users/:id/tutor-overview (manager only)
// A tutor's students at a glance: each student's last lesson (how much was
// done, average score) and their upcoming lessons (how much is planned), so
// the manager can see what's going on without signing in as the tutor.
router.get('/:id/tutor-overview', requireRole('manager'), async (req, res, next) => {
  try {
    const tutorId = parseId(req.params.id);
    const tutor = await prisma.user.findUnique({ where: { id: tutorId }, select: { id: true, name: true, email: true, role: true } });
    if (!tutor || !['tutor', 'manager'].includes(tutor.role)) return res.status(404).json({ error: 'Tutor not found' });

    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const plans = await prisma.lessonPlan.findMany({
      where: { tutorId, status: { in: ['active', 'draft'] } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, title: true, status: true,
        student: {
          select: {
            id: true, name: true, schoolYear: true, subjectFocus: true,
            lessonDays: { select: { dayOfWeek: true, time: true, subject: true }, orderBy: [{ dayOfWeek: 'asc' }, { time: 'asc' }] },
          },
        },
        sessions: {
          where: { scheduledAt: { gte: new Date(now - 28 * DAY), lte: new Date(now + 15 * DAY) } },
          orderBy: { scheduledAt: 'asc' },
          select: {
            id: true, scheduledAt: true, attendedAt: true, durationMins: true, subject: true,
            items: { select: { status: true, sheetId: true, score: true, studentResponses: { orderBy: { createdAt: 'desc' }, take: 1, select: { score: true } } } },
          },
        },
      },
    });

    const isOver = s => !!s.attendedAt || s.scheduledAt.getTime() + (s.durationMins || 60) * 60000 <= now;
    const summarise = s => {
      const scores = s.items.map(i => i.studentResponses[0]?.score ?? (i.sheetId ? null : i.score)).filter(v => v != null);
      return {
        id: s.id, scheduledAt: s.scheduledAt, attendedAt: s.attendedAt, subject: s.subject,
        planned: s.items.length,
        done: s.items.filter(i => i.status === 'completed').length,
        avgScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
      };
    };

    // One row per student (their newest active plan with this tutor)
    const seen = new Set();
    const students = [];
    for (const p of plans.sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1))) {
      if (seen.has(p.student.id)) continue;
      seen.add(p.student.id);
      const past = p.sessions.filter(isOver);
      const lastHeld = [...past].reverse().find(s => s.attendedAt || s.items.length) || null;
      const upcoming = p.sessions.filter(s => !isOver(s)).slice(0, 4);
      students.push({
        student: p.student,
        plan: { id: p.id, title: p.title, status: p.status },
        lastLesson: lastHeld && summarise(lastHeld),
        upcoming: upcoming.map(summarise),
      });
    }
    students.sort((a, b) => a.student.name.localeCompare(b.student.name));
    res.json({ tutor: { id: tutor.id, name: tutor.name, email: tutor.email }, students });
  } catch (err) { next(err); }
});

module.exports = router;
