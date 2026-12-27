/**
 * O PLACAR da prospecção: das empresas levadas ao funil no período, quantas receberam e-mail, responderam,
 * marcaram e tiveram a reunião, e quanto custou cada reunião realizada. Conta no banco
 * (`fn_placar_da_prospeccao`), por EMPRESA: três e-mails para a mesma contam um.
 */
import { z } from "zod";

import { createAdminClient } from "@/lib/supabase/admin";

const n = z.coerce.number();
export const placarSchema = z.object({
  empresas: n,
  com_email_enviado: n,
  com_email_entregue: n,
  responderam: n,
  reunioes_marcadas: n,
  reunioes_realizadas: n,
  custo_brl_cents: n,
});
export type Placar = z.infer<typeof placarSchema>;

export async function lerPlacar(org: string, dias: number): Promise<Placar> {
  const ate = new Date();
  const { data, error } = await createAdminClient().rpc("fn_placar_da_prospeccao", {
    p_org: org,
    p_desde: new Date(ate.getTime() - dias * 86_400_000).toISOString(),
    p_ate: ate.toISOString(),
  });
  if (error) throw new Error(error.message);
  return placarSchema.parse(data);
}
