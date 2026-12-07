#!/usr/bin/env node
// 포실이 export + persona.json → AGORA 개인 인물 "이영률" 시드 SQL 생성
//
//   node scripts/build-yeongryul.mjs [--owner-email you@example.com]
//
// 입력
//   scripts/.posil-export/*.json        (scripts/posil-export.mjs 결과)
//   private/yeongryul/persona.json      (카드 정보 + Persona Profile)
// 출력
//   private/yeongryul/seed.sql          (gitignore 대상. 일기 원문이 들어 있으니 커밋 금지)
//
// seed.sql 은 Supabase SQL Editor(또는 psql)로 실행하고, 이어서
//   npm run embed:docs -- --character yeongryul
// 로 임베딩을 만든다.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exportDir = path.join(root, 'scripts', '.posil-export');
const privateDir = path.join(root, 'private', 'yeongryul');

const args = process.argv.slice(2);
const emailIdx = args.indexOf('--owner-email');
const ownerEmail = emailIdx >= 0 ? args[emailIdx + 1] : 'lekjkj@naver.com';

const load = async (name) => {
  try {
    return JSON.parse(await readFile(path.join(exportDir, `${name}.json`), 'utf8'));
  } catch {
    return [];
  }
};

// ---------------------------------------------------------------------------
// 아주 사적인 문장은 RAG 문서에서 문장 단위로 제거한다 (persona 의 avoid_behavior 와 이중 안전장치)
// ---------------------------------------------------------------------------
const PRIVATE_MARKERS = ['🤪', '😍', '🤩', '관계하', '성욕', '자지', '입으로 해', '19금', '피임', '생리', '산부인과'];
function redact(text) {
  if (!text) return '';
  const sentences = String(text).match(/[^.!?。…\n]+[.!?。…]*\s*|\n+/g) ?? [String(text)];
  return sentences
    .filter((s) => !PRIVATE_MARKERS.some((m) => s.includes(m)))
    .join('')
    .replace(/!image\.png/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const sql = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const docs = [];
function addDoc({ title, source, sourceType, year, content, metadata = {} }) {
  const body = content.trim();
  if (!body) return;
  docs.push({ title, source, sourceType, year, content: body, metadata });
}

// ---------------------------------------------------------------------------
// 1) 일기 → 월별 문서 (primary_text, verbatim)
// ---------------------------------------------------------------------------
const diaries = (await load('diaries')).sort((a, b) => a.date.localeCompare(b.date));
const byMonth = new Map();
for (const d of diaries) {
  const text = redact(d.content);
  if (!text) continue;
  const key = d.date.slice(0, 7);
  if (!byMonth.has(key)) byMonth.set(key, []);
  byMonth.get(key).push(`[${d.date}${d.emotion ? ` · ${d.emotion}` : ''}]\n${text}`);
}
for (const [month, entries] of byMonth) {
  const [y, m] = month.split('-');
  addDoc({
    title: `일기 ${y}년 ${Number(m)}월`,
    source: '포실이 일기',
    sourceType: 'primary_text',
    year: Number(y),
    content: entries.join('\n\n'),
    metadata: { verbatim: true, kind: 'diary', month, entries: entries.length },
  });
}

// ---------------------------------------------------------------------------
// 2) 회고 (primary_text)
// ---------------------------------------------------------------------------
for (const r of await load('monthly_reflections')) {
  const parts = [
    ['달성률', r.achievement_rate != null ? `${r.achievement_rate}%` : null],
    ['가장 잘한 선택', r.best_choice],
    ['아쉬웠던 점', r.failure_reason],
    ['다음 달에도 할 것', r.keep_next_month],
    ['그만둘 것', r.drop_next_month],
    ['회고', r.reflection_text],
  ].filter(([, v]) => v);
  addDoc({
    title: `월간 회고 ${r.year}년 ${r.month}월`,
    source: '포실이 월간 회고',
    sourceType: 'primary_text',
    year: r.year,
    content: parts.map(([k, v]) => `${k}: ${redact(v)}`).join('\n'),
    metadata: { verbatim: true, kind: 'monthly_reflection' },
  });
}

for (const a of await load('annual_review')) {
  let data = a.reviewdata;
  if (typeof data === 'string') data = JSON.parse(data);
  const lines = [];
  const s0 = data?.['0'];
  if (s0) lines.push(`한 줄: ${s0.oneLine?.trim()}`, `이유: ${s0.why}`, `느낌: ${s0.feeling}`);
  const s1 = data?.['1'];
  if (s1?.keywords?.length) lines.push(`키워드: ${s1.keywords.map((k) => k.trim()).join(', ')}`);
  for (const scene of s1?.scenes ?? []) if (scene?.trim()) lines.push(`기억에 남는 장면: ${scene.trim()}`);
  const months = data?.['2']?.months ?? [];
  months.forEach((mo, i) => mo?.oneLine && lines.push(`${i + 1}월: ${mo.oneLine.trim()}`));
  addDoc({
    title: `${a.year}년 연간 회고`,
    source: '포실이 연간 회고',
    sourceType: 'primary_text',
    year: a.year,
    content: redact(lines.filter(Boolean).join('\n')),
    metadata: { verbatim: true, kind: 'annual_review' },
  });
}

// ---------------------------------------------------------------------------
// 3) 목표 · 습관 · 버킷리스트 (thought_summary)
// ---------------------------------------------------------------------------
{
  const yg = await load('yearly_goals');
  const mg = await load('monthly_goals');
  const ht = await load('habit_trackers');
  const bl = await load('bucketlists');
  const lines = [];
  if (yg.length) lines.push('연간 목표', ...yg.map((g) => `- ${g.year} ${g.category}: ${g.title}${g.description ? ` (${g.description})` : ''}`));
  if (mg.length)
    lines.push('', '월간 목표', ...mg.map((g) => `- ${g.year}-${g.month} ${g.title} [${g.status}]${g.description ? ` — ${g.description.replace(/\n/g, ' ')}` : ''}`));
  if (ht.length) lines.push('', '습관 트래커', ...ht.map((h) => `- ${h.year}-${h.month} ${h.title}`));
  if (bl.length) {
    lines.push('', '버킷리스트 (이룬 것)', ...bl.filter((b) => b.status === 'COMPLETED').map((b) => `- ${b.title}`));
    lines.push('', '버킷리스트 (아직)', ...bl.filter((b) => b.status !== 'COMPLETED').map((b) => `- ${b.title}`));
  }
  addDoc({
    title: '목표 · 습관 · 버킷리스트',
    source: '포실이 목표 기록',
    sourceType: 'thought_summary',
    year: 2026,
    content: lines.join('\n'),
    metadata: { kind: 'goals' },
  });
}

// ---------------------------------------------------------------------------
// 4) 독서 (work_summary): 한 줄 인사이트는 내 글, 독서 노트는 대부분 책 속 문장
// ---------------------------------------------------------------------------
{
  const books = await load('books');
  const records = await load('reading_records');
  const titleOf = new Map(books.map((b) => [b.id, b.title]));
  const lines = ['읽은 책과 내 한 줄 인사이트'];
  for (const b of books) {
    const status = b.is_completed ? '완독' : b.is_reading ? '읽는 중' : '읽을 책';
    lines.push(`- 『${b.title}』 ${b.author ?? ''} [${status}]${b.one_line_insight ? ` — 내 생각: ${b.one_line_insight.replace(/\n/g, ' ')}` : ''}`);
  }
  addDoc({
    title: '독서 목록과 한 줄 인사이트',
    source: '포실이 독서 기록',
    sourceType: 'work_summary',
    year: 2026,
    content: lines.join('\n'),
    metadata: { kind: 'books' },
  });

  const notes = records
    .filter((r) => r.notes?.trim())
    .sort((a, b) => a.reading_date.localeCompare(b.reading_date))
    .map((r) => `[${r.reading_date} · 『${titleOf.get(r.book_id) ?? '?'}』]\n${redact(r.notes)}`);
  addDoc({
    title: '독서 노트 (밑줄과 메모)',
    source: '포실이 독서 기록',
    sourceType: 'work_summary',
    year: 2026,
    content: notes.join('\n\n'),
    metadata: { kind: 'reading_notes', note: '대부분 책에서 옮겨 적은 문장이다. 내 말처럼 인용하지 말 것.' },
  });
}

// ---------------------------------------------------------------------------
// 5) 일과 프로젝트 (biography)
// ---------------------------------------------------------------------------
{
  const projects = (await load('project_records')).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const lines = projects.map((p) =>
    [`[${p.date ?? ''} · ${p.projectname}] ${p.title}`, p.background && `배경: ${p.background}`, p.decision && `결정: ${p.decision}`]
      .filter(Boolean)
      .map((s) => String(s).replace(/\s+/g, ' ').slice(0, 400))
      .join('\n'),
  );
  addDoc({
    title: '프로젝트 기록',
    source: '포실이 프로젝트 기록',
    sourceType: 'biography',
    year: 2026,
    content: lines.join('\n\n'),
    metadata: { kind: 'project_records' },
  });

  const tasks = await load('tasks');
  const byYear = new Map();
  for (const t of tasks) {
    const y = String(t.createdat ?? t.scheduled_date ?? '').slice(0, 4) || '????';
    if (!byYear.has(y)) byYear.set(y, { total: 0, done: 0, cat: {}, tags: {} });
    const s = byYear.get(y);
    s.total++;
    if (t.completed) s.done++;
    s.cat[t.category] = (s.cat[t.category] ?? 0) + 1;
    const tag = t.title?.match(/^\[([^\]]+)\]/)?.[1];
    if (tag) s.tags[tag] = (s.tags[tag] ?? 0) + 1;
  }
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}(${v})`).join(', ');
  const summary = [...byYear.entries()]
    .sort()
    .map(([y, s]) => `${y}년: 할 일 ${s.total}개 중 ${s.done}개 완료. 분야: ${top(s.cat, 6)}. 자주 붙인 태그: ${top(s.tags, 15)}`);
  addDoc({
    title: '할 일 기록 요약',
    source: '포실이 할 일',
    sourceType: 'biography',
    year: 2026,
    content: summary.join('\n'),
    metadata: { kind: 'tasks_summary' },
  });

  const reports = (await load('work_reports')).sort((a, b) => a.date.localeCompare(b.date));
  addDoc({
    title: '업무일지',
    source: '포실이 업무일지',
    sourceType: 'biography',
    year: 2026,
    content: reports.map((r) => redact(r.report_content)).join('\n\n'),
    metadata: { kind: 'work_reports' },
  });
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------
const { character: c, persona, persona_prompt } = JSON.parse(await readFile(path.join(privateDir, 'persona.json'), 'utf8'));
const charRef = `(select id from public.agora_characters where code = ${sql(c.code)})`;
const topics = `array[${c.topics.map(sql).join(', ')}]::text[]`;

const out = [];
out.push(`-- 자동 생성: scripts/build-yeongryul.mjs (${new Date().toISOString()})`);
out.push(`-- ⚠ 개인 일기 원문 포함. 커밋/공유 금지. 문서 ${docs.length}개`);
out.push('begin;');
out.push(`
do $$
begin
  if not exists (select 1 from auth.users where lower(email) = lower(${sql(ownerEmail)})) then
    raise exception 'AGORA 에 % 계정이 없습니다. 먼저 이 이메일로 AGORA 에 가입하거나 --owner-email 로 지정하세요.', ${sql(ownerEmail)};
  end if;
end $$;`);
out.push(`
insert into public.agora_characters
  (code, name, name_en, lifetime_label, description, short_philosophy, tagline, topics, portrait_url, sort_order, owner_user_id)
values
  (${sql(c.code)}, ${sql(c.name)}, ${sql(c.name_en)}, ${sql(c.lifetime_label)}, ${sql(c.description)}, ${sql(c.short_philosophy)},
   ${sql(c.tagline)}, ${topics}, null, 0,
   (select id from auth.users where lower(email) = lower(${sql(ownerEmail)})))
on conflict (code) do update set
  name = excluded.name, name_en = excluded.name_en, lifetime_label = excluded.lifetime_label,
  description = excluded.description, short_philosophy = excluded.short_philosophy,
  tagline = excluded.tagline, topics = excluded.topics, owner_user_id = excluded.owner_user_id;`);
out.push(`
insert into public.agora_character_personas (character_id, persona, persona_prompt)
values (${charRef}, ${sql(JSON.stringify(persona))}::jsonb, ${sql(persona_prompt)})
on conflict (character_id) do update set persona = excluded.persona, persona_prompt = excluded.persona_prompt;`);
for (const d of docs) {
  out.push(`
insert into public.agora_character_documents (character_id, title, source, source_type, author, published_year, content, metadata)
values (${charRef}, ${sql(d.title)}, ${sql(d.source)}, ${sql(d.sourceType)}, '이영률', ${d.year ?? 'null'}, ${sql(d.content)}, ${sql(JSON.stringify(d.metadata))}::jsonb)
on conflict (character_id, title) do update set
  content = excluded.content, source = excluded.source, source_type = excluded.source_type,
  published_year = excluded.published_year, metadata = excluded.metadata, embedded_at = null;`);
}
out.push('\ncommit;\n');

const target = path.join(privateDir, 'seed.sql');
await writeFile(target, out.join('\n'));
const chars = docs.reduce((n, d) => n + d.content.length, 0);
console.log(`문서 ${docs.length}개 (${chars.toLocaleString()}자, 약 ${Math.ceil(chars / 800)}개 청크 예상)`);
console.table(docs.map((d) => ({ title: d.title, type: d.sourceType, chars: d.content.length })).slice(0, 8));
console.log(`→ ${target}`);
