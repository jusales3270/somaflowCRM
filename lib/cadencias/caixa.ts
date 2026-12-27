/**
 * A CAIXA DA PROSPECÇÃO: uma por organização, que ENVIA as cadências (SMTP) e é LIDA (IMAP) para
 * achar respostas e devoluções.
 *
 * Separada do e-mail do sistema de propósito: convite e troca de senha não podem depender da reputação
 * de quem manda e-mail frio. Sem caixa, a cadência continua saindo pelo transporte da instalação, e aí
 * não há como saber quem respondeu.
 *
 * O servidor é digitado por quem administra a EMPRESA, não o servidor: o host é resolvido e recusado se
 * cair em rede interna, e a conexão vai para o endereço conferido (o certificado continua sendo o do nome).
 */
import { createHash } from "node:crypto";

import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { z } from "zod";

import { resolverDestinosPublicos } from "@/lib/automation/outbound-ip";
import { remetenteComNome } from "@/lib/email/remetente";
import type { EmailDeliveryError, EmailSendResult } from "@/lib/email/roteador";
import { classificarErroDeSmtp } from "@/lib/email/smtp";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

type Admin = ReturnType<typeof createAdminClient>;

const TEMPO_MS = 20_000;
/** Só portas de e-mail com cifra: a tela não vira um jeito de bater em porta qualquer. */
const PORTAS_SMTP = [465, 587, 2525] as const;
const PORTAS_IMAP = [993, 143] as const;
const servidor = z.string().trim().toLowerCase().regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/);

export const caixaSchema = z
  .object({
    endereco: z.string().trim().toLowerCase().email().max(254),
    nome_remetente: z.string().trim().max(80).regex(/^[^\r\n<>"]*$/).default(""),
    smtp_host: servidor,
    smtp_port: z.number().int().refine((p) => (PORTAS_SMTP as readonly number[]).includes(p)),
    imap_host: servidor,
    imap_port: z.number().int().refine((p) => (PORTAS_IMAP as readonly number[]).includes(p)),
    usuario: z.string().trim().min(1).max(254),
    /** Em branco mantém a senha já salva. */
    senha: z.string().max(500).default(""),
  })
  .strict();
export type EntradaDaCaixa = z.infer<typeof caixaSchema>;

export interface Caixa extends EntradaDaCaixa {
  organization_id: string;
  uid_validity: number | null;
  ultimo_uid: number;
}

export interface EstadoDaCaixa extends Omit<EntradaDaCaixa, "senha"> {
  lida_em: string | null;
  ultimo_erro: string | null;
}

export class ErroDaCaixa extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ErroDaCaixa";
  }
}

const COLUNAS = "endereco,nome_remetente,smtp_host,smtp_port,imap_host,imap_port,usuario";

export async function estadoDaCaixa(admin: Admin, org: string): Promise<EstadoDaCaixa | null> {
  const { data, error } = await admin
    .from("prospecting_mailboxes")
    .select(`${COLUNAS},lida_em,ultimo_erro`)
    .eq("organization_id", org)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as unknown as EstadoDaCaixa | null;
}

/** `null` = a empresa não tem caixa. Caixa que existe e não abre LANÇA: cair no transporte do sistema mandaria e-mail frio por ele. */
export async function abrirCaixa(admin: Admin, org: string): Promise<Caixa | null> {
  const { data, error } = await admin
    .from("prospecting_mailboxes")
    .select(`organization_id,${COLUNAS},senha_cifrada,uid_validity,ultimo_uid`)
    .eq("organization_id", org)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const { senha_cifrada, ...linha } = data as unknown as Omit<Caixa, "senha"> & { senha_cifrada: string };
  const senha = await decryptWebhookSecret(admin, senha_cifrada);
  if (!senha) throw new ErroDaCaixa("Não foi possível abrir a senha da caixa. Salve-a de novo.");
  return { ...linha, senha };
}

async function destino(host: string): Promise<string> {
  try {
    // IPv4 primeiro: contêiner costuma não ter saída IPv6, e o servidor responde nos dois.
    const enderecos = await resolverDestinosPublicos(host);
    return (enderecos.find((e) => e.family === 4) ?? enderecos[0]!).address;
  } catch {
    throw new ErroDaCaixa(`O servidor ${host} não foi encontrado ou não é público.`);
  }
}

async function clienteSmtp(c: EntradaDaCaixa) {
  return nodemailer.createTransport({
    host: await destino(c.smtp_host),
    port: c.smtp_port,
    secure: c.smtp_port === 465,
    requireTLS: c.smtp_port !== 465,
    tls: { servername: c.smtp_host },
    name: c.endereco.split("@")[1],
    auth: { user: c.usuario, pass: c.senha },
    connectionTimeout: TEMPO_MS,
    greetingTimeout: TEMPO_MS,
    socketTimeout: TEMPO_MS,
  });
}

