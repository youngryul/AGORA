-- =============================================================================
-- Private Characters : 특정 사용자만 보고 대화할 수 있는 인물
--   owner_user_id IS NULL     → 공개 인물 (괴테, 소크라테스 ...)
--   owner_user_id = auth.uid() → 그 사용자 개인 인물 (예: 일기로 만든 "나")
-- 인물 카드·지식 문서·청크·세션 생성 모두 같은 가시성 규칙을 따른다.
-- =============================================================================

alter table public.agora_characters
  add column owner_user_id uuid references auth.users (id) on delete cascade;

create index agora_characters_owner_idx on public.agora_characters (owner_user_id)
  where owner_user_id is not null;

-- 가시성 판정 (RLS 정책 안에서 재사용). security definer 라 RLS 재귀 없이 characters 를 읽는다.
create or replace function public.agora_character_visible(p_character_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.agora_characters c
     where c.id = p_character_id
       and c.is_active
       and (c.owner_user_id is null or c.owner_user_id = (select auth.uid()))
  );
$$;
revoke execute on function public.agora_character_visible(uuid) from public;
grant execute on function public.agora_character_visible(uuid) to anon, authenticated;

-- characters ------------------------------------------------------------------
drop policy "characters: public read active" on public.agora_characters;
create policy "characters: read public or own" on public.agora_characters
  for select to anon, authenticated
  using (is_active and (owner_user_id is null or owner_user_id = (select auth.uid())));

-- character knowledge -----------------------------------------------------------
drop policy "character_documents: public read" on public.agora_character_documents;
create policy "character_documents: read visible" on public.agora_character_documents
  for select to anon, authenticated using (public.agora_character_visible(character_id));

drop policy "character_document_chunks: public read" on public.agora_character_document_chunks;
create policy "character_document_chunks: read visible" on public.agora_character_document_chunks
  for select to anon, authenticated using (public.agora_character_visible(character_id));

-- chat_sessions : 볼 수 없는 인물과는 세션을 만들 수 없다 --------------------------
drop policy "chat_sessions: create own" on public.agora_chat_sessions;
create policy "chat_sessions: create own" on public.agora_chat_sessions
  for insert to authenticated
  with check (user_id = (select auth.uid()) and public.agora_character_visible(character_id));
