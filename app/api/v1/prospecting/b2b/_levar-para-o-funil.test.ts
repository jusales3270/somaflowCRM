import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type { NegocioDaLista } from "@/lib/prospecting/b2b/para-o-funil";

const h = vi.hoisted(() => ({ entram: [] as unknown[], criarNegocio: vi.fn() }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ createLeadHandler: h.criarNegocio }));
vi.mock("@/lib/prospecting/b2b/para-o-funil", () => ({
  ORIGEM_B2B: "prospeccao_b2b",
  conferirParaOFunil: async () => ({ entram: h.entram, fora: [] }),
}));

import { levarParaOFunil, POR_LOTE } from "./_levar-para-o-funil";

const negocio = (i: number, decisor = true): NegocioDaLista => ({
  empresa_id: `e${i}`,
  cnpj: String(10000000000000 + i),
  titulo: `Empresa ${i}`,
  descricao: "CNPJ",
  etiquetas: ["prospecção B2B"],
  contato: {
    nome: `Pessoa ${i}`,
    telefone: "+5515991234567",
    email: null,
    cidade: "Boituva",
    uf: "SP",
    decisor: decisor ? { id: `d${i}`, cargo: "Diretor", guardar_ate: "2027-06-01T00:00:00.000Z" } : null,
  },
  sinal: null,
  todos: { telefones: [], emails: [] },
});

/** Guarda o que foi inserido e apagado em `contacts`; funil e etapa existem, salvo `semFunil`. */
function banco(semFunil = false) {
  const contatos: Array<Record<string, unknown>> = [];
  const apagados: unknown[] = [];
  const admin = {
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => ((q.ultimo = [coluna, valor]), q),
        order: () => q,
        limit: () => q,
        ultimo: [] as unknown[],
        maybeSingle: async () => ({ data: semFunil ? null : { id: tabela }, error: null }),
        insert: (linha: Record<string, unknown>) => {
          contatos.push(linha);
          return { select: () => ({ single: async () => ({ data: { id: `c${contatos.length}` }, error: null }) }) };
        },
        delete: () => ({ eq: () => ({ eq: async (_c: string, id: unknown) => (apagados.push(id), { error: null }) }) }),
      };
      return q;
    },
  };
  return { admin: admin as never, contatos, apagados };
}
const ctx = { organization_id: "org", actor: { type: "user", id: "u1" }, requestId: "r1" } as never;
const levar = (b: ReturnType<typeof banco>) => levarParaOFunil({} as never, b.admin, ctx, "busca", "funil");

describe("levar a lista para o funil", () => {
  beforeEach(() => {
    h.criarNegocio.mockReset().mockResolvedValue({ id: "l1" });
    h.entram = [negocio(1)];
  });

  it("cria o contato com o prazo do decisor e o negócio com o CNPJ como chave", async () => {
    const b = banco();
    expect(await levar(b)).toEqual({ criados: 1, falhas: [], restam: 0 });
    expect(b.contatos[0]).toMatchObject({
      organization_id: "org",
      phone_type: "celular",
      source: "prospeccao_b2b",
      source_metadata: { b2b_contato_id: "d1", retencao_ate: "2027-06-01T00:00:00.000Z" },
    });
    expect(h.criarNegocio.mock.calls[0]![2]).toMatchObject({
      contact_id: "c1",
      source: "prospeccao_b2b",
      external_id: "10000000000001",
      via_planilha: true,
    });
  });

  it("empresa sem decisor não ganha prazo de pessoa", async () => {
    h.entram = [negocio(1, false)];
    const b = banco();
    await levar(b);
    expect(b.contatos[0]!.source_metadata).toEqual({ cnpj: "10000000000001" });
  });

  it("vai em lotes e diz quantas restam", async () => {
    h.entram = Array.from({ length: POR_LOTE + 7 }, (_, i) => negocio(i));
    expect(await levar(banco())).toMatchObject({ criados: POR_LOTE, restam: 7 });
  });

  it("negócio que não nasce devolve o contato e não para a lista", async () => {
    h.entram = [negocio(1), negocio(2)];
    h.criarNegocio.mockRejectedValueOnce(new Error("banco"));
    const b = banco();
    expect(await levar(b)).toEqual({ criados: 1, falhas: [{ empresa: "Empresa 1", cnpj: "10000000000001" }], restam: 0 });
    expect(b.apagados).toEqual(["c1"]);
  });

  it("funil que exige campo para na primeira, com o motivo, sem deixar contato órfão", async () => {
    h.entram = [negocio(1), negocio(2)];
    h.criarNegocio.mockRejectedValue(new ApiError(422, "campos", undefined, "r1", "Preencha o campo X"));
    const b = banco();
    await expect(levar(b)).rejects.toMatchObject({ message: "Preencha o campo X", status: 422 });
    expect(b.contatos).toHaveLength(1);
    expect(b.apagados).toEqual(["c1"]);
  });

  it("funil de outra organização é 404, e nada é escrito", async () => {
    const b = banco(true);
    await expect(levar(b)).rejects.toMatchObject({ status: 404 });
    expect(b.contatos).toHaveLength(0);
  });
});
