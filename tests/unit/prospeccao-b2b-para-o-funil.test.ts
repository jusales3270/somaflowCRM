import { describe, expect, it } from "vitest";

import { negocioDaEmpresa, separar, type FontesDoFunil } from "@/lib/prospecting/b2b/para-o-funil";
import type { EmpresaB2b } from "@/lib/prospecting/b2b/schema";

const empresa = (extra: Partial<EmpresaB2b> = {}, cnpj = "12345678000195") => ({
  id: `id-${cnpj}`,
  cnpj,
  selected: true,
  score: null,
  score_band: null,
  sinais_buscados: false,
  data: {
    cnpj,
    razao_social: "METAL FORTE LTDA",
    nome_fantasia: "Metal Forte",
    cnae_principal: "2512800",
    cnae_principal_descricao: "Fabricação de esquadrias de metal",
    cnaes_secundarios: [],
    porte_id: 5,
    porte: "Demais",
    capital_social: 1_000_000,
    simples_optante: false,
    natureza_juridica: null,
    uf: "SP",
    municipio_ibge: 3507001,
    cidade: "Boituva",
    aberta_em: null,
    situacao: "Ativa",
    telefones: [{ numero: "1532631234", tipo: "fixo" as const }],
    emails: ["contato@metalforte.com.br"],
    dominio: "metalforte.com.br",
    ...extra,
  },
});
const decisor = (extra: object = {}) => ({
  id: "d1",
  nome: "Carlos Souza",
  cargo: "Diretor industrial",
  email: "carlos@metalforte.com.br",
  email_status: "valid",
  telefone: null as string | null,
  expires_at: new Date("2027-06-01T00:00:00Z"),
  ...extra,
});
const nada: FontesDoFunil = { noFunil: new Set(), contatos: new Set(), naoContatar: new Set() };

describe("empresa da lista → negócio do CRM", () => {
  it("o decisor é o contato; sem celular dele, vale o telefone geral, e o negócio diz isso", () => {
    const n = negocioDaEmpresa(empresa(), [decisor()]);
    expect(n.titulo).toBe("Metal Forte");
    expect(n.contato).toMatchObject({ nome: "Carlos Souza", telefone: "+551532631234", email: "carlos@metalforte.com.br" });
    expect(n.contato.decisor).toEqual({ id: "d1", cargo: "Diretor industrial", guardar_ate: "2027-06-01T00:00:00.000Z" });
    expect(n.descricao).toContain("Falar com: Diretor industrial (telefone geral da empresa)");
    expect(n.etiquetas).toEqual(["prospecção B2B"]);
  });

  it("dado pessoal do decisor não vai para o título nem para a descrição do negócio", () => {
    const n = negocioDaEmpresa(empresa(), [decisor({ telefone: "+5515991234567" })]);
    expect(n.contato.telefone).toBe("+5515991234567");
    expect(`${n.titulo}\n${n.descricao}`).not.toMatch(/Carlos|carlos@|99123/);
  });

  it("entre dois decisores, fica o que tem celular", () => {
    const n = negocioDaEmpresa(empresa(), [decisor(), decisor({ id: "d2", nome: "Ana Lima", telefone: "15 98888-7777" })]);
    expect(n.contato).toMatchObject({ nome: "Ana Lima", telefone: "+5515988887777" });
  });

  it("e-mail reprovado na verificação dá lugar ao da empresa", () => {
    expect(negocioDaEmpresa(empresa(), [decisor({ email_status: "invalid" })]).contato.email).toBe("contato@metalforte.com.br");
  });

  it("sem decisor, a empresa é o contato, com etiqueta e sem prazo de pessoa", () => {
    const n = negocioDaEmpresa(empresa(), []);
    expect(n.contato).toMatchObject({ nome: "Metal Forte", decisor: null });
    expect(n.etiquetas).toContain("sem decisor");
  });
});

describe("quem fica de fora", () => {
  const um = negocioDaEmpresa(empresa(), [decisor()]);
  const motivo = (fontes: Partial<FontesDoFunil>, n = um) => separar([n], { ...nada, ...fontes }).fora[0]?.motivo;

  it("empresa nova entra", () => {
    expect(separar([um], nada)).toEqual({ entram: [um], fora: [] });
  });

  it("quem pediu para sair vem antes de 'já é contato', e vale por qualquer número ou e-mail da empresa", () => {
    const tel = new Set(["+551532631234"]);
    expect(motivo({ naoContatar: tel, contatos: tel })).toBe("nao_contatar");
    const comCelular = negocioDaEmpresa(empresa(), [decisor({ telefone: "+5515991234567" })]);
    expect(motivo({ naoContatar: tel }, comCelular)).toBe("nao_contatar");
    expect(motivo({ naoContatar: new Set(["contato@metalforte.com.br"]) })).toBe("nao_contatar");
  });

  it("celular é achado com ou sem o nono dígito", () => {
    const n = negocioDaEmpresa(empresa(), [decisor({ telefone: "+5515991234567" })]);
    expect(motivo({ contatos: new Set(["+551591234567"]) }, n)).toBe("ja_e_contato");
  });

  it("já no funil, já é contato pelo e-mail, sem telefone nem e-mail", () => {
    expect(motivo({ noFunil: new Set(["12345678000195"]) })).toBe("ja_no_funil");
    expect(motivo({ contatos: new Set(["carlos@metalforte.com.br"]) })).toBe("ja_e_contato");
    expect(motivo({}, negocioDaEmpresa(empresa({ telefones: [], emails: [] }), []))).toBe("sem_contato");
  });

  it("duas empresas com o mesmo telefone: só a primeira entra", () => {
    const outra = negocioDaEmpresa(empresa({ nome_fantasia: "Filial" }, "98765432000198"), []);
    const r = separar([um, outra], nada);
    expect(r.entram).toEqual([um]);
    expect(r.fora).toEqual([{ empresa: "Filial", cnpj: "98765432000198", motivo: "repetido" }]);
  });

  it("sem telefone, o e-mail basta para entrar", () => {
    const r = separar([negocioDaEmpresa(empresa({ telefones: [] }), [])], nada);
    expect(r.entram[0]?.etiquetas).toContain("sem telefone");
  });
});