export async function clienteImap(c: EntradaDaCaixa): Promise<ImapFlow> {
  const cliente = new ImapFlow({
    host: await destino(c.imap_host),
    servername: c.imap_host,
    port: c.imap_port,
    secure: c.imap_port === 993,
    doSTARTTLS: c.imap_port !== 993 ? true : undefined,
    auth: { user: c.usuario, pass: c.senha },
    logger: false,
    connectionTimeout: TEMPO_MS,
    greetingTimeout: TEMPO_MS,
    socketTimeout: TEMPO_MS,
  });
  // Sem ouvinte, a queda do socket depois da conexão derruba o processo.
  cliente.on("error", (e: unknown) => logger.warn("[cadencias] conexão da caixa caiu", { error: String(e).slice(0, 200) }));
  return cliente;
}

/** Entra nos dois servidores sem enviar nada, e devolve onde a leitura começa: do próximo e-mail em diante. */
export async function testarCaixa(c: EntradaDaCaixa): Promise<{ uid_validity: number; ultimo_uid: number }> {
  const smtp = await clienteSmtp(c);
  try {
    await smtp.verify();
  } catch (e) {
    logger.info("[cadencias] teste de SMTP recusado", { error: e instanceof Error ? e.message.slice(0, 200) : "" });
    throw new ErroDaCaixa("O servidor de envio (SMTP) recusou. Confira o servidor, a porta, o usuário e a senha.");
  } finally {
    smtp.close();
  }
  const imap = await clienteImap(c);
  try {
    await imap.connect();
    const s = await imap.status("INBOX", { uidNext: true, uidValidity: true });
    if (!s) throw new Error("sem INBOX");
    return { uid_validity: Number(s.uidValidity ?? 0), ultimo_uid: Math.max(0, Number(s.uidNext ?? 1) - 1) };
  } catch (e) {
    logger.info("[cadencias] teste de IMAP recusado", { error: e instanceof Error ? e.message.slice(0, 200) : "" });
    throw new ErroDaCaixa("O servidor de leitura (IMAP) recusou. Confira o servidor, a porta, o usuário e a senha.");
  } finally {
    imap.close();
  }
}

export async function salvarCaixa(admin: Admin, org: string, entrada: EntradaDaCaixa): Promise<void> {
  const atual = entrada.senha ? null : await abrirCaixa(admin, org);
  const senha = entrada.senha || atual?.senha;
  if (!senha) throw new ErroDaCaixa("Informe a senha da caixa.");
  // Servidor novo com a senha guardada seria um jeito de mandá-la para outro lugar.
  if (atual && (atual.smtp_host !== entrada.smtp_host || atual.imap_host !== entrada.imap_host || atual.usuario !== entrada.usuario))
    throw new ErroDaCaixa("Para trocar o servidor ou o usuário, informe a senha de novo.");
  const cursor = await testarCaixa({ ...entrada, senha });
  const senha_cifrada = await encryptWebhookSecret(admin, senha);
  if (!senha_cifrada) throw new ErroDaCaixa("A cifra de credenciais da instalação não está disponível.");
  const { senha: _senha, ...campos } = entrada;
  // Mesma caixa: o cursor fica, para não pular o que chegou entre a última leitura e agora.
  const mesma = atual?.uid_validity === cursor.uid_validity;
  const { error } = await admin.from("prospecting_mailboxes").upsert(
    {
      organization_id: org,
      ...campos,
      senha_cifrada,
      ...(mesma ? {} : cursor),
      ultimo_erro: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id" },
  );
  if (error) throw new Error(error.message);
}

export async function removerCaixa(admin: Admin, org: string): Promise<void> {
  const { error } = await admin.from("prospecting_mailboxes").delete().eq("organization_id", org);
  if (error) throw new Error(error.message);
}

/**
 * O Message-ID de cada e-mail leva a inscrição e o passo. A resposta o devolve em `In-Reply-To` ou
 * `References`, e a devolução no original anexado: dá para achar a cadência sem guardar nada.
 */
export function idDaMensagem(inscricaoId: string, passoId: string, endereco: string): string {
  const passo = createHash("sha256").update(passoId).digest("hex").slice(0, 16);
  return `<cad.${inscricaoId}.${passo}@${endereco.split("@")[1]}>`;
}

export async function enviarPelaCaixa(
  c: Caixa,
  m: { to: string; subject: string; html: string; text: string; headers: Record<string, string>; messageId: string; emRespostaA?: string },
): Promise<EmailSendResult> {
  let smtp: Awaited<ReturnType<typeof clienteSmtp>> | null = null;
  try {
    smtp = await clienteSmtp(c);
    const r = await smtp.sendMail({
      from: remetenteComNome(c.endereco, c.nome_remetente),
      to: m.to,
      subject: m.subject,
      html: m.html,
      text: m.text,
      headers: m.headers,
      messageId: m.messageId,
      ...(m.emRespostaA ? { inReplyTo: m.emRespostaA, references: m.emRespostaA } : {}),
    });
    return { ok: true, id: r.messageId, via: "smtp" };
  } catch (e) {
    const error: EmailDeliveryError = e instanceof ErroDaCaixa ? "not_configured" : classificarErroDeSmtp(e);
    return { ok: false, error, details: e instanceof Error ? e.message : "falha", via: "smtp" };
  } finally {
    smtp?.close();
  }
}
