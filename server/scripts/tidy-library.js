#!/usr/bin/env node
// One-off library tidy from Magda's review (Dec 2026). Folders in the app are
// Sheet.topic; this renames, splits, merges and deletes them.
//
//   node server/scripts/tidy-library.js            # preview every change
//   node server/scripts/tidy-library.js --apply    # make the changes
//
// Sheets already used in lessons are only ever renamed or moved, never
// deleted, so students' history is untouched. Deleted sheets' PDFs are
// removed from storage when no other sheet shares the file.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const prisma = require('../src/prisma');
const storage = require('../src/lib/storage');

const APPLY = process.argv.includes('--apply');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const changes = []; // { id, from: {topic,title}, to: {topic?, title?} }
const deletions = [];

const fileNo = s => Number((s.sourceFile || '').split('/').pop().match(/^(\d+)/)?.[1]);
function change(s, to) {
  const next = { topic: to.topic ?? s.topic, title: to.title ?? s.title };
  if (next.topic === s.topic && next.title === s.title) return;
  changes.push({ id: s.id, from: { topic: s.topic, title: s.title }, to: next });
}
const inTopic = (subject, topic) => prisma.sheet.findMany({
  where: { subject, topic },
  select: { id: true, title: true, topic: true, sourceFile: true, pdfUrl: true, _count: { select: { lessonPlanItems: true, studentResponses: true } } },
});

