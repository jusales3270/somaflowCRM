-- manifest: a prospecção B2B ganha caixa de e-mail própria (envio e leitura), recibo de resposta e devolução que para a cadência, sinais de compra com fonte e o placar do funil.
--
-- 9001+ é o bloco de migrations do fork (não colide com o upstream).
--
-- 1. prospecting_mailboxes — a caixa de e-mail da prospecção, uma por organização:
--    envia por SMTP e é lida por IMAP. Separada do e-mail do sistema (convite, senha)
--    para que um e-mail frio não prejudique a entrega dele. Senha cifrada como as
--    chaves da 9002. `ultimo_uid` é o cursor: só se lê o que chegou depois de ligar.
-- 2. prospecting_mailbox_messages — o RECIBO de cada resposta ou devolução que casou
--    com uma cadência. Guarda hash do Message-ID, nunca o texto nem o endereço.
-- 3. prospecting_b2b_signals — o sinal de compra achado na web para uma empresa da
--    lista, com o endereço da fonte. Some com a empresa.
-- 4. A Serper entra como provedor (chave e custo) para a busca dos sinais.
-- 5. fn_cadencia_parar_por_retorno — para as sequências do contato numa transação só,
--    sob a trava de contato que a reserva do envio também pega.
-- 6. fn_placar_da_prospeccao — os números do funil da prospecção B2B.
create table if not exists public.prospecting_mailboxes (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  endereco text not null check (endereco ~* '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'),
  nome_remetente text not null default '',
  smtp_host text not null,
  smtp_port integer not null check (smtp_port between 1 and 65535),
  imap_host text not null,
  imap_port integer not null check (imap_port between 1 and 65535),
  usuario text not null,
  senha_cifrada bytea not null,
  uid_validity bigint,
  ultimo_uid bigint not null default 0,
  lida_em timestamptz,
  lendo_ate timestamptz,
  ultimo_erro text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.prospecting_mailbox_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  mensagem_hash text not null check (mensagem_hash ~ '^[0-9a-f]{64}$'),
  tipo text not null check (tipo in ('resposta', 'devolucao')),
  codigo text,
  -- Sem FK: a tabela da cadência é de módulo e pode não existir.
  enrollment_id uuid,
  contact_id uuid references public.contacts(id) on delete set null,
  lead_id uuid references public.crm_leads(id) on delete set null,
  -- A tarefa que leva o texto da resposta: a anonimização do contato limpa por aqui.
  task_id uuid references public.crm_tasks(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, mensagem_hash)
);
create index if not exists prospecting_mailbox_messages_lead_idx
  on public.prospecting_mailbox_messages (organization_id, lead_id);
create index if not exists prospecting_mailbox_messages_contato_idx
  on public.prospecting_mailbox_messages (organization_id, contact_id);

create table if not exists public.prospecting_b2b_signals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  company_id uuid not null references public.prospecting_b2b_companies(id) on delete cascade,
  tipo text not null check (tipo in ('contratacao', 'expansao', 'investimento', 'certificacao')),
  titulo text not null,
  url text not null check (url ~* '^https?://'),
  created_at timestamptz not null default now(),
  unique (company_id, url)
);
create index if not exists prospecting_b2b_signals_org_idx
  on public.prospecting_b2b_signals (organization_id, company_id);
alter table public.prospecting_b2b_companies add column if not exists sinais_buscados_em timestamptz;

alter table public.prospecting_provider_credentials drop constraint if exists prospecting_provider_credentials_provider_check;
alter table public.prospecting_provider_credentials add constraint prospecting_provider_credentials_provider_check
  check (provider in ('cnpja', 'treg', 'serper'));
alter table public.prospecting_provider_costs drop constraint if exists prospecting_provider_costs_provider_check;
alter table public.prospecting_provider_costs add constraint prospecting_provider_costs_provider_check
  check (provider in ('cnpja', 'treg', 'serper'));

alter table public.prospecting_mailboxes enable row level security;
alter table public.prospecting_mailbox_messages enable row level security;
alter table public.prospecting_b2b_signals enable row level security;
-- O default ACL do Supabase dá tudo a anon/authenticated em tabela nova de public.
revoke all on table public.prospecting_mailboxes from public, anon, authenticated;
revoke all on table public.prospecting_mailbox_messages from public, anon, authenticated;
revoke all on table public.prospecting_b2b_signals from public, anon, authenticated;
grant all on table public.prospecting_mailboxes to service_role;
grant all on table public.prospecting_mailbox_messages to service_role;
grant all on table public.prospecting_b2b_signals to service_role;

create or replace function public.fn_cadencia_parar_por_retorno(p_org uuid, p_contato uuid, p_motivo text)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_linha record;
  v_total int := 0;
