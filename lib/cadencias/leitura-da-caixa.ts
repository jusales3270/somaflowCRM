/**
 * LÊ AS CAIXAS DA PROSPECÇÃO e fecha o laço: quem respondeu sai da sequência e vira tarefa para uma
 * pessoa; quem não existe para de receber.
 *
 * Só o que casa com uma cadência nossa deixa rastro no CRM. O resto da caixa não é gravado, não é marcado
 * como lido e não sai do lugar. O texto da resposta vai para a tarefa do negócio, que é onde alguém o lê, e
 * some com a anonimização do contato (gatilho da 9005); o recibo guarda só o hash do Message-ID.
 */
import { createHash } from "node:crypto";

import { simpleParser } from "mailparser";

import { audit } from "@/lib/audit";
import { portaDaAplicacao } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";

import { abrirCaixa, clienteImap, type Caixa } from "./caixa";
import { classificarMensagem, type MensagemRecebida } from "./mensagem-recebida";

type Admin = ReturnType<typeof createAdminClient>;

/** Mensagens por caixa e por rodada; o resto fica para a próxima, daqui a poucos minutos. */
const POR_RODADA = 50;
/** Uma resposta cabe folgada; acima disto é anexo, que não interessa. */
const BYTES_POR_MENSAGEM = 256 * 1024;
const POSSE_MS = 4 * 60_000;

export interface ResultadoDaLeitura {
  caixas: number;
  respostas: number;
  devolucoes: number;
  erros: number;
}

interface Alvo {
  enrollment_id: string | null;
  contact_id: string;
  lead_id: string | null;
  inscrito_por: string | null;
}

async function acharAlvo(admin: Admin, org: string, inscricao: string | null, email: string | null): Promise<Alvo | null> {
  const colunas = "id, contact_id, lead_id, inscrito_por";
  type Linha = { id: string; contact_id: string; lead_id: string; inscrito_por: string | null };
  const alvo = (l: Linha): Alvo => ({ enrollment_id: l.id, contact_id: l.contact_id, lead_id: l.lead_id, inscrito_por: l.inscrito_por });
  if (inscricao) {
    const { data, error } = await admin
      .from("email_cadence_enrollments")
      .select(colunas)
      .eq("organization_id", org)
      .eq("id", inscricao)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data) return alvo(data as unknown as Linha);
  }
  // Há programa de e-mail que responde sem citar o original: vale o endereço, se ele recebeu cadência.
  if (!email) return null;
  const { data: contatos, error: erroContato } = await admin
    .from("contacts")
    .select("id")
    .eq("organization_id", org)
    .eq("email_normalized", email)
    .is("is_merged_into", null)
    .limit(5);
  if (erroContato) throw new Error(erroContato.message);
  const ids = (contatos ?? []).map((c) => (c as { id: string }).id);
  if (!ids.length) return null;
  const { data, error } = await admin
    .from("email_cadence_enrollments")
    .select(colunas)
    .eq("organization_id", org)
    .in("contact_id", ids)
    .gt("emails_enviados", 0)
    .order("ultimo_email_em", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? alvo(data as unknown as Linha) : null;
}

/** Grava o recibo e devolve o id; `null` = esta mensagem já foi tratada (a rodada anterior caiu antes de andar o cursor). */
async function registrar(admin: Admin, org: string, chave: string, tipo: "resposta" | "devolucao", codigo: string | null, a: Alvo) {
  const { data, error } = await admin
    .from("prospecting_mailbox_messages")
    .upsert(
      {
        organization_id: org,
        mensagem_hash: createHash("sha256").update(chave).digest("hex"),
        tipo,
        codigo,
        enrollment_id: a.enrollment_id,
        contact_id: a.contact_id,
        lead_id: a.lead_id,
      },
      { onConflict: "organization_id,mensagem_hash", ignoreDuplicates: true },
    )
    .select("id");
  if (error) throw new Error(error.message);
  return (data?.[0] as { id: string } | undefined)?.id ?? null;
}

