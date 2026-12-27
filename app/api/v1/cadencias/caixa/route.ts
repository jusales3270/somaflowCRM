/**
 * A caixa de e-mail da prospecção (`lib/cadencias/caixa.ts`), uma por empresa.
 *
 * GET → como está, sem a senha. PUT → testa a entrada nos dois servidores e só então salva. DELETE → remove.
 * Só admin e só por sessão: é credencial, e token de API não a administra.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { caixaSchema, ErroDaCaixa, estadoDaCaixa, removerCaixa, salvarCaixa } from "@/lib/cadencias/caixa";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
const headers = { "Cache-Control": "no-store" };

async function entrar(requestId: string) {
  const authz = await requireRole("admin", { requestId, resource: "cadencias" });
  if (!authz.ok) return { resposta: authz.response };
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cadencias")))
    return { resposta: fail("not_found", "Módulo indisponível.", 404, { requestId }) };
  return { admin, orgId: authz.org.orgId, usuario: authz.user.id };
}

function falha(e: unknown, requestId: string) {
  if (e instanceof ErroDaCaixa) return fail("validation_failed", e.message, 422, { requestId, headers });
  logger.error("[cadencias] caixa da prospecção", { request_id: requestId, error: e instanceof Error ? e.message : String(e) });
  return fail("internal_error", "Não foi possível concluir. Tente de novo em instantes.", 500, { requestId, headers });
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const a = await entrar(requestId);
  if ("resposta" in a) return a.resposta!;
  try {
    return ok({ caixa: await estadoDaCaixa(a.admin, a.orgId) }, { requestId, headers });
  } catch (e) {
    return falha(e, requestId);
  }
}

export async function PUT(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const a = await entrar(requestId);
  if ("resposta" in a) return a.resposta!;
  const parsed = caixaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Confira o endereço, os servidores e as portas.", 422, { requestId, headers });
  // Cada tentativa abre conexão num servidor que a pessoa digitou.
  const taxa = await checkRateLimit(`cadencia_caixa:${a.orgId}`, 20, 3600);
  if (!taxa.allowed) return fail("rate_limited", "Muitas tentativas nesta hora. Aguarde um pouco e tente de novo.", 429, { requestId, headers });
  try {
    await salvarCaixa(a.admin, a.orgId, parsed.data);
    void audit({
      action: "cadencia.caixa_salva",
      actorUserId: a.usuario,
      organizationId: a.orgId,
      resourceType: "organization",
      resourceId: a.orgId,
      requestId,
      metadata: { smtp_host: parsed.data.smtp_host, imap_host: parsed.data.imap_host, trocou_senha: parsed.data.senha !== "" },
    });
    return ok({ caixa: await estadoDaCaixa(a.admin, a.orgId) }, { requestId, headers });
  } catch (e) {
    return falha(e, requestId);
  }
}

export async function DELETE(): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const a = await entrar(requestId);
  if ("resposta" in a) return a.resposta!;
  try {
    await removerCaixa(a.admin, a.orgId);
    void audit({ action: "cadencia.caixa_removida", actorUserId: a.usuario, organizationId: a.orgId, resourceType: "organization", resourceId: a.orgId, requestId, metadata: {} });
    return ok({ caixa: null }, { requestId, headers });
  } catch (e) {
    return falha(e, requestId);
  }
}
