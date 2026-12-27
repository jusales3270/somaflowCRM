/**
 * O sinal de compra dentro do e-mail: a frase por tipo e até quando ela vale.
 *
 * A frase é FIXA e diz só o que a fonte sustenta. O título da notícia não entra no e-mail: ele pode estar
 * cortado ou ser de outra empresa de mesmo nome, e quem confere isso é a pessoa, na lista, antes de levar
 * a empresa ao funil.
 */
export const TIPOS_DE_SINAL = ["contratacao", "expansao", "investimento", "certificacao"] as const;
export type TipoDeSinal = (typeof TIPOS_DE_SINAL)[number];

export const FRASE_DO_SINAL: Record<TipoDeSinal, string> = {
  contratacao: "vi que vocês abriram vaga nos últimos meses",
  expansao: "vi a notícia sobre a ampliação da operação de vocês",
  investimento: "vi a notícia sobre o investimento de vocês",
  certificacao: "vi a notícia sobre a certificação de vocês",
};

/** O mesmo valor de `ORIGEM_B2B` (`./para-o-funil.ts`), sem trazer o motor da lista para o worker de e-mail. */
const ORIGEM = "prospeccao_b2b";
/** Depois disto o assunto esfriou: o e-mail usa o texto reserva. */
const VALE_DIAS = 90;

export function sinalParaOEmail(
  negocio: { title?: string; source?: string; source_metadata?: unknown } | null,
  agora: Date,
): { empresa: string | null; sinal: string | null } {
  if (negocio?.source !== ORIGEM) return { empresa: null, sinal: null };
  const guardado = (negocio.source_metadata as { sinal?: { tipo?: unknown; achado_em?: unknown } } | null)?.sinal;
  const tipo = TIPOS_DE_SINAL.find((x) => x === guardado?.tipo);
  const achado = typeof guardado?.achado_em === "string" ? Date.parse(guardado.achado_em) : NaN;
  const vale = agora.getTime() - achado <= VALE_DIAS * 86_400_000;
  return { empresa: negocio.title?.trim() || null, sinal: tipo && vale ? FRASE_DO_SINAL[tipo] : null };
}