async function main() {
  // 1. Delete folders: English Book Study, Grammar, Reading, Writing; Maths Geometry
  for (const [subject, topic] of [['English', 'Book Study'], ['English', 'Grammar'], ['English', 'Reading'], ['English', 'Writing'], ['Mathematics', 'Geometry']]) {
    for (const s of await inTopic(subject, topic)) {
      if (s._count.lessonPlanItems || s._count.studentResponses) throw new Error(`Sheet ${s.id} "${s.title}" in ${topic} is used in lessons; not deleting`);
      deletions.push(s);
    }
  }

  // 2. CGP SPAG Book: one consistent name, numbered by page
  for (const s of await inTopic('English', 'CGP SPAG Book')) {
    const p = Number(s.title.match(/p\.?\s*(\d+)/i)?.[1]) || fileNo(s);
    change(s, { title: `CGP SPAG p.${p}` });
  }

  // 3. Creative Writing -> Creative Writing 1 / 2 / 3, from the original subfolders
  for (const s of await inTopic('English', 'Creative Writing')) {
    const part = s.sourceFile?.match(/Creative Writing (\d)\//)?.[1];
    if (!part) throw new Error(`Creative Writing sheet ${s.id} has no part folder`);
    change(s, { topic: `Creative Writing ${part}`, title: s.title.replace(/ \(\d+\)$/, '').replace(/\s+/g, ' ') });
  }

  // 4. Early Comprehension 1: lessons 1-18 with no gaps (the files skip 12,
  //    and a few titles kept the typo'd file name)
  {
    const list = (await inTopic('English', 'Early Comprehension 1')).sort((a, b) => a.sourceFile.localeCompare(b.sourceFile, undefined, { numeric: true }));
    const lessons = [...new Set(list.map(fileNo))].sort((a, b) => a - b);
    for (const s of list) {
      const n = lessons.indexOf(fileNo(s)) + 1;
      const page = s.sourceFile.match(/-p\.(\d)\.pdf$/)?.[1];
      change(s, { title: `Early Comprehension 1: sheet ${n}${page ? ` (page ${page})` : ''}` });
    }
  }

  // 5. Maths: the two loose "2 Maths PDF" grids belong to Maths 2, after sheet 10
  {
    const m2 = await inTopic('Mathematics', 'Maths 2 Sheets');
    let next = Math.max(...m2.map(s => Number(s.title.match(/(\d+)$/)?.[1]) || 0)) + 1;
    for (const s of (await inTopic('Mathematics', '2 Maths PDF')).sort((a, b) => a.title.localeCompare(b.title))) {
      change(s, { topic: 'Maths 2 Sheets', title: `MATHS SHEET 2 ${next++} ${s.title}` });
    }
  }

  // 6. Algebra -> Algebra 1 / Algebra 2 by original subfolder. The few sheets
  //    that never came from the Drive go to "Algebra extra practice".
  for (const s of await inTopic('Mathematics', 'Algebra')) {
    const part = s.sourceFile?.match(/Algebra\/Algebra (\d)\//)?.[1];
    if (!part) { change(s, { topic: 'Algebra extra practice' }); continue; }
    const n = fileNo(s);
    if (part === '2') change(s, { topic: 'Algebra 2', title: `Algebra 2: sheet ${n}` });
    else {
      const name = s.title.replace(/ \(\d+\)$/, '').replace(/Symplify/g, 'Simplify').trim();
      change(s, { topic: 'Algebra 1', title: `Algebra 1: sheet ${n}, ${name}` });
    }
  }

  // 7. Corbett 5-a-Day -> Numeracy / Foundation, one folder per month
  for (const s of await inTopic('Mathematics', 'Corbett Five a Day')) {
    const variant = /Foundation/i.test(s.title) || /\/Foundation\//.test(s.sourceFile || '') ? 'Foundation' : 'Numeracy';
    let month = MONTHS.find(m => s.title.includes(m));
    if (!month) {
      const ab = (s.sourceFile || '').match(/\d+_([A-Z][a-z]{2})_/)?.[1];
      month = MONTHS.find(m => m.startsWith(ab || '#'));
    }
    if (!month) throw new Error(`Corbett sheet ${s.id} "${s.title}" has no month`);
    const day = s.title.match(/: (\d+) /)?.[1];
    change(s, {
      topic: `Corbett 5-a-Day ${variant}: ${month}`,
      title: day ? `${variant} 5-a-Day: ${day} ${month}` : `${variant} 5-a-Day: ${month} (whole month)`,
    });
  }

  // 8. Word Problems -> Word problems 2 (they are its sheets 1-4)
  for (const s of await inTopic('Mathematics', 'Word Problems')) {
    change(s, { topic: 'Word problems 2', title: `PROBLEM SHEET 2 ${fileNo(s)}` });
  }

  // ---- Report ----
  const byMove = {};
  for (const c of changes) { const k = `${c.from.topic} -> ${c.to.topic}`; byMove[k] = (byMove[k] || 0) + 1; }
  console.log('Folder moves / renames:'); for (const [k, n] of Object.entries(byMove)) console.log(`  ${k}: ${n}`);
  const delBy = {}; deletions.forEach(s => { delBy[s.topic] = (delBy[s.topic] || 0) + 1; });
  console.log('Deleting:', delBy);
  if (process.argv.includes('--verbose')) changes.forEach(c => console.log(`  #${c.id} [${c.from.topic}] ${c.from.title}  =>  [${c.to.topic}] ${c.to.title}`));

  if (!APPLY) { console.log('\nPreview only. Re-run with --apply.'); return; }

  for (let i = 0; i < changes.length; i += 200) {
    await prisma.$transaction(changes.slice(i, i + 200).map(c => prisma.sheet.update({ where: { id: c.id }, data: c.to })));
  }
  const delIds = deletions.map(s => s.id);
  if (delIds.length) {
    await prisma.followUpRule.deleteMany({ where: { OR: [{ sourceSheetId: { in: delIds } }, { followUpSheetId: { in: delIds } }] } });
    await prisma.sheet.deleteMany({ where: { id: { in: delIds } } });
    // Remove their PDFs unless another sheet still points at the same file
    const refs = [...new Set(deletions.map(s => s.pdfUrl).filter(Boolean))];
    const stillUsed = new Set((await prisma.sheet.findMany({ where: { pdfUrl: { in: refs } }, select: { pdfUrl: true } })).map(s => s.pdfUrl));
    const keys = refs.filter(r => !stillUsed.has(r)).map(r => storage.parseRef(r)?.key).filter(Boolean);
    if (keys.length && storage.configured()) {
      const res = await fetch(`${process.env.SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/${storage.BUCKET}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: keys }),
      });
      console.log(`Removed ${keys.length} PDFs from storage: ${res.status}`);
    }
  }
  console.log(`\nDone: ${changes.length} sheets updated, ${delIds.length} deleted.`);
}

main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