begin
  if p_motivo not in ('respondeu', 'bounce') then raise exception 'cadencia_motivo_invalido'; end if;
  if to_regclass('public.email_cadence_enrollments') is null then return 0; end if;
  -- A mesma trava da reserva do envio: ou o e-mail já saiu, ou não sai mais.
  perform 1 from public.contacts c where c.organization_id = p_org and c.id = p_contato for update;
  for v_linha in
    update public.email_cadence_enrollments e
       set status = 'parada', motivo_parada = p_motivo, parada_em = now(),
           processando_ate = null, processamento_id = null, updated_at = now()
     where e.organization_id = p_org and e.contact_id = p_contato and e.status = 'ativa'
    returning e.id, e.cadence_id, e.lead_id
  loop
    insert into public.email_cadence_events (organization_id, cadence_id, enrollment_id, lead_id, tipo, metadata)
    values (p_org, v_linha.cadence_id, v_linha.id, v_linha.lead_id, 'parada', jsonb_build_object('motivo', p_motivo));
    v_total := v_total + 1;
  end loop;
  return v_total;
end;
$$;
revoke all     on function public.fn_cadencia_parar_por_retorno(uuid, uuid, text) from public;
revoke execute on function public.fn_cadencia_parar_por_retorno(uuid, uuid, text) from anon;
revoke execute on function public.fn_cadencia_parar_por_retorno(uuid, uuid, text) from authenticated;
grant  execute on function public.fn_cadencia_parar_por_retorno(uuid, uuid, text) to service_role;

-- A coorte é a das EMPRESAS levadas ao funil no período; o que cada uma fez depois conta
-- para ela, mesmo que a resposta ou a reunião caia fora do período.
create or replace function public.fn_placar_da_prospeccao(p_org uuid, p_desde timestamptz, p_ate timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_leads uuid[];
  v_enviados int := 0;
  v_entregues int := 0;
  v jsonb;
begin
  v_leads := array(
    select l.id from public.crm_leads l
     where l.organization_id = p_org and l.source = 'prospeccao_b2b'
       and l.created_at >= p_desde and l.created_at < p_ate);
  if to_regclass('public.email_cadence_enrollments') is not null then
    select count(distinct e.lead_id),
           count(distinct e.lead_id) filter (where not exists (
             select 1 from public.prospecting_mailbox_messages m
              where m.organization_id = p_org and m.lead_id = e.lead_id and m.tipo = 'devolucao'))
      into v_enviados, v_entregues
      from public.email_cadence_enrollments e
     where e.organization_id = p_org and e.lead_id = any(v_leads) and e.emails_enviados > 0;
  end if;
  select jsonb_build_object(
    'empresas', cardinality(v_leads),
    'com_email_enviado', v_enviados,
    'com_email_entregue', v_entregues,
    'responderam', (
      select count(distinct m.lead_id) from public.prospecting_mailbox_messages m
       where m.organization_id = p_org and m.lead_id = any(v_leads) and m.tipo = 'resposta'),
    'reunioes_marcadas', count(distinct l.id) filter (where a.status <> 'cancelled'),
    'reunioes_realizadas', count(distinct l.id) filter (where a.status = 'completed'),
    'custo_brl_cents', (public.fn_custo_dos_provedores(p_org, p_desde, p_ate)->>'total_brl_cents')::numeric)
    into v
    from unnest(v_leads) as x(id)
    join public.crm_leads l on l.id = x.id
    left join public.calendar_appointments a
      on a.organization_id = p_org and a.contact_id = l.contact_id and a.created_at >= l.created_at;
  return v;
end;
$$;
revoke all     on function public.fn_placar_da_prospeccao(uuid, timestamptz, timestamptz) from public;
revoke execute on function public.fn_placar_da_prospeccao(uuid, timestamptz, timestamptz) from anon;
revoke execute on function public.fn_placar_da_prospeccao(uuid, timestamptz, timestamptz) from authenticated;
grant  execute on function public.fn_placar_da_prospeccao(uuid, timestamptz, timestamptz) to service_role;

-- O texto da resposta mora na tarefa, e a cascata da LGPD não passa por `crm_tasks`.
create or replace function public.fn_resposta_esquece_contato_anonimizado()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  update public.crm_tasks t set description = null, updated_at = now()
    from public.prospecting_mailbox_messages m
   where m.organization_id = new.organization_id and m.contact_id = new.id
     and t.id = m.task_id and t.organization_id = new.organization_id;
  return null;
end $$;
revoke execute on function public.fn_resposta_esquece_contato_anonimizado() from public, anon, authenticated, service_role;
drop trigger if exists trg_resposta_esquece_contato_anonimizado on public.contacts;
create trigger trg_resposta_esquece_contato_anonimizado after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_resposta_esquece_contato_anonimizado();

notify pgrst, 'reload schema';
