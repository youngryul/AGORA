// 포실이 DB → 로컬 JSON export (이영률 Persona 재료 수집용)
//
// 사용법:
//   1) scripts/.posil.env 파일을 만들고 아래 중 한 가지 방식으로 채운다 (gitignore 대상)
//        POSIL_SUPABASE_URL=https://xxxx.supabase.co
//        POSIL_EMAIL=lekjkj@naver.com
//        # (A) service role 로 읽기 (RLS 우회, 이메일로 user_id 조회)
//        POSIL_SERVICE_ROLE_KEY=...
//        # (B) 또는 anon key + 본인 로그인으로 읽기 (RLS 그대로)
//        POSIL_ANON_KEY=...
//        POSIL_PASSWORD=...
//   2) node --env-file=scripts/.posil.env scripts/posil-export.mjs
//
// 결과: scripts/.posil-export/<table>.json  (gitignore 대상, 커밋 금지)

import { createClient } from '@supabase/supabase-js';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 사람을 이해하는 데 쓰이는 테이블만. 가계부·오피스텔·체중·생리주기·축의금 등
// 금전/건강/제3자 정보 테이블은 의도적으로 제외한다.
const USER_TABLES = [
  // 내면 기록
  'diaries',
  'weekly_diary_summaries',
  'monthly_diary_summaries',
  'monthly_reflections',
  'annual_review',
  'five_year_answers',
  'bucketlists',
  'bucketlist_reflections',
  // 목표·습관
  'yearly_goals',
  'monthly_goals',
  'weekly_actions',
  'habit_trackers',
  'daily_routines',
  // 할 일·프로젝트·일
  'categories',
  'tasks',
  'project_records',
  'work_reports',
  'weekly_work_reports',
  'monthly_work_reports',
  // 공부·독서·연구
  'study_sessions',
  'graduate_notes',
  'paper_notes',
  'books',
  'reading_records',
  // 여행
  'travels',
  'travel_emotions',
  'travel_abroad_trips',
  'visited_countries',
];

// user_id 가 없는 공용 참조 테이블 (질문 원문 등)
const REFERENCE_TABLES = ['five_year_questions'];

const PAGE = 1000;
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '.posil-export');

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`환경변수 ${name} 가 필요합니다 (scripts/.posil.env)`);
  return v;
}

async function connect() {
  const url = requireEnv('POSIL_SUPABASE_URL');
  const email = requireEnv('POSIL_EMAIL').toLowerCase();
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };

  if (process.env.POSIL_SERVICE_ROLE_KEY) {
    const db = createClient(url, process.env.POSIL_SERVICE_ROLE_KEY, opts);
    for (let page = 1; ; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) throw error;
      const user = data.users.find((u) => u.email?.toLowerCase() === email);
      if (user) return { db, userId: user.id };
      if (data.users.length < 1000) break;
    }
    throw new Error(`${email} 계정을 찾지 못했습니다`);
  }

  const db = createClient(url, requireEnv('POSIL_ANON_KEY'), opts);

  // (C) user_id 직접 지정: 로그인 없이 anon 으로 읽힌다 = RLS 가 열려 있는 테이블만 나온다
  if (process.env.POSIL_USER_ID && !process.env.POSIL_PASSWORD) {
    console.warn('⚠ 로그인 없이 anon 으로 읽습니다. RLS 로 막힌 테이블은 0건으로 나옵니다.');
    return { db, userId: process.env.POSIL_USER_ID };
  }

  const { data, error } = await db.auth.signInWithPassword({
    email,
    password: requireEnv('POSIL_PASSWORD'),
  });
  if (error) throw error;
  return { db, userId: data.user.id };
}

async function fetchAll(db, table, userId) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let q = db.from(table).select('*').range(from, from + PAGE - 1);
    if (userId) q = q.eq('user_id', userId);
    const { data, error } = await q;
    if (error) return { rows, error };
    rows.push(...data);
    if (data.length < PAGE) return { rows };
  }
}

async function main() {
  const { db, userId } = await connect();
  await mkdir(outDir, { recursive: true });

  const summary = {};
  const jobs = [
    ...USER_TABLES.map((t) => [t, userId]),
    ...REFERENCE_TABLES.map((t) => [t, null]),
  ];
  for (const [table, uid] of jobs) {
    const { rows, error } = await fetchAll(db, table, uid);
    if (error) {
      summary[table] = `skip (${error.code ?? ''} ${error.message})`;
      continue;
    }
    await writeFile(path.join(outDir, `${table}.json`), JSON.stringify(rows, null, 2));
    summary[table] = rows.length;
  }

  await writeFile(
    path.join(outDir, '_summary.json'),
    JSON.stringify({ exportedAt: new Date().toISOString(), tables: summary }, null, 2),
  );
  console.table(summary);
  console.log(`→ ${outDir}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
