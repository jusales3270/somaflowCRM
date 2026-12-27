/**
 * SINAIS DE COMPRA: o que a web mostra, nos últimos 6 meses, de uma empresa da lista que está contratando,
 * ampliando, investindo ou se certificando. Uma busca (1 crédito da Serper) por empresa marcada.
 *
 * Sem IA: o resultado só vira sinal se citar a empresa pelo nome próprio e casar com uma das categorias.
 * Na dúvida fica de fora, porque o sinal vai para dentro de um e-mail. O que entra guarda o título e o
 * endereço da fonte, e a tela deixa descartar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { buscarNaWebPelaSerper, type ResultadoDaWeb } from "@/lib/prospecting/provedor-serper";

import { lerCredencial, precoDaUnidade } from "./credenciais";
import { centavosDosCreditos, registrarCusto } from "./custos";
import { palavrasDaEmpresa } from "./decisores";
import type { EmpresaB2b } from "./schema";
import type { TipoDeSinal } from "./sinal-do-negocio";

/** Empresas por pedido; a tela repete enquanto faltar. */
export const SINAIS_POR_PEDIDO = 20;
const POR_EMPRESA = 3;
const EM_PARALELO = 4;

export interface Sinal {
  id: string;
  company_id: string;
  tipo: TipoDeSinal;
  titulo: string;
  url: string;
  created_at: Date;
}

const semAcento = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const palavras = (t: string) => ` ${semAcento(t).replace(/[^a-z0-9]+/g, " ").trim()} `;

/** Notícia ruim não é gancho de venda, e "Trabalhe conosco" existe com ou sem vaga aberta. */
const NAO_SERVE =
  /\b(demissao|demissoes|demite|demitiu|demitidos|falencia|recuperacao judicial|fecha as portas|fechamento|encerra|greve|acidente|morre|morte|incendio|multa|multada|condenada|trabalhe conosco|banco de talentos|banco de curriculos)\b/;
const CATEGORIAS: ReadonlyArray<[TipoDeSinal, RegExp]> = [
  ["investimento", /\b(investe|investiu|investira|vai investir|investimento de|investimentos de|anuncia investimento)\b/],
  ["expansao", /\b(amplia|ampliou|ampliara|ampliacao|expande|expandiu|expansao|inaugura|inaugurou|inauguracao|nova fabrica|nova unidade|nova planta|novo galpao)\b/],
  ["certificacao", /\b(certificacao|certificada|certificado iso|conquista iso|iso 9001|iso 14001|iso 13485|iso 45001|iatf 16949)\b/],
  ["contratacao", /\b(vaga|vagas|contrata|contratando|esta contratando|oportunidade de emprego)\b/],
];

export function tipoDoSinal(titulo: string, trecho: string): TipoDeSinal | null {
  if (NAO_SERVE.test(palavras(`${titulo} ${trecho}`))) return null;
  // Pelo TÍTULO: o trecho mistura outras notícias da página.
  return CATEGORIAS.find(([, regra]) => regra.test(palavras(titulo)))?.[0] ?? null;
}

type Nomes = Pick<EmpresaB2b, "razao_social" | "nome_fantasia" | "cidade">;

/** Fala desta empresa? Duas palavras próprias do nome bastam; com uma só, a cidade tem de aparecer junto. */
export function citaAEmpresa(empresa: Nomes, r: ResultadoDaWeb): boolean {
  const proprias = palavrasDaEmpresa(empresa);
  if (!proprias.length) return false;
  const texto = palavras(`${r.titulo} ${r.trecho}`);
  const tem = (p: string) => texto.includes(` ${p} `);
  if (!tem(proprias[0]!)) return false;
  if (proprias.slice(1).some(tem)) return true;
  return !!empresa.cidade && texto.includes(palavras(empresa.cidade));
}