export async function tratarMensagem(
  admin: Admin,
  caixa: Pick<Caixa, "organization_id" | "endereco">,
  chave: string,
  m: MensagemRecebida,
  requestId: string,
): Promise<"resposta" | "devolucao" | null> {
  if (m.tipo === "ignorar") return null;
  const org = caixa.organization_id;
  const a = await acharAlvo(admin, org, m.inscricao, m.tipo === "resposta" ? m.de : m.para);
  if (!a) return null;

  // PARAR vem antes do recibo: se cair no meio, a próxima rodada repete, e parar de novo não muda nada.
  const { error } = await admin.rpc("fn_cadencia_parar_por_retorno", {
    p_org: org,
    p_contato: a.contact_id,
    p_motivo: m.tipo === "resposta" ? "respondeu" : "bounce",
  });
  if (error) throw new Error(error.message);
  if (m.tipo === "devolucao" && m.enderecoNaoExiste) await marcarEnderecoInvalido(admin, org, a.contact_id, m.para);
  if (m.tipo === "resposta" && m.pediuParaSair) {
    const { error: erroBloqueio } = await admin
      .from("contacts")
      .update({ is_blocked: true, blocked_at: new Date().toISOString(), blocked_reason: "Pediu para sair por e-mail" })
      .eq("organization_id", org)
      .eq("id", a.contact_id)
      .eq("is_blocked", false);
    if (erroBloqueio) throw new Error(erroBloqueio.message);
  }

  const recibo = await registrar(admin, org, chave, m.tipo, m.tipo === "devolucao" ? m.codigo : null, a);
  if (!recibo) return null;
  if (m.tipo === "resposta") {
    const tarefa = await criarTarefaInterna(portaDaAplicacao(), {
      organizationId: org,
      titulo: m.pediuParaSair ? "{{lead.title}} pediu para não receber mais e-mails" : "{{lead.title}} respondeu ao e-mail",
      descricao: `${m.trecho || "(sem texto)"}\n\nA conversa está na caixa ${caixa.endereco}.`,
      venceEmDias: m.pediuParaSair ? 1 : 0,
      atribuirA: { exato: a.inscrito_por },
      prioridade: m.pediuParaSair ? "low" : "high",
      leadId: a.lead_id,
      contactId: a.contact_id,
      origem: "cadencias:resposta",
      requestId,
    });
    // A sequência já parou; a falta da tarefa não pode ser silenciosa, porque ninguém saberia da resposta.
    if (!tarefa.ok) logger.error("[cadencias] resposta sem tarefa", { organization_id: org, lead_id: a.lead_id, codigo: tarefa.codigo });
    else {
      // É por este vínculo que a anonimização do contato apaga o texto da tarefa.
      const { error: erroVinculo } = await admin.from("prospecting_mailbox_messages").update({ task_id: tarefa.tarefa_id }).eq("organization_id", org).eq("id", recibo);
      if (erroVinculo) throw new Error(erroVinculo.message);
    }
  }
  void audit({
    action: "cadencia.retorno_recebido",
    organizationId: org,
    resourceType: "email_cadence_enrollment",
    resourceId: a.enrollment_id,
    bypassedRls: true,
    requestId,
    metadata: { tipo: m.tipo, codigo: m.tipo === "devolucao" ? m.codigo : null, pediu_para_sair: m.tipo === "resposta" && m.pediuParaSair },
  });
  return m.tipo;
}

