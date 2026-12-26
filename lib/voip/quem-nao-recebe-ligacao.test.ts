import { describe, expect, it } from "vitest";

import { hashDoEndereco } from "@/lib/campanhas/exclusoes";

import { motivoParaRecusarLigacao } from "./quem-nao-recebe-ligacao";

type Linha = Record<string, unknown>;
const ORG = "org-a";

/** Aplica `eq` e `in` como o banco aplica: a organização e o número é que decidem. */
function banco(tabelas: Record<string, Linha[]>, falhaEm?: string) {
  return {
    from: (tabela: string) => {
      let linhas = tabelas[tabela] ?? [];
      const q = {
        select: () => q,
        limit: () => q,
        eq: (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q),
        in: (c: string, v: unknown[]) => ((linhas = linhas.filter((l) => v.includes(l[c]))), q),
        then: (ok: (r: unknown) => unknown) =>
          Promise.resolve(
            falhaEm === tabela ? { data: null, error: { message: "fora do ar" } } : { data: linhas, error: null },
          ).then(ok),
      };
      return q;
    },
  } as never;
}

const contato = (extra: Linha): Linha => ({
  id: "c1",
  organization_id: ORG,
  phone_number: "+5515991234567",
  is_blocked: false,
  is_personal: false,
  is_anonymized: false,
  ...extra,
});
const alvo = { numero: "+5515991234567", contatoId: null };

describe("motivoParaRecusarLigacao", () => {
  it("contato livre e número desconhecido podem receber", async () => {
    expect(await motivoParaRecusarLigacao(banco({ contacts: [contato({})] }), ORG, alvo)).toBeNull();
    expect(await motivoParaRecusarLigacao(banco({}), ORG, alvo)).toBeNull();
  });

  it("quem pediu para parar é achado só pelo número, com ou sem o nono dígito, o + e o 55", async () => {
    const db = banco({ contacts: [contato({ is_blocked: true })] });
    for (const numero of ["+5515991234567", "5515991234567", "+551591234567", "15991234567"]) {
      expect(await motivoParaRecusarLigacao(db, ORG, { numero, contatoId: null })).toBe("bloqueado");
    }
  });

  it("o contato indicado vale mesmo quando o número discado é outro", async () => {
    const db = banco({ contacts: [contato({ is_blocked: true })] });
    expect(await motivoParaRecusarLigacao(db, ORG, { numero: "+5511988887777", contatoId: "c1" })).toBe("bloqueado");
  });

  it("pessoal, anonimizado e número na lista de exclusão também recusam", async () => {
    expect(await motivoParaRecusarLigacao(banco({ contacts: [contato({ is_personal: true })] }), ORG, alvo)).toBe("pessoal");
    expect(await motivoParaRecusarLigacao(banco({ contacts: [contato({ is_anonymized: true })] }), ORG, alvo)).toBe("anonimizado");
    const excluidos = [{ id: "x", organization_id: ORG, recipient_address_hash: hashDoEndereco(alvo.numero) }];
    expect(await motivoParaRecusarLigacao(banco({ campaign_suppressions: excluidos }), ORG, alvo)).toBe("excluido");
  });

  it("o bloqueio de outra organização não vaza para esta", async () => {
    const db = banco({ contacts: [contato({ is_blocked: true, organization_id: "org-b" })] });
    expect(await motivoParaRecusarLigacao(db, ORG, alvo)).toBeNull();
  });

  it.each(["contacts", "campaign_suppressions"])("falha ao ler %s lança: não saber não é licença para ligar", async (tabela) => {
    await expect(motivoParaRecusarLigacao(banco({}, tabela), ORG, alvo)).rejects.toThrow("fora do ar");
  });
});
