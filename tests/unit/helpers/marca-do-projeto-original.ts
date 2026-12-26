import { readFileSync } from "node:fs";

/**
 * SomaFlow: aqui a marca padrão nunca é "a do produto"
 * (`DISTRIBUICAO_TEM_ARTE_VETORIAL`, em `lib/branding.ts`), então o pedido de
 * estrela e as oportunidades do canal de avisos ficam sempre desligados. Os
 * testes que provam a regra do canal com a marca do projeto ORIGINAL trocam só
 * essas duas saídas. O endereço é lido da fonte para não ser repetido aqui.
 */
export function comoNoProjetoOriginal<T extends { DEFAULT_APP_NAME: string; DEFAULT_LOGO_URL: string }>(real: T): T {
  const endereco = /ENDERECO_DO_PROJETO = "([^"]+)"/.exec(readFileSync("lib/branding.ts", "utf8"))![1]!;
  return {
    ...real,
    marcaEhADoProduto: (marca: { name: string; logoUrl: string | null }) =>
      // `resolverMarca` já entrega o logo padrão desta distribuição.
      (marca.logoUrl === null || marca.logoUrl === real.DEFAULT_LOGO_URL) && marca.name === real.DEFAULT_APP_NAME,
    enderecoDoPedidoDeEstrela: () => endereco,
  };
}
