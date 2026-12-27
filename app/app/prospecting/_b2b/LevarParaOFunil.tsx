"use client";

/**
 * "Levar para o funil": as empresas marcadas viram negócio no CRM, com o decisor como contato.
 *
 * Primeiro CONFERE (quantas entram e por que as outras ficam de fora, sem escrever nada) e só então
 * leva, em lotes, até acabar. Não envia mensagem nem liga: quem aborda é a ligação, o e-mail ou a
 * pessoa, a partir do funil.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { TEXTO_FORA_DO_FUNIL, type MotivoForaDoFunil } from "@/lib/prospecting/b2b/schema";

type Funil = { id: string; name: string; settings: { cold_call?: { ativo?: boolean } } | null };
type Conferencia = {
  entram: number;
  sem_decisor: number;
  sem_telefone: number;
  fora: Array<{ empresa: string; cnpj: string; motivo: MotivoForaDoFunil }>;
};
type Lote = { criados: number; falhas: Array<{ empresa: string }>; restam: number };

export function LevarParaOFunil({ buscaId, marcadas }: { buscaId: string; marcadas: number }) {
  const t = useT();
  const [conferencia, setConferencia] = useState<Conferencia | null>(null);
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [feito, setFeito] = useState<{ criados: number; falhas: string[] } | null>(null);
  const funis = useQuery({
    queryKey: ["pipelines", "prospeccao-b2b"],
    enabled: conferencia !== null,
    queryFn: async () => (await apiClient.get<{ data: Funil[] }>("/api/v1/pipelines")).data,
  });
  // O funil de ligações vem escolhido quando existe: é o destino de quem prospecta por telefone.
  const destino = escolhido ?? funis.data?.find((f) => f.settings?.cold_call?.ativo)?.id ?? "";

  async function conferir() {
    setOcupado(true);
    setFeito(null);
    try {
      const r = await apiClient.post<{ data: Conferencia }>("/api/v1/prospecting/b2b", {
        action: "to_funnel",
        id: buscaId,
        conferir: true,
      });
      setConferencia(r.data);
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  async function levar() {
    setOcupado(true);
    let criados = 0;
    let falhas: string[] = [];
    try {
      for (;;) {
        const r = await apiClient.post<{ data: Lote }>("/api/v1/prospecting/b2b", {
          action: "to_funnel",
          id: buscaId,
          pipeline_id: destino,
        });
        criados += r.data.criados;
        falhas = [...new Set([...falhas, ...r.data.falhas.map((f) => f.empresa)])];
        setFeito({ criados, falhas });
        // Lote que não criou nada não avança: repetir daria o mesmo.
        if (r.data.restam === 0 || r.data.criados === 0) break;
      }
      setConferencia(null);
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  const porMotivo = new Map<MotivoForaDoFunil, string[]>();
  for (const f of conferencia?.fora ?? []) porMotivo.set(f.motivo, [...(porMotivo.get(f.motivo) ?? []), f.empresa]);

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3" data-testid="b2b-funil">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{t("Levar para o funil")}</h3>
          <p className="text-xs text-muted-foreground">
            {t("Cada empresa marcada vira um negócio, com o decisor como contato. Nada é enviado a ninguém.")}
          </p>
        </div>
        <Button size="sm" onClick={conferir} disabled={ocupado || marcadas === 0}>
          {t("Conferir as marcadas")} ({marcadas})
        </Button>
      </div>

      {conferencia ? (
        <>
          <p className="text-sm" role="status" data-testid="b2b-funil-conferencia">
            <strong>{conferencia.entram}</strong> {t("entram")} · {conferencia.fora.length} {t("ficam de fora")}
            {conferencia.sem_decisor ? ` · ${conferencia.sem_decisor} ${t("sem decisor")}` : ""}
            {conferencia.sem_telefone ? ` · ${conferencia.sem_telefone} ${t("sem telefone")}` : ""}
          </p>
          {porMotivo.size ? (
            <ul className="flex flex-col gap-1 text-xs text-muted-foreground" data-testid="b2b-funil-fora">
              {[...porMotivo].map(([motivo, empresas]) => (
                <li key={motivo}>
                  <details>
                    <summary className="cursor-pointer">
                      {t(TEXTO_FORA_DO_FUNIL[motivo])}: {empresas.length}
                    </summary>
                    <p className="mt-1 pl-4">{empresas.join(", ")}</p>
                  </details>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex min-w-[14rem] flex-col gap-1.5">
              <Label htmlFor="b2b-funil-destino">{t("Funil de destino")}</Label>
              <select
                id="b2b-funil-destino"
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={destino}
                onChange={(e) => setEscolhido(e.target.value)}
              >
                <option value="">{t("Escolha o funil")}</option>
                {(funis.data ?? []).map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
            <Button onClick={levar} disabled={ocupado || !destino || conferencia.entram === 0}>
              {ocupado ? t("Levando...") : t("Levar para o funil")}
            </Button>
          </div>
        </>
      ) : null}

      {feito ? (
        <p className="text-sm" role="status" data-testid="b2b-funil-feito">
          {feito.criados} {t("negócios criados")}
          {feito.falhas.length ? (
            <span className="block text-destructive">
              {t("Não entraram, tente de novo:")} {feito.falhas.join(", ")}
            </span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
