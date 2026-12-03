-- Messages keep their append order even when several share a timestamp (Friend sends short
-- bubbles back to back, and now() is fixed for a whole transaction). The C-4 conversations port
-- (B0.10) orders by this. Identity values only grow, so it matches insert order.

alter table public.messages add column seq bigint generated always as identity;
drop index if exists public.messages_conversation_idx;
create index messages_conversation_seq_idx on public.messages (conversation_id, seq);