export function sinaisDosResultados(empresa: Nomes, resultados: readonly ResultadoDaWeb[]) {
  const achados = new Map<TipoDeSinal, { tipo: TipoDeSinal; titulo: string; url: string }>();
  for (const r of resultados) {
    if (!/^https?:\/\//i.test(r.url) || !citaAEmpresa(empresa, r)) continue;
    const tipo = tipoDoSinal(r.titulo, r.trecho);
    if (tipo && !achados.has(tipo)) achados.set(tipo, { tipo, titulo: r.titulo.slice(0, 300), url: r.url.slice(0, 2000) });
  }
  return [...achados.values()].slice(0, POR_EMPRESA);
}

export function consultaDaEmpresa(e: Nomes): string {
  const nome = (e.nome_fantasia || e.razao_social).replace(/["\s]+/g, " ").replace(/\b(ltda|s\/?a|eireli|epp|me)\b\.?/gi, "").trim();
  return `"${nome}" ${e.cidade ?? ""} (vaga OR contrata OR amplia OR expansão OR inaugura OR investimento OR certificação)`.replace(/\s+/g, " ");
}

/** Um lote das empresas marcadas ainda sem busca. Falha do provedor sobe, e o que já foi achado fica. */
export async function buscarSinais(db: pg.Pool, admin: SupabaseClient, org: string, searchId: string) {
  const chave = await lerCredencial(db, admin, org, "serper");
  const preco = await precoDaUnidade(db, org, "serper");
  const { rows } = await db.query<{ id: string; data: EmpresaB2b }>(
    `select id,data from prospecting_b2b_companies
      where organization_id=$1 and search_id=$2 and selected and sinais_buscados_em is null
      order by capital_social desc nulls last,id limit $3`,
    [org, searchId, SINAIS_POR_PEDIDO],
  );
  let buscadas = 0;
  let sinais = 0;
  let erro: unknown = null;
  const fila = [...rows];
  await Promise.all(
    Array.from({ length: EM_PARALELO }, async () => {
      for (let e = fila.shift(); e && !erro; e = fila.shift()) {
        try {
          const resultados = await buscarNaWebPelaSerper(chave, consultaDaEmpresa(e.data));
          await registrarCusto(db, org, {
            provider: "serper",
            operacao: "sinais",
            unidades: 1,
            custoBrlCents: centavosDosCreditos(1, preco),
            referenciaId: searchId,
          });
          const achados = sinaisDosResultados(e.data, resultados);
          if (achados.length)
            await db.query(
              `insert into prospecting_b2b_signals(organization_id,company_id,tipo,titulo,url)
               select $1,$2,s->>'tipo',s->>'titulo',s->>'url' from jsonb_array_elements($3::jsonb) s
               on conflict (company_id,url) do nothing`,
              [org, e.id, JSON.stringify(achados)],
            );
          await db.query("update prospecting_b2b_companies set sinais_buscados_em=now() where organization_id=$1 and id=$2", [org, e.id]);
          buscadas += 1;
          sinais += achados.length;
        } catch (falha) {
          erro ??= falha;
        }
      }
    }),
  );
  if (erro && buscadas === 0) throw erro;
  const { rows: resto } = await db.query<{ n: number }>(
    "select count(*)::int as n from prospecting_b2b_companies where organization_id=$1 and search_id=$2 and selected and sinais_buscados_em is null",
    [org, searchId],
  );
  return { buscadas, sinais, faltam: resto[0]?.n ?? 0 };
}

/** Do mais forte para o mais fraco: o primeiro de cada empresa é o que vai para o e-mail. */
export async function listarSinais(db: pg.Pool | pg.PoolClient, org: string, searchId: string): Promise<Sinal[]> {
  const { rows } = await db.query<Sinal>(
    `select s.id,s.company_id,s.tipo,s.titulo,s.url,s.created_at from prospecting_b2b_signals s
       join prospecting_b2b_companies c on c.id=s.company_id and c.organization_id=s.organization_id
      where s.organization_id=$1 and c.search_id=$2 order by array_position(array['investimento','expansao','certificacao','contratacao'],s.tipo),s.id`,
    [org, searchId],
  );
  return rows;
}

export async function descartarSinal(db: pg.Pool, org: string, id: string): Promise<void> {
  await db.query("delete from prospecting_b2b_signals where organization_id=$1 and id=$2", [org, id]);
}