/** O endereço, e não o contato: trocado o e-mail na ficha, ele volta a poder receber. */
export async function marcarEnderecoInvalido(admin: Admin, org: string, contatoId: string, endereco: string | null): Promise<void> {
  const { data, error } = await admin
    .from("contacts")
    .select("email_normalized, source_metadata")
    .eq("organization_id", org)
    .eq("id", contatoId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const c = data as { email_normalized: string | null; source_metadata: Record<string, unknown> | null } | null;
  if (!c?.email_normalized || (endereco && endereco !== c.email_normalized)) return;
  const { error: erroGravacao } = await admin
    .from("contacts")
    .update({ source_metadata: { ...(c.source_metadata ?? {}), email_invalido: c.email_normalized } } as never)
    .eq("organization_id", org)
    .eq("id", contatoId);
  if (erroGravacao) throw new Error(erroGravacao.message);
}

async function lerCaixa(admin: Admin, caixa: Caixa, requestId: string) {
  const org = caixa.organization_id;
  const contagem = { respostas: 0, devolucoes: 0 };
  const cliente = await clienteImap(caixa);
  try {
    await cliente.connect();
    const trava = await cliente.getMailboxLock("INBOX", { readOnly: true });
    try {
      const aberta = cliente.mailbox;
      if (!aberta) throw new Error("INBOX não abriu");
      const validade = Number(aberta.uidValidity);
      if (validade !== Number(caixa.uid_validity)) {
        // O servidor renumerou a caixa: o cursor antigo não quer dizer nada. Recomeça daqui.
        await andar(admin, org, { uid_validity: validade, ultimo_uid: Math.max(0, Number(aberta.uidNext) - 1) });
        return contagem;
      }
      const achados = await cliente.search({ uid: `${Number(caixa.ultimo_uid) + 1}:*` }, { uid: true });
      // `N:*` devolve a última mensagem mesmo quando ela é menor que N.
      const uids = (achados || []).filter((u) => u > Number(caixa.ultimo_uid)).sort((x, y) => x - y).slice(0, POR_RODADA);
      for (const uid of uids) {
        const bruta = await cliente.fetchOne(String(uid), { source: { maxLength: BYTES_POR_MENSAGEM } }, { uid: true });
        if (bruta && bruta.source) {
          const aberto = await simpleParser(bruta.source).catch(() => null);
          if (aberto) {
            const tipo = await tratarMensagem(
              admin,
              caixa,
              aberto.messageId ?? `${validade}:${uid}`,
              classificarMensagem(aberto, bruta.source.toString("latin1")),
              requestId,
            );
            if (tipo === "resposta") contagem.respostas += 1;
            if (tipo === "devolucao") contagem.devolucoes += 1;
          }
        }
        await andar(admin, org, { ultimo_uid: uid });
      }
      return contagem;
    } finally {
      trava.release();
    }
  } finally {
    cliente.close();
  }
}

async function andar(admin: Admin, org: string, campos: { uid_validity?: number; ultimo_uid: number }) {
  const { error } = await admin.from("prospecting_mailboxes").update(campos).eq("organization_id", org);
  if (error) throw new Error(error.message);
}

export async function lerCaixas(admin: Admin, agora: Date, requestId: string): Promise<ResultadoDaLeitura> {
  const total: ResultadoDaLeitura = { caixas: 0, respostas: 0, devolucoes: 0, erros: 0 };
  const { data, error } = await admin.from("prospecting_mailboxes").select("organization_id");
  if (error) throw new Error(error.message);
  for (const { organization_id: org } of (data ?? []) as Array<{ organization_id: string }>) {
    // Posse por tempo: duas rodadas juntas leriam as mesmas mensagens.
    const { data: minha, error: erroPosse } = await admin
      .from("prospecting_mailboxes")
      .update({ lendo_ate: new Date(agora.getTime() + POSSE_MS).toISOString() })
      .eq("organization_id", org)
      .or(`lendo_ate.is.null,lendo_ate.lt.${agora.toISOString()}`)
      .select("organization_id");
    if (erroPosse) throw new Error(erroPosse.message);
    if (!(minha ?? []).length) continue;
    total.caixas += 1;
    let ultimo_erro: string | null = null;
    try {
      const caixa = await abrirCaixa(admin, org);
      if (caixa) {
        const r = await lerCaixa(admin, caixa, requestId);
        total.respostas += r.respostas;
        total.devolucoes += r.devolucoes;
      }
    } catch (e) {
      total.erros += 1;
      ultimo_erro = "Não foi possível ler a caixa. Confira o servidor de leitura (IMAP), o usuário e a senha.";
      logger.error("[cadencias] leitura da caixa falhou", { organization_id: org, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
    }
    const { error: erroFim } = await admin
      .from("prospecting_mailboxes")
      .update({ lendo_ate: null, ultimo_erro, ...(ultimo_erro ? {} : { lida_em: new Date().toISOString() }) })
      .eq("organization_id", org);
    if (erroFim) logger.error("[cadencias] posse da caixa não foi devolvida", { organization_id: org, error: erroFim.message });
  }
  return total;
}
