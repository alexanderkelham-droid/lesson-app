#!/usr/bin/env node
// Import a folder downloaded from Google Drive as PRINT-ONLY sheets, keeping
// its folders and file names as they are, and upload each PDF to storage so
// it prints straight away.
//
//   node server/scripts/import-drive-folder.js --dir "drive-2026-12/gcse/GCSE English Papers" --subject English
//   ...same... --apply
//
// --dir is relative to WORKSHEETS_DIR. Folder -> library folder (topic):
// first-level subfolders (files at the top go in a folder named after it).
// Deeper folder names and the file name make the title.
// Safe to re-run: files already imported (same sourceFile) are skipped.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const prisma = require('../src/prisma');
const storage = require('../src/lib/storage');
const { worksheetsRoot } = require('../src/lib/originals');

const arg = n => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const APPLY = process.argv.includes('--apply');
const tidy = s => s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.pdf$/i.test(e.name) ? [p] : [];
  });
}

async function main() {
  const root = worksheetsRoot();
  const rel = arg('dir'), subject = arg('subject');
  if (!root || !rel || !subject) throw new Error('usage: --dir <folder under WORKSHEETS_DIR> --subject <English|Mathematics|11+>');
  const base = path.join(root, rel);
  const topName = tidy(path.basename(base));
  const skipped = [];
  const files = walk(base).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const existing = new Set((await prisma.sheet.findMany({ where: { sourceFile: { startsWith: rel } }, select: { sourceFile: true } })).map(s => s.sourceFile));

  const rows = [];
  for (const f of files) {
    const sourceFile = path.relative(root, f).split(path.sep).join('/');
    if (existing.has(sourceFile)) { skipped.push(sourceFile); continue; }
    // First-level subfolder = library folder; deeper folders go in the title
    // ("Bond Maths and Non verbal Reasoning" › "Paper 3 · Answers")
    const parts = path.relative(base, path.dirname(f)).split(path.sep).filter(Boolean);
    const topic = parts.length ? tidy(parts[0]) : topName;
    const name = tidy(path.basename(f).replace(/\.pdf$/i, ''));
    rows.push({
      title: [...parts.slice(1).map(tidy), name].join(' · '),
      subject, topic, difficultyLevel: 3, sheetType: 'worksheet', tags: [topName],
      sourceFile, digitisedBy: 'print_only', contentJson: { questions: [], printOnly: true },
      _path: f,
    });
  }

  const byTopic = {}; rows.forEach(r => { byTopic[r.topic] = (byTopic[r.topic] || 0) + 1; });
  console.log(`${files.length} PDFs found, ${rows.length} to import, ${skipped.length} already in the library`);
  Object.entries(byTopic).forEach(([t, n]) => console.log(`  ${subject} › ${t}: ${n}`));
  if (process.argv.includes('--verbose')) rows.forEach(r => console.log(`    [${r.topic}] ${r.title}`));
  if (!APPLY) { console.log('\nPreview only. Re-run with --apply.'); return; }
  if (!storage.configured()) throw new Error('Storage not configured');

  let done = 0, failed = 0;
  for (const r of rows) {
    const { _path, ...data } = r;
    try {
      const key = storage.objectKeyFor(data.sourceFile);
      await storage.upload(key, fs.readFileSync(_path), 'application/pdf');
      await prisma.sheet.create({ data: { ...data, pdfUrl: storage.toRef(key) } });
      done++;
    } catch (e) {
      failed++;
      console.error(`  failed: ${data.sourceFile}: ${e.message}`);
    }
  }
  console.log(`\nImported ${done} sheets${failed ? `, ${failed} failed (re-run to retry)` : ''}.`);
}

main().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
