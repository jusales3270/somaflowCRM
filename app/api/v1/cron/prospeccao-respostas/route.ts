/**
 * GET/POST /api/v1/cron/prospeccao-respostas — lê as caixas da prospecção a cada 5 minutos e para a
 * cadência de quem respondeu ou cujo endereço não existe (`lib/cadencias/leitura-da-caixa.ts`).
 *
 * Fora do `cadencia-worker` de propósito: aquele sai cedo quando não há e-mail a enviar, e é justamente
 * depois do último e-mail que a resposta chega. Sem caixa cadastrada, a rodada é uma leitura de tabela.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { lerCaixas } from "@/lib/cadencias/leitura-da-caixa";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 240;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  try {
    // Cada resposta ou devolução tratada audita `cadencia.retorno_recebido`; a rodada em si não muda nada.
    return ok(await lerCaixas(createAdminClient(), new Date(), requestId), { requestId });
  } catch (e) {
    logger.error("[prospeccao-respostas] rodada falhou", { requestId, error: e instanceof Error ? e.message : String(e) });
    return fail("internal_error", "Failed to read prospecting mailboxes.", 500, { requestId });
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
