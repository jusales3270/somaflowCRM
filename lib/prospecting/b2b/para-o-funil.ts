/**
 * DA LISTA POR CNPJ PARA O FUNIL: quem vira negócio, com que contato, e quem fica de fora.
 *
 * Cada empresa MARCADA vira um negócio com o decisor como contato. Sem decisor, o contato é a
 * própria empresa, e o negócio sai etiquetado. Aqui só se decide; quem escreve é
 * `app/api/v1/prospecting/b2b/_levar-para-o-funil.ts`, pelo mesmo caminho do negócio criado à mão.
 *
 * O TÍTULO E A DESCRIÇÃO DO NEGÓCIO SÓ LEVAM DADO DA EMPRESA (e o cargo a procurar). Nome, e-mail e
 * celular do decisor ficam no contato, que é onde a anonimização e o prazo de guarda alcançam.
 */
import type pg from "pg";

import { hashDoEndereco } from "@/lib/campanhas/exclusoes";
import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { normalizeProspectPhone } from "@/lib/prospecting/schema";
import { telefonesSuprimidos } from "@/lib/prospecting/store";

import { listarContatos, type ContatoB2b } from "./decisores";
import type { EmpresaB2b, MotivoForaDoFunil } from "./schema";
import { listarSinais, type Sinal } from "./sinais";
import { listarEmpresas } from "./store";

/** `source` do contato e do negócio; com o CNPJ em `external_id`, a mesma empresa não entra duas vezes. */
export const ORIGEM_B2B = "prospeccao_b2b";

type LinhaDaEmpresa = Awaited<ReturnType<typeof listarEmpresas>>[number];
type Decisor = Pick<ContatoB2b, "id" | "nome" | "cargo" | "email" | "email_status" | "telefone" | "expires_at">;

export interface NegocioDaLista {
  empresa_id: string;
  cnpj: string;
  titulo: string;
  descricao: string;
  etiquetas: string[];
  contato: {
    nome: string;
    telefone: string | null;
    email: string | null;
    cidade: string | null;
    uf: string | null;
    decisor: { id: string; cargo: string | null; guardar_ate: string } | null;
  };
  /** O sinal de compra que ficou na lista, para a variável `{{sinal}}` da cadência. */
  sinal: { tipo: Sinal["tipo"]; titulo: string; url: string; achado_em: string } | null;
  /** Todos os números e e-mails da empresa e do decisor: um pedido para parar em qualquer um vale. */
  todos: { telefones: string[]; emails: string[] };
}

export interface ForaDoFunil {
  empresa: string;
  cnpj: string;
  motivo: MotivoForaDoFunil;
}

const email = (e: string | null | undefined): string | null => {
  const limpo = (e ?? "").trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(limpo) ? limpo : null;
};
const unicos = <T,>(lista: Array<T | null>): T[] => [...new Set(lista.filter((x): x is T => x !== null))];

/** O decisor do negócio: o primeiro com celular; senão, o primeiro achado (a ordem é a do cargo pedido). */
export function decisorDoNegocio<T extends Pick<Decisor, "telefone">>(decisores: readonly T[]): T | null {
  return decisores.find((d) => normalizeProspectPhone(d.telefone ?? "")) ?? decisores[0] ?? null;
}

export function negocioDaEmpresa(linha: LinhaDaEmpresa, decisores: readonly Decisor[], sinal?: Sinal): NegocioDaLista {
  const e: EmpresaB2b = linha.data;
  const titulo = (e.nome_fantasia || e.razao_social).trim().slice(0, 200);
  const decisor = decisorDoNegocio(decisores);
  const daEmpresa = unicos((e.telefones ?? []).map((t) => normalizeProspectPhone(t.numero)));
  const doDecisor = decisor ? normalizeProspectPhone(decisor.telefone ?? "") : null;
  const emailsDaEmpresa = unicos((e.emails ?? []).map(email));
  // E-mail que a verificação reprovou não entra: ele só volta e queima o domínio de quem envia.
  const emailDoDecisor = decisor && decisor.email_status !== "invalid" ? email(decisor.email) : null;
  const telefone = doDecisor ?? daEmpresa[0] ?? null;
  const cnpj = linha.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  return {
    empresa_id: linha.id,
    cnpj: linha.cnpj,
    titulo,
    descricao: [
      `CNPJ ${cnpj} (${e.razao_social})`,
      e.cnae_principal_descricao,
      [e.porte && `Porte: ${e.porte}`, e.cidade && `${e.cidade}/${e.uf ?? ""}`].filter(Boolean).join(" · "),
      decisor && `Falar com: ${decisor.cargo ?? "quem decide"}${doDecisor ? "" : " (telefone geral da empresa)"}`,
      e.dominio && `Site: ${e.dominio}`,
      sinal && `Sinal de compra: ${sinal.titulo} (${sinal.url})`,
    ]
      .filter(Boolean)
      .join("\n"),
    etiquetas: [
      "prospecção B2B",
      ...(decisor ? [] : ["sem decisor"]),
      ...(telefone ? [] : ["sem telefone"]),
      ...(linha.score_band === "alta" ? ["nota alta"] : []),
    ],
    contato: {
      nome: decisor?.nome ?? titulo,
      telefone,
      email: emailDoDecisor ?? emailsDaEmpresa[0] ?? null,
      cidade: e.cidade,
      uf: e.uf,
      decisor: decisor
        ? { id: decisor.id, cargo: decisor.cargo, guardar_ate: new Date(decisor.expires_at).toISOString() }
        : null,
    },
    sinal: sinal
      ? { tipo: sinal.tipo, titulo: sinal.titulo, url: sinal.url, achado_em: new Date(sinal.created_at).toISOString() }
      : null,
    todos: {
      telefones: unicos([...daEmpresa, ...decisores.map((d) => normalizeProspectPhone(d.telefone ?? ""))]),
      emails: unicos([...emailsDaEmpresa, ...decisores.map((d) => email(d.email))]),
    },
  };
}

