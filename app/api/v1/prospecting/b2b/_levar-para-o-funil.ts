/**
 * Escreve no CRM o que `lib/prospecting/b2b/para-o-funil.ts` decidiu: o contato e o negócio de cada
 * empresa, em lotes. O negócio nasce por `createLeadHandler`, como o criado à mão e o da planilha
 * (`via_planilha`: a sequência "Lead criado" não dispara mensagem para a lista inteira).
 *
 * A conferência roda de novo a cada lote, então repetir o pedido continua de onde parou: a empresa que
 * já entrou aparece como `ja_no_funil`, e o índice único (origem + CNPJ) segura dois cliques juntos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { createLeadHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { logger } from "@/lib/logger";
import { conferirParaOFunil, ORIGEM_B2B, type NegocioDaLista } from "@/lib/prospecting/b2b/para-o-funil";
import { ErroDaBuscaB2b } from "@/lib/prospecting/b2b/store";

/** Quantas empresas por pedido; a tela repete enquanto `restam` for maior que zero. */
export const POR_LOTE = 50;

async function etapaDeEntrada(admin: SupabaseClient, org: string, pipelineId: string): Promise<string> {
  const { data: funil, error: erroFunil } = await admin
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", org)
    .eq("id", pipelineId)
    .eq("is_archived", false)
    .maybeSingle();
  if (erroFunil) throw new Error(erroFunil.message);
  if (!funil) throw new ErroDaBuscaB2b("Funil não encontrado.", 404);
  const { data: etapa, error } = await admin
    .from("crm_stages")
    .select("id")
    .eq("organization_id", org)
    .eq("pipeline_id", pipelineId)
    .eq("is_archived", false)
    .eq("is_won", false)
    .eq("is_lost", false)
    .order("position", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!etapa) throw new ErroDaBuscaB2b("Este funil não tem etapas abertas.", 422);
  return (etapa as { id: string }).id;
}

async function criarContato(admin: SupabaseClient, ctx: HandlerCtx, n: NegocioDaLista): Promise<string> {
  const { contato } = n;
  const { data, error } = await admin
    .from("contacts")
    .insert({
      organization_id: ctx.organization_id,
      name: contato.nome,
      display_name: contato.nome,
      phone_number: contato.telefone,
      phone_type: contato.telefone ? (/^\+55\d{2}9\d{8}$/.test(contato.telefone) ? "celular" : "fixo") : null,
      email: contato.email,
      city: contato.cidade,
      state: contato.uf,
      source: ORIGEM_B2B,
      source_metadata: {
        cnpj: n.cnpj,
        // `retencao_ate` só na PESSOA: é por ele que `fn_expurgar_decisores_no_crm` acha quem venceu.
        ...(contato.decisor
          ? {
              b2b_contato_id: contato.decisor.id,
              cargo: contato.decisor.cargo,
              base_legal: "legitimo_interesse_b2b",
              retencao_ate: contato.decisor.guardar_ate,
            }
          : {}),
      },
      created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return (data as { id: string }).id;
}

export async function levarParaOFunil(
  pool: pg.Pool,
  admin: SupabaseClient,
  ctx: HandlerCtx,
  searchId: string,
  pipelineId: string,
) {
  const org = ctx.organization_id;
  const stageId = await etapaDeEntrada(admin, org, pipelineId);
  const { entram } = await conferirParaOFunil(pool, org, searchId);
  let criados = 0;
  const falhas: Array<{ empresa: string; cnpj: string }> = [];
  for (const n of entram.slice(0, POR_LOTE)) {
    let contatoId: string | null = null;
    try {
      contatoId = await criarContato(admin, ctx, n);
      await createLeadHandler(admin, ctx, {
        pipeline_id: pipelineId,
        stage_id: stageId,
        title: n.titulo,
        description: n.descricao,
        contact_id: contatoId,
        tags: n.etiquetas,
        source: ORIGEM_B2B,
        external_id: n.cnpj,
        ...(n.sinal ? { source_metadata: { sinal: n.sinal } } : {}),
        via_planilha: true,
      });
      criados += 1;
    } catch (e) {
      // Contato sem negócio não pode sobrar: ninguém o pediu, e ele barraria a próxima tentativa.
      if (contatoId) {
        const { error } = await admin.from("contacts").delete().eq("organization_id", org).eq("id", contatoId);
        if (error) logger.warn("[prospeccao-b2b] contato sem negócio não saiu", { contact_id: contatoId, error: error.message });
      }
      // Funil que exige campo recusa todas: parar na primeira, com o motivo que a pessoa conserta.
      if (e instanceof ApiError && e.status < 500) throw new ErroDaBuscaB2b(e.message, e.status);
      logger.warn("[prospeccao-b2b] empresa não entrou no funil", {
        request_id: ctx.requestId,
        cnpj: n.cnpj,
        error: e instanceof Error ? e.message : String(e),
      });
      falhas.push({ empresa: n.titulo, cnpj: n.cnpj });
    }
  }
  return { criados, falhas, restam: Math.max(0, entram.length - POR_LOTE) };
}
