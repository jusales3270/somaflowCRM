import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";

import { idDaMensagem } from "./caixa";
import { classificarMensagem, semCitacao } from "./mensagem-recebida";

const INSCRICAO = "0b6f1f3a-1111-4000-8000-0123456789ab";
const NOSSO = idDaMensagem(INSCRICAO, "email-1", "contato@prospeccao.test");
const classificar = async (linhas: string[]) => {
  const bruto = linhas.join("\r\n");
  return classificarMensagem(await simpleParser(bruto), bruto);
};
const resposta = (corpo: string, cabecalhos: string[] = [`In-Reply-To: ${NOSSO}`]) =>
  classificar(["From: Carlos <Carlos@Metalforte.test>", "To: contato@prospeccao.test", "Subject: Re: Oi", ...cabecalhos, "Content-Type: text/plain; charset=utf-8", "", corpo]);
const devolucao = (status: string, acao = "failed") =>
  classificar([
    "From: MAILER-DAEMON@mx.test",
    "Subject: Undelivered Mail Returned to Sender",
    'Content-Type: multipart/report; report-type=delivery-status; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "Nao foi possivel entregar.",
    "--b",
    "Content-Type: message/delivery-status",
    "",
    "Reporting-MTA: dns; mx.test",
    "",
    "Final-Recipient: rfc822; Ninguem@Metalforte.test",
    `Action: ${acao}`,
    ["Status:", status].join(" "),
    "",
    "--b",
    "Content-Type: message/rfc822",
    "",
    `Message-ID: ${NOSSO}`,
    "Subject: Oi",
    "",
    "corpo",
    "--b--",
    "",
  ]);

describe("o que é o e-mail que chegou", () => {
  it("resposta de gente: acha a inscrição pelo nosso Message-ID e corta a citação", async () => {
    const r = await resposta("Pode ligar amanhã.\r\n\r\nEm seg., 4 de jan. de 2027 às 10:00, SomaVerso <contato@prospeccao.test>\r\nescreveu:\r\n> Oi\r\n> Descadastrar");
    expect(r).toEqual({ tipo: "resposta", inscricao: INSCRICAO, de: "carlos@metalforte.test", trecho: "Pode ligar amanhã.", pediuParaSair: false });
  });

  it("acha também só pelo References, e sem nenhum dos dois devolve o remetente", async () => {
    expect(await resposta("ok", [`References: <x@y.test> ${NOSSO}`])).toMatchObject({ inscricao: INSCRICAO });
    expect(await resposta("ok", [])).toMatchObject({ tipo: "resposta", inscricao: null, de: "carlos@metalforte.test" });
  });

  it.each(["Me tire da lista", "Favor remover meu e-mail", "Não envie mais", "unsubscribe", "Pare de me enviar isso"])(
    "pedido para sair: %s",
    async (texto) => expect(await resposta(texto)).toMatchObject({ pediuParaSair: true }),
  );
  it.each(["Tenho interesse, pode enviar mais detalhes?", "Vamos retirar a peça amanhã", "Não envie a proposta ainda, vamos conversar antes"])(
    "não é pedido para sair: %s",
    async (texto) => expect(await resposta(texto)).toMatchObject({ pediuParaSair: false }),
  );

  it("o link 'Descadastrar' do NOSSO e-mail, citado na resposta, não vira pedido para sair", () => {
    expect(semCitacao("Obrigado\n\n-----Mensagem original-----\nNão quer mais receber? Descadastrar")).toBe("Obrigado");
  });

  it.each([["Auto-Submitted: auto-replied"], ["X-Autoreply: yes"], ["Precedence: bulk"]])("resposta automática não para ninguém (%s)", async (c) => {
    expect(await resposta("Estou de férias", [`In-Reply-To: ${NOSSO}`, c])).toEqual({ tipo: "ignorar", motivo: "automatica" });
  });
  it("resposta automática só pelo assunto", async () => {
    expect(await classificar(["From: a@b.test", "Subject: Resposta automática: férias", `In-Reply-To: ${NOSSO}`, "", "x"])).toMatchObject({ tipo: "ignorar" });
  });

  it("devolução definitiva: endereço que não existe", async () => {
    expect(await devolucao("5.1.1")).toEqual({ tipo: "devolucao", inscricao: INSCRICAO, para: "ninguem@metalforte.test", codigo: "5.1.1", enderecoNaoExiste: true });
  });
  it("recusa por política para a sequência mas não condena o endereço", async () => {
    expect(await devolucao("5.7.1")).toMatchObject({ tipo: "devolucao", enderecoNaoExiste: false });
  });
  it.each([["4.2.2", "failed"], ["4.4.1", "delayed"]])("devolução temporária é ignorada (%s %s)", async (codigo, acao) => {
    expect(await devolucao(codigo, acao)).toEqual({ tipo: "ignorar", motivo: "temporaria" });
  });
});
