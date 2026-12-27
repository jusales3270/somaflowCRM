/**
 * O domínio deste e-mail recebe mensagem? Pergunta ao DNS, sem falar com o servidor de ninguém.
 *
 * Só responde "não" quando o DNS AFIRMA que não há quem receba: domínio inexistente, MX nulo (RFC 7505) ou
 * nem MX nem endereço. DNS fora do ar é "não sei", e não sei não derruba um envio. Se a CAIXA existe, só o
 * servidor de destino sabe, e ele responde na devolução.
 */
import { resolve4, resolve6, resolveMx } from "node:dns/promises";

const VALE_MS = 60 * 60_000;
const lembrados = new Map<string, { ate: number; recebe: boolean }>();

const naoExiste = (e: unknown) => ["ENOTFOUND", "ENODATA"].includes((e as { code?: string }).code ?? "");

export async function dominioRecebe(email: string, agora = Date.now()): Promise<boolean | null> {
  const dominio = email.split("@")[1]?.toLowerCase();
  if (!dominio) return false;
  const lembrado = lembrados.get(dominio);
  if (lembrado && lembrado.ate > agora) return lembrado.recebe;
  let recebe: boolean;
  try {
    const mx = await resolveMx(dominio);
    recebe = mx.some((r) => r.exchange !== "" && r.exchange !== ".");
  } catch (e) {
    if (!naoExiste(e)) return null;
    // Sem MX, o endereço do próprio domínio vale como servidor de e-mail (RFC 5321).
    const enderecos = await Promise.allSettled([resolve4(dominio), resolve6(dominio)]);
    if (enderecos.some((r) => r.status === "fulfilled" && r.value.length > 0)) recebe = true;
    else if (enderecos.every((r) => r.status === "rejected" && naoExiste(r.reason))) recebe = false;
    else return null;
  }
  if (lembrados.size > 5000) lembrados.clear();
  lembrados.set(dominio, { ate: agora + VALE_MS, recebe });
  return recebe;
}
