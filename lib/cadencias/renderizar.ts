/**
 * Substitui `{{variavel}}` pelo dado REAL do lead — a versão de produção de
 * `renderizarExemplo` (`variaveis.ts`, que usa dado fictício pra prévia).
 *
 * `empresa` e `cargo` NÃO têm coluna própria em `contacts` hoje (schema: id,
 * name, display_name, email, phone_number, tags...) — ficam com o placeholder
 * VISÍVEL quando não resolvidos, o mesmo comportamento de uma variável que não
 * existe: `{{empresa}}` aparecendo no e-mail é um sinal de dado faltando, e é
 * menos enganoso que um espaço em branco silencioso ("Vi que a  atua em...").
 * `segmento` resolve pela tag da PRÓPRIA cadência (`configuracao.tagDoSegmento`),
 * que é dado real e já existe — não precisa de coluna nova.
 *
 * SomaFlow: `empresa` e `sinal` resolvem nos negócios da lista por CNPJ, e `{{chave|reserva}}` dá o texto
 * de quem não tem o dado.
 */
import { PADRAO_DE_VARIAVEL } from "./variaveis";

export interface DadosParaRenderizar {
  nomeDoContato: string | null;
  nomeDoVendedor: string | null;
  segmento: string;
  empresa?: string | null;
  sinal?: string | null;
}

export function renderizarComLead(texto: string, dados: DadosParaRenderizar): string {
  const nomeCompleto = (dados.nomeDoContato ?? "").trim();
  const primeiroNome = nomeCompleto.split(/\s+/)[0] || "";
  const valores: Record<string, string | undefined> = {
    primeiro_nome: primeiroNome || undefined,
    nome: nomeCompleto || undefined,
    vendedor: dados.nomeDoVendedor?.trim() || undefined,
    segmento: dados.segmento || undefined,
    empresa: dados.empresa?.trim() || undefined,
    sinal: dados.sinal?.trim() || undefined,
  };
  return texto.replace(PADRAO_DE_VARIAVEL, (inteiro, chave: string, reserva?: string) => {
    if (!(chave in valores)) return inteiro; // variável desconhecida: fica visível
    return valores[chave] ?? reserva?.trim() ?? inteiro; // conhecida, sem dado e sem reserva: também fica visível
  });
}
