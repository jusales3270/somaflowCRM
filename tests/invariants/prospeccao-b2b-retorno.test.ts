/**
 * O RETORNO DO E-MAIL E O PLACAR DA PROSPECÇÃO (migration 9005), num Postgres real com o baseline.
 *
 *   1. As três tabelas novas e as duas funções só a service role alcança.
 *   2. Resposta para as sequências ATIVAS daquele contato, com o evento, e não mexe em outra empresa.
 *   3. Anonimizar o contato apaga o texto da resposta na tarefa, e só o dele.
 *   4. O placar conta por EMPRESA, desconta devolução e reunião cancelada, e não mistura organizações.
 *   5. O decisor vencido que respondeu por e-mail não é anonimizado pelo prazo.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_CONTACT_2, GOV_CONTACT_3, GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_STAGE, lastLine, seedGov, sql } from "./gov-helpers";

const id = (n: number) => `90050000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OUTRA = id(900);
const CADENCIA = id(1);
const LEAD_2 = id(2);
const LEAD_3 = id(3);
const INSCRICAO_2 = id(4);
const INSCRICAO_3 = id(5);
const TAREFA_2 = id(6);
const TAREFA_3 = id(7);
const valor = (q: string) => lastLine(sql(q));
const hash = (letra: string) => letra.repeat(64);

beforeAll(() => {
  seedGov();
  sql(`select public.fn_cadencias_provisionar();
    insert into organizations (id, slug, legal_name, display_name) values ('${OUTRA}', 'org-9005', 'Org 9005 LTDA', 'Org 9005') on conflict (id) do nothing;
    update contacts set is_anonymized=false, email=id||'@synthetic.test' where id in ('${GOV_CONTACT_2}','${GOV_CONTACT_3}');
    insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, source, external_id) values
      ('${LEAD_2}','${GOV_ORG}','${GOV_PIPELINE}','${GOV_STAGE}','${GOV_CONTACT_2}','Empresa 2','prospeccao_b2b','90050000000102'),
      ('${LEAD_3}','${GOV_ORG}','${GOV_PIPELINE}','${GOV_STAGE}','${GOV_CONTACT_3}','Empresa 3','prospeccao_b2b','90050000000103');
    insert into email_cadences (id, organization_id, name, status) values ('${CADENCIA}','${GOV_ORG}','Cadência 9005','ativa');
    insert into email_cadence_enrollments (id, organization_id, cadence_id, lead_id, contact_id, status, proximo_em, emails_enviados) values
      ('${INSCRICAO_2}','${GOV_ORG}','${CADENCIA}','${LEAD_2}','${GOV_CONTACT_2}','ativa',now(),2),
      ('${INSCRICAO_3}','${GOV_ORG}','${CADENCIA}','${LEAD_3}','${GOV_CONTACT_3}','ativa',now(),1);
    insert into crm_tasks (id, organization_id, title, description, lead_id, contact_id) values
      ('${TAREFA_2}','${GOV_ORG}','Respondeu','texto de quem respondeu','${LEAD_2}','${GOV_CONTACT_2}'),
      ('${TAREFA_3}','${GOV_ORG}','Outra','texto de outra pessoa','${LEAD_3}','${GOV_CONTACT_3}');`);
});

describe("retorno do e-mail (9005)", () => {
  it.each(["prospecting_mailboxes", "prospecting_mailbox_messages", "prospecting_b2b_signals"])("%s: só a service role", (tabela) => {
    for (const papel of ["anon", "authenticated"])
      for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"])
        expect(valor(`select has_table_privilege('${papel}','public.${tabela}','${p}');`), `${papel} ${p}`).toBe("f");
    for (const org of [GOV_ORG, OUTRA])
      expect(() =>
        sql(`set role authenticated;
          select set_config('request.jwt.claims', '{"sub":"${GOV_MANAGER}"}', false);
          select count(*) from public.${tabela} where organization_id = '${org}';`),
      ).toThrow(/permission denied/);
  });
  it.each(["public.fn_cadencia_parar_por_retorno(uuid, uuid, text)", "public.fn_placar_da_prospeccao(uuid, timestamptz, timestamptz)"])(
    "%s: só a service role",
    (f) => {
      expect(valor(`select has_function_privilege('anon','${f}','execute')::text || has_function_privilege('authenticated','${f}','execute')::text || has_function_privilege('service_role','${f}','execute')::text;`)).toBe("falsefalsetrue");
    },
  );

  it("para a sequência ativa do contato, uma vez, e só na organização pedida", () => {
    const parar = (org: string, motivo = "respondeu") => valor(`select public.fn_cadencia_parar_por_retorno('${org}','${GOV_CONTACT_2}','${motivo}');`);
    expect(parar(OUTRA)).toBe("0");
    expect(parar(GOV_ORG)).toBe("1");
    expect(parar(GOV_ORG)).toBe("0");
    expect(valor(`select status||':'||motivo_parada from email_cadence_enrollments where id='${INSCRICAO_2}';`)).toBe("parada:respondeu");
    expect(valor(`select status from email_cadence_enrollments where id='${INSCRICAO_3}';`)).toBe("ativa");
    expect(valor(`select count(*) from email_cadence_events where enrollment_id='${INSCRICAO_2}' and tipo='parada';`)).toBe("1");
    expect(() => parar(GOV_ORG, "ganho_ou_perdido")).toThrow();
  });

  it("o placar conta por empresa, sem devolução, sem reunião cancelada e sem a outra organização", () => {
    sql(`insert into prospecting_mailbox_messages (organization_id, mensagem_hash, tipo, contact_id, lead_id, task_id) values
        ('${GOV_ORG}','${hash("a")}','resposta','${GOV_CONTACT_2}','${LEAD_2}','${TAREFA_2}'),
        ('${GOV_ORG}','${hash("b")}','resposta','${GOV_CONTACT_2}','${LEAD_2}',null),
        ('${GOV_ORG}','${hash("c")}','devolucao','${GOV_CONTACT_3}','${LEAD_3}',null);
      insert into prospecting_provider_costs (organization_id, provider, operacao, unidades, custo_brl_cents) values ('${GOV_ORG}','serper','sinais',1,55);`);
    const placar = (org: string) => JSON.parse(valor(`select public.fn_placar_da_prospeccao('${org}', now()-interval '1 day', now()+interval '1 day');`));
    expect(placar(GOV_ORG)).toMatchObject({ empresas: 2, com_email_enviado: 2, com_email_entregue: 1, responderam: 1, reunioes_marcadas: 0, reunioes_realizadas: 0 });
    expect(placar(GOV_ORG).custo_brl_cents).toBeGreaterThanOrEqual(55);
    expect(placar(OUTRA)).toMatchObject({ empresas: 0, com_email_enviado: 0, responderam: 0, custo_brl_cents: 0 });
  });

  it("decisor vencido que respondeu por e-mail fica; o que não respondeu sai", () => {
    sql(`update contacts set source='prospeccao_b2b', source_metadata='{"retencao_ate":"2020-01-01T00:00:00Z"}'::jsonb where id in ('${GOV_CONTACT_2}','${GOV_CONTACT_3}');
         select public.fn_expurgar_decisores_no_crm(1, 200);`);
    expect(valor(`select is_anonymized from contacts where id='${GOV_CONTACT_2}';`)).toBe("f");
    expect(valor(`select is_anonymized from contacts where id='${GOV_CONTACT_3}';`)).toBe("t");
  });

  it("anonimizar apaga o texto da resposta na tarefa", () => {
    expect(valor(`select description from crm_tasks where id='${TAREFA_2}';`)).toBe("texto de quem respondeu");
    sql(`select public.fn_lgpd_cascade_redact_contact('${GOV_ORG}', '${GOV_CONTACT_2}', null);`);
    expect(valor(`select coalesce(description,'(apagado)') from crm_tasks where id='${TAREFA_2}';`)).toBe("(apagado)");
    // A tarefa sem vínculo com e-mail recebido não é deste gatilho.
    expect(valor(`select description from crm_tasks where id='${TAREFA_3}';`)).toBe("texto de outra pessoa");
  });
});
