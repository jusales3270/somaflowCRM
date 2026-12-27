/**
 * Por que este contato NÃO recebe ligação — a regra de `app/api/v1/voice/calls/route.ts`
 * (403 para bloqueado e pessoal, 422 para anonimizado), num lugar que a fila, o botão Ligar,
 * o discador `tel:` e a rota de resultado leem igual. `null` = pode ligar.
 */
export type MotivoParaNaoLigar = "bloqueado" | "pessoal" | "anonimizado";

export function motivoParaNaoLigar(
  contato: { is_blocked?: boolean | null; is_personal?: boolean | null; is_anonymized?: boolean | null } | null | undefined,
): MotivoParaNaoLigar | null {
  if (contato?.is_blocked) return "bloqueado";
  if (contato?.is_personal) return "pessoal";
  if (contato?.is_anonymized) return "anonimizado";
  return null;
}
