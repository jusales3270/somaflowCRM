-- manifest: o decisor da prospecção B2B levado para o CRM continua com prazo — vencida a validade de 180 dias e sem nenhuma resposta dele, a ficha é anonimizada pela função única da LGPD (cron data-retention).
--
-- 9001+ é o bloco de migrations do fork (não colide com o upstream).
--
-- O decisor vale 180 dias na lista B2B (9003). Levado para o funil, ele vira contato
-- do CRM (`source = 'prospeccao_b2b'`) com a MESMA validade em
-- `source_metadata.retencao_ate`. Vencida, e se ele nunca respondeu, a ficha é
-- anonimizada pela função única da LGPD (`fn_lgpd_cascade_redact_contact`).
--
-- FICA quem respondeu (mensagem recebida, ligação atendida, resultado de ligação em
-- que houve conversa), quem tem compromisso ou negócio ganho: aí há relação, e a
-- guarda é a do CRM. FICA também quem pediu para não ser contatado: a ficha
-- bloqueada é o que impede de abordá-lo de novo.
--
-- A anonimização guarda a marca "apagado a pedido do titular" do telefone. Aqui
-- ninguém pediu, o prazo é que venceu, e o número pode ser o geral da empresa: a
-- marca desta passada sai, senão a empresa ficaria impedida para sempre.
create or replace function public.fn_expurgar_decisores_no_crm(
  p_retencao_dias int default null,
  p_limite int default null
) returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- Cada ficha passa pela cascata inteira: o lote é menor que o das outras podas.
  v_limite int := least(greatest(coalesce(p_limite, 200), 1), 200);
  v_apagados int := 0;
  v_marcas_antes bytea[];
  r record;
begin
  -- `p_retencao_dias` é ignorado de propósito: vale a data gravada na ficha.
  for r in
    select c.id, c.organization_id
      from public.contacts c
     where c.source = 'prospeccao_b2b'
       and not c.is_anonymized
       and not c.is_blocked
       and c.is_merged_into is null
       and case when c.source_metadata->>'retencao_ate' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}'
                then (c.source_metadata->>'retencao_ate')::timestamptz < now()
                else false end
       and not exists (
         select 1 from public.messages m
           join public.conversations k on k.id = m.conversation_id and k.organization_id = m.organization_id
          where k.organization_id = c.organization_id and k.contact_id = c.id and m.direction = 'inbound')
       and not exists (
         select 1 from public.voice_calls v
          where v.organization_id = c.organization_id and v.contact_id = c.id and v.answered_at is not null)
       -- Resposta por e-mail (a tabela nasce na 9005, logo depois).
       and not exists (
         select 1 from public.prospecting_mailbox_messages e
          where e.organization_id = c.organization_id and e.contact_id = c.id and e.tipo = 'resposta')
       and not exists (
         select 1 from public.calendar_appointments a
          where a.organization_id = c.organization_id and a.contact_id = c.id)
       and not exists (
         select 1 from public.crm_leads l
          where l.organization_id = c.organization_id and l.contact_id = c.id
            and (l.status = 'won' or exists (
              select 1 from public.crm_lead_activities t
               where t.organization_id = l.organization_id and t.lead_id = l.id
                 and t.type = 'cold_call_result'
                 and t.payload->>'resultado' in ('follow_up', 'reuniao', 'sem_interesse'))))
     order by c.id
     limit v_limite
  loop
    -- A trava é a da própria marca: com ela, nenhum pedido de titular grava outra
    -- entre a foto e a limpeza, e o que sair é só o que esta passada criou.
    perform pg_advisory_xact_lock(public.fn_lgpd_chave_da_marca(r.organization_id));
    v_marcas_antes := array(
      select m.sal from public.lgpd_marcas_de_apagamento m where m.organization_id = r.organization_id);
    perform public.fn_lgpd_cascade_redact_contact(r.organization_id, r.id, null);
    delete from public.lgpd_marcas_de_apagamento m
     where m.organization_id = r.organization_id and not (m.sal = any(v_marcas_antes));
    v_apagados := v_apagados + 1;
  end loop;
  return v_apagados;
end;
$$;

revoke all     on function public.fn_expurgar_decisores_no_crm(int, int) from public;
revoke execute on function public.fn_expurgar_decisores_no_crm(int, int) from anon;
revoke execute on function public.fn_expurgar_decisores_no_crm(int, int) from authenticated;
grant  execute on function public.fn_expurgar_decisores_no_crm(int, int) to service_role;

notify pgrst, 'reload schema';