/** O que o banco já sabe. Telefones com e sem o nono dígito; e-mails em minúsculas. */
export interface FontesDoFunil {
  noFunil: ReadonlySet<string>;
  contatos: ReadonlySet<string>;
  naoContatar: ReadonlySet<string>;
}

/** Pura: a mesma conta na conferência (que não escreve) e na hora de levar. */
export function separar(
  negocios: readonly NegocioDaLista[],
  fontes: FontesDoFunil,
): { entram: NegocioDaLista[]; fora: ForaDoFunil[] } {
  const entram: NegocioDaLista[] = [];
  const fora: ForaDoFunil[] = [];
  const vistos = new Set<string>();
  const conhecido = (conjunto: ReadonlySet<string>, telefones: readonly string[], emails: readonly string[]) =>
    telefones.some((t) => phoneLookupVariants(t).some((v) => conjunto.has(v))) || emails.some((e) => conjunto.has(e));

  for (const n of negocios) {
    const { telefone, email: e } = n.contato;
    const chaves = telefone ? phoneLookupVariants(telefone) : e ? [e] : [];
    let motivo: MotivoForaDoFunil | null = null;
    // Quem pediu para sair vem primeiro: ele não pode aparecer como "já é contato".
    if (conhecido(fontes.naoContatar, n.todos.telefones, n.todos.emails)) motivo = "nao_contatar";
    else if (fontes.noFunil.has(n.cnpj)) motivo = "ja_no_funil";
    else if (chaves.length === 0) motivo = "sem_contato";
    else if (conhecido(fontes.contatos, telefone ? [telefone] : [], e ? [e] : [])) motivo = "ja_e_contato";
    else if (chaves.some((c) => vistos.has(c))) motivo = "repetido";
    if (motivo) {
      fora.push({ empresa: n.titulo, cnpj: n.cnpj, motivo });
      continue;
    }
    for (const c of chaves) vistos.add(c);
    entram.push(n);
  }
  return { entram, fora };
}

/** Lê a lista e o que o banco sabe dela. Falha de leitura LANÇA: não saber quem pediu para sair não é licença. */
export async function conferirParaOFunil(db: pg.Pool | pg.PoolClient, org: string, searchId: string) {
  const [empresas, contatos, sinais] = await Promise.all([
    listarEmpresas(db, org, searchId),
    listarContatos(db, org, searchId),
    listarSinais(db, org, searchId),
  ]);
  // O primeiro de cada empresa, que é o mais forte.
  const sinalDa = new Map([...sinais].reverse().map((s) => [s.company_id, s]));
  const porEmpresa = new Map<string, ContatoB2b[]>();
  for (const c of contatos) porEmpresa.set(c.company_id, [...(porEmpresa.get(c.company_id) ?? []), c]);
  const negocios = empresas.filter((e) => e.selected).map((e) => negocioDaEmpresa(e, porEmpresa.get(e.id) ?? [], sinalDa.get(e.id)));

  const telefones = unicos(negocios.flatMap((n) => n.todos.telefones));
  const variantes = unicos(telefones.flatMap((t) => phoneLookupVariants(t)));
  const emails = unicos(negocios.flatMap((n) => n.todos.emails));
  const [noFunil, fichas, excluidos, apagados, suprimidos] = await Promise.all([
    db.query<{ cnpj: string }>(
      "select external_id as cnpj from crm_leads where organization_id=$1 and source=$2 and external_id=any($3::text[])",
      [org, ORIGEM_B2B, negocios.map((n) => n.cnpj)],
    ),
    db.query<{ telefone: string | null; email: string | null; bloqueado: boolean }>(
      `select c.phone_number as telefone, c.email_normalized as email, (c.is_blocked or c.is_personal) as bloqueado
         from contacts c
        where c.organization_id=$1 and c.is_merged_into is null
          and (c.phone_number=any($2::text[]) or c.email_normalized=any($3::text[]))
       union all
       select cp.phone_number, null, (c.is_blocked or c.is_personal)
         from contact_phones cp
         join contacts c on c.id=cp.contact_id and c.organization_id=cp.organization_id
        where cp.organization_id=$1 and cp.phone_number=any($2::text[]) and c.is_merged_into is null`,
      [org, variantes, emails],
    ),
    db.query<{ hash: string }>(
      "select recipient_address_hash as hash from campaign_suppressions where organization_id=$1 and recipient_address_hash=any($2::text[])",
      [org, variantes.map(hashDoEndereco)],
    ),
    db.query<{ telefone: string }>(
      "select t.telefone from unnest($2::text[]) as t(telefone) where public.fn_titular_apagado_a_pedido($1,t.telefone,null)",
      [org, telefones],
    ),
    telefonesSuprimidos(db, org, variantes),
  ]);
  const hashes = new Set(excluidos.rows.map((r) => r.hash));
  const chavesDaFicha = (r: { telefone: string | null; email: string | null }) => unicos([r.telefone, r.email]);
  return separar(negocios, {
    noFunil: new Set(noFunil.rows.map((r) => r.cnpj)),
    contatos: new Set(fichas.rows.flatMap(chavesDaFicha)),
    naoContatar: new Set([
      ...fichas.rows.filter((r) => r.bloqueado).flatMap(chavesDaFicha),
      ...variantes.filter((v) => hashes.has(hashDoEndereco(v))),
      ...apagados.rows.map((r) => r.telefone),
      ...suprimidos,
    ]),
  });
}
