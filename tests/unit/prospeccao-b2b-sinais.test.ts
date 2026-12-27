import { describe, expect, it } from "vitest";

import { renderizarComLead } from "@/lib/cadencias/renderizar";
import { porCem } from "@/lib/prospecting/b2b/por-cem";
import { FRASE_DO_SINAL, sinalParaOEmail } from "@/lib/prospecting/b2b/sinal-do-negocio";
import { citaAEmpresa, consultaDaEmpresa, sinaisDosResultados, tipoDoSinal } from "@/lib/prospecting/b2b/sinais";

const empresa = { razao_social: "WETZEL S/A", nome_fantasia: "Wetzel", cidade: "Joinville" };
const r = (titulo: string, trecho = "", url = "https://exemplo.test/n") => ({ titulo, trecho, url });

describe("sinais de compra", () => {
  it.each([
    ["Wetzel investe R$ 30 milhões em Joinville", "investimento"],
    ["Wetzel inaugura nova unidade", "expansao"],
    ["Wetzel conquista ISO 9001", "certificacao"],
    ["Vaga de operador CNC na Wetzel", "contratacao"],
    ["Wetzel completa 90 anos", null],
    ["Wetzel anuncia demissão de 50 e vaga", null],
    ["Trabalhe conosco - Wetzel vagas", null],
  ])("%s → %s", (titulo, tipo) => expect(tipoDoSinal(titulo, "")).toBe(tipo));

  it("com uma só palavra própria, exige a cidade: outra empresa de mesmo nome fica de fora", () => {
    expect(citaAEmpresa(empresa, r("Wetzel amplia fábrica", "Joinville, SC"))).toBe(true);
    expect(citaAEmpresa(empresa, r("Construtora Wetzel inaugura prédio", "Curitiba"))).toBe(false);
    expect(citaAEmpresa({ razao_social: "ZAMAK RUDOLPH LTDA", nome_fantasia: null, cidade: null }, r("Zamak Rudolph contrata"))).toBe(true);
    expect(citaAEmpresa({ razao_social: "INDUSTRIA METALURGICA LTDA", nome_fantasia: null, cidade: "Itu" }, r("Indústria em Itu"))).toBe(false);
  });

  it("um por tipo, e endereço que não é web não entra", () => {
    const achados = sinaisDosResultados(empresa, [
      r("Wetzel amplia fábrica em Joinville"),
      r("Wetzel expande em Joinville", "", "https://outro.test"),
      r("Vaga Wetzel Joinville", "", "javascript:alert(1)"),
    ]);
    expect(achados).toEqual([{ tipo: "expansao", titulo: "Wetzel amplia fábrica em Joinville", url: "https://exemplo.test/n" }]);
  });

  it("a consulta tira o tipo societário e as aspas do nome", () => {
    expect(consultaDaEmpresa({ razao_social: 'METAL "X" LTDA', nome_fantasia: null, cidade: "Itu" })).toMatch(/^"METAL X" Itu \(/);
  });

  it("no e-mail: vale 90 dias, só em negócio da lista", () => {
    const agora = new Date("2027-01-10T00:00:00Z");
    const negocio = (achado_em: string, source = "prospeccao_b2b") => ({ title: "Wetzel", source, source_metadata: { sinal: { tipo: "expansao", achado_em } } });
    expect(sinalParaOEmail(negocio("2026-12-20T00:00:00Z"), agora)).toEqual({ empresa: "Wetzel", sinal: FRASE_DO_SINAL.expansao });
    expect(sinalParaOEmail(negocio("2026-09-01T00:00:00Z"), agora)).toEqual({ empresa: "Wetzel", sinal: null });
    expect(sinalParaOEmail(negocio("2026-12-20T00:00:00Z", "manual"), agora)).toEqual({ empresa: null, sinal: null });
    expect(sinalParaOEmail(null, agora)).toEqual({ empresa: null, sinal: null });
  });

  it("texto reserva entra só quando falta o dado", () => {
    const dados = { nomeDoContato: "Ana", nomeDoVendedor: null, segmento: "" };
    const texto = "Oi {{primeiro_nome}}, {{sinal|trabalho com indústrias da região}}.";
    expect(renderizarComLead(texto, { ...dados, sinal: "vi a notícia" })).toBe("Oi Ana, vi a notícia.");
    expect(renderizarComLead(texto, dados)).toBe("Oi Ana, trabalho com indústrias da região.");
    expect(renderizarComLead("{{sinal}}", dados)).toBe("{{sinal}}");
  });

  it("por 100 só com amostra", () => {
    expect(porCem(3, 40)).toBe(7.5);
    expect(porCem(3, 19)).toBeNull();
  });
});
