/**
 * O QUE É ESTE E-MAIL QUE CHEGOU? Puro: recebe a mensagem já aberta e diz se é resposta de gente,
 * devolução do servidor ou nada que interesse à cadência.
 *
 * O caro é errar para o lado de "respondeu": um aviso de férias pararia a sequência de quem nunca leu.
 * Por isso a resposta automática é descartada antes, pelos cabeçalhos que os servidores declaram
 * (RFC 3834) e, na falta deles, pelo assunto.
 */
import type { ParsedMail } from "mailparser";

export type MensagemRecebida =
  | { tipo: "resposta"; inscricao: string | null; de: string | null; trecho: string; pediuParaSair: boolean }
  | { tipo: "devolucao"; inscricao: string | null; para: string | null; codigo: string | null; enderecoNaoExiste: boolean }
  | { tipo: "ignorar"; motivo: "automatica" | "temporaria" };

const NOSSO_ID = /<?cad\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[0-9a-f]{16}@/i;
const ASSUNTO_AUTOMATICO =
  /^\s*((re|res|enc|fw|fwd):\s*)*(resposta autom[aá]tica|automatic reply|auto(matic)?[- ]?reply|autoresposta|out of office|fora do escrit[oó]rio|aus[eê]ncia tempor[aá]ria|respuesta autom[aá]tica)/i;
const PEDE_PARA_SAIR =
  /\b(descadastr\w*|unsubscribe|me\s+(tire|retire|remova)|(remover?|retirar?|tirar?|exclu(a|ir))\s+(o\s+)?(meu|minha|nosso|este|esse)?\s*(e-?mail|contato|endere[cç]o|cadastro)|n[aã]o\s+(me\s+)?(envi(e|em|ar)|mand(e|em|ar))\s+mais|par(e|em)\s+de\s+(me\s+)?(enviar|mandar))/i;

function cabecalho(m: ParsedMail, nome: string): string {
  const v = m.headers.get(nome);
  if (v == null) return "";
  if (typeof v === "string") return v.toLowerCase();
  if (Array.isArray(v)) return v.join(" ").toLowerCase();
  return typeof v === "object" && "value" in v ? String((v as { value: unknown }).value).toLowerCase() : String(v).toLowerCase();
}

function inscricaoEm(texto: string): string | null {
  return NOSSO_ID.exec(texto)?.[1]?.toLowerCase() ?? null;
}

/** Só o que a pessoa escreveu agora: corta a citação do nosso e-mail, que carrega o link "Descadastrar". */
export function semCitacao(texto: string): string {
  const linhas: string[] = [];
  for (const linha of texto.replace(/\r/g, "").split("\n")) {
    if (/^\s*>/.test(linha)) break;
    if (/^\s*(em|on|el)\s.{6,200}(escreveu|wrote|escribi[oó])\s*:?\s*$/i.test(linha)) break;
    if (/^\s*(-{2,}\s*(mensagem original|original message|forwarded message)|_{10,}|de:\s.+@|from:\s.+@)/i.test(linha)) break;
    linhas.push(linha);
  }
  // O Gmail quebra "Em <data>, Fulano <e-mail>" em duas linhas: a segunda é a que traz "escreveu:".
  const inteiro = linhas.join("\n");
  const corte = inteiro.search(/\n\s*(em|on|el)\s[^\n]{6,200}\n[^\n]{0,200}(escreveu|wrote|escribi[oó])\s*:/i);
  return (corte >= 0 ? inteiro.slice(0, corte) : inteiro).trim();
}

export function classificarMensagem(m: ParsedMail, bruto: string): MensagemRecebida {
  const tipoDoCorpo = `${cabecalho(m, "content-type")} ${/^content-type:[^\n]*(\n[ \t][^\n]*)*/im.exec(bruto)?.[0] ?? ""}`.toLowerCase();
  const de = m.from?.value[0]?.address?.toLowerCase() ?? null;
  const relatorio = tipoDoCorpo.includes("multipart/report") && tipoDoCorpo.includes("delivery-status");
  const doServidor = /^(mailer-daemon|postmaster)@/.test(de ?? "");

  if (relatorio || doServidor) {
    const anexos = m.attachments.map((a) => a.content.toString("utf8")).join("\n");
    const tudo = `${bruto}\n${anexos}\n${m.text ?? ""}`;
    const codigo = /^status:\s*([245]\.\d{1,3}\.\d{1,3})/im.exec(tudo)?.[1] ?? /\b(5\.\d{1,3}\.\d{1,3})\b/.exec(m.text ?? "")?.[1] ?? null;
    const acao = /^action:\s*(\w+)/im.exec(tudo)?.[1]?.toLowerCase() ?? null;
    // Atraso e recusa temporária: o servidor de saída ainda vai tentar.
    if (codigo?.startsWith("4") || codigo?.startsWith("2") || (acao && acao !== "failed")) return { tipo: "ignorar", motivo: "temporaria" };
    const para =
      /^(?:final|original)-recipient:\s*(?:rfc822|utf-8)?;?\s*<?([^\s<>;]+@[^\s<>;]+)>?/im.exec(tudo)?.[1] ??
      /^x-failed-recipients:\s*([^\s,]+@[^\s,]+)/im.exec(tudo)?.[1] ??
      null;
    return {
      tipo: "devolucao",
      inscricao: inscricaoEm(tudo),
      para: para?.toLowerCase() ?? null,
      codigo,
      // 5.1.x é endereço; 5.2.1 é caixa desativada. Recusa por política (5.7.x) ou caixa cheia não diz isso.
      enderecoNaoExiste: !!codigo && (codigo.startsWith("5.1.") || codigo === "5.2.1"),
    };
  }

  const autoSubmitted = cabecalho(m, "auto-submitted");
  if (
    (autoSubmitted && autoSubmitted !== "no") ||
    cabecalho(m, "x-autoreply") ||
    cabecalho(m, "x-autorespond") ||
    /auto_reply|bulk|junk|list/.test(cabecalho(m, "precedence")) ||
    ASSUNTO_AUTOMATICO.test(m.subject ?? "")
  )
    return { tipo: "ignorar", motivo: "automatica" };

  const referencias = [m.inReplyTo ?? "", ...(Array.isArray(m.references) ? m.references : [m.references ?? ""])].join(" ");
  const trecho = semCitacao(m.text ?? "").slice(0, 1500);
  return { tipo: "resposta", inscricao: inscricaoEm(referencias), de, trecho, pediuParaSair: PEDE_PARA_SAIR.test(trecho) };
}
