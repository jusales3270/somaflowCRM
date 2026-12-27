import type { SupabaseClient } from "@supabase/supabase-js";

import { hashDoEndereco } from "@/lib/campanhas/exclusoes";
import { phoneLookupVariants } from "@/lib/channels/phone-variants";

import { motivoParaNaoLigar, type MotivoParaNaoLigar } from "./motivo-para-nao-ligar";

export type MotivoDaRecusa = MotivoParaNaoLigar | "excluido";

/**
 * Este número pode receber ligação? A pergunta que vem ANTES de toda ligação do tronco.
 *
 * Quem pediu para parar está gravado no CONTATO, e a ligação pode chegar aqui só com o número
 * (discagem avulsa, lista por CNPJ). Por isso o número também é procurado no cadastro, com e
 * sem o nono dígito, e na lista de exclusão da operação. Basta um motivo para recusar.
 *
 * `admin` é o cliente do servidor: a ficha pessoal de outra pessoa não vem na leitura com a
 * sessão, e "não veio" seria lido como "pode ligar". Só o motivo sai daqui, nunca a ficha.
 * Falha de leitura LANÇA: não saber se a pessoa pediu para parar não é licença para ligar.
 */
export async function motivoParaRecusarLigacao(
  admin: SupabaseClient,
  organizationId: string,
  alvo: { numero: string; contatoId: string | null },
): Promise<MotivoDaRecusa | null> {
  // Discado à moda local (DDD + número, sem o 55), o cadastro o guarda com o país.
  const digitos = alvo.numero.replace(/\D/g, "");
  const local = !alvo.numero.trim().startsWith("+") && /^[1-9]\d{9,10}$/.test(digitos);
  const numeros = [...phoneLookupVariants(digitos), ...(local ? phoneLookupVariants(`55${digitos}`) : [])];
  const contatos = () =>
    admin
      .from("contacts")
      .select("is_blocked, is_personal, is_anonymized")
      .eq("organization_id", organizationId);

  const [porNumero, porId, exclusao] = await Promise.all([
    contatos().in("phone_number", numeros),
    alvo.contatoId ? contatos().eq("id", alvo.contatoId) : { data: [], error: null },
    admin
      .from("campaign_suppressions")
      .select("id")
      .eq("organization_id", organizationId)
      .in("recipient_address_hash", numeros.map(hashDoEndereco))
      .limit(1),
  ]);
  const erro = porNumero.error ?? porId.error ?? exclusao.error;
  if (erro) throw new Error(`quem não recebe ligação: leitura — ${erro.message}`);

  for (const contato of [...(porId.data ?? []), ...(porNumero.data ?? [])]) {
    const motivo = motivoParaNaoLigar(contato);
    if (motivo) return motivo;
  }
  return (exclusao.data ?? []).length > 0 ? "excluido" : null;
}

/** A resposta de cada recusa: as mesmas de `app/api/v1/voice/calls/route.ts`. */
export const RECUSA_DA_LIGACAO: Record<MotivoDaRecusa, { code: string; message: string; status: number }> = {
  bloqueado: { code: "forbidden", message: "Este contato pediu para não ser incomodado.", status: 403 },
  pessoal: { code: "forbidden", message: "Contato marcado como pessoal.", status: 403 },
  anonimizado: { code: "contact_anonymized", message: "Contato anonimizado não pode ser chamado.", status: 422 },
  excluido: { code: "forbidden", message: "Este número está na lista de exclusão.", status: 403 },
};
