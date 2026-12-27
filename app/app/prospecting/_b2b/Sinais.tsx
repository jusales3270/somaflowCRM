"use client";

/** Sinais de compra: a chave da Serper, a busca em lotes nas empresas marcadas e o sinal na linha da empresa. */
import { useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { TipoDeSinal } from "@/lib/prospecting/b2b/sinal-do-negocio";

const URL_B2B = "/api/v1/prospecting/b2b";
export type SinalDaLista = { id: string; company_id: string; tipo: TipoDeSinal; titulo: string; url: string };

export function FonteDosSinais({ last4, aoMudar }: { last4: string | null; aoMudar: () => Promise<unknown> }) {
  const t = useT();
  const [chave, setChave] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [estado, setEstado] = useState<string | null>(null);
  async function salvar() {
    setSalvando(true);
    try {
      const r = await apiClient.post<{ data: { detalhe: string } }>(URL_B2B, { action: "configure_credential", provider: "serper", api_key: chave });
      setEstado(r.data.detalhe);
      setChave("");
      await aoMudar();
    } catch (e) {
      showApiError(e);
    } finally {
      setSalvando(false);
    }
  }
  return (
    <>
      <h3 className="mt-5 text-sm font-semibold">{t("Serper — os sinais de compra")}</h3>
      <p className="mt-0.5 text-sm text-muted-foreground">
        {t("Procura na web se a empresa está contratando, ampliando, investindo ou se certificando. Cada empresa custa 1 crédito da sua conta lá.")}
      </p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <div className="flex min-w-[16rem] flex-1 flex-col gap-1.5">
          <Label htmlFor="b2b-serper">
            {t("Chave da Serper")}{" "}
            {last4 ? (
              <span className="text-muted-foreground">
                ({t("configurada, termina em")} {last4})
              </span>
            ) : null}
          </Label>
          <Input
            id="b2b-serper"
            type="password"
            value={chave}
            placeholder={last4 ? t("Deixe em branco para manter a atual") : ""}
            onChange={(e) => setChave(e.target.value)}
          />
        </div>
        <Button onClick={salvar} disabled={salvando || chave.trim().length < 8}>
          {salvando ? t("Salvando...") : t("Salvar chave da Serper")}
        </Button>
      </div>
      {estado ? (
        <p className="mt-2 text-sm text-muted-foreground" role="status">
          {estado}
        </p>
      ) : null}
    </>
  );
}

export function BuscarSinais({ buscaId, faltam, aoMudar }: { buscaId: string; faltam: number; aoMudar: () => Promise<unknown> }) {
  const t = useT();
  const [ocupado, setOcupado] = useState(false);
  async function buscar() {
    setOcupado(true);
    try {
      for (let i = 0; i < 50; i += 1) {
        const r = await apiClient.post<{ data: { buscadas: number; faltam: number } }>(URL_B2B, { action: "find_signals", id: buscaId });
        await aoMudar();
        if (r.data.faltam === 0 || r.data.buscadas === 0) break;
      }
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }
  return (
    <Button variant="outline" size="sm" onClick={buscar} disabled={ocupado || faltam === 0} data-testid="b2b-buscar-sinais">
      {ocupado
        ? t("Buscando sinais...")
        : faltam
          ? `${t("Buscar sinais de compra")} (${faltam} ${faltam === 1 ? t("crédito") : t("créditos")})`
          : t("Sinais já buscados nas marcadas")}
    </Button>
  );
}

export function SinaisDaEmpresa({ sinais, aoMudar }: { sinais: SinalDaLista[]; aoMudar: () => Promise<unknown> }) {
  const t = useT();
  const ROTULO: Record<TipoDeSinal, string> = {
    contratacao: t("Contratando"),
    expansao: t("Ampliando"),
    investimento: t("Investindo"),
    certificacao: t("Certificação"),
  };
  async function descartar(id: string) {
    try {
      await apiClient.post(URL_B2B, { action: "signal_remove", signal_id: id });
      await aoMudar();
    } catch (e) {
      showApiError(e);
    }
  }
  return sinais.map((s) => (
    <span key={s.id} className="mt-1 block text-xs" data-testid="b2b-sinal">
      <span className="font-medium">{ROTULO[s.tipo]}:</span>{" "}
      <a className="underline" href={s.url} target="_blank" rel="noreferrer noopener">
        {s.titulo}
      </a>
      <button
        type="button"
        className="ml-1 text-muted-foreground hover:text-destructive"
        aria-label={`${t("Descartar sinal")}: ${s.titulo}`}
        title={t("Descartar sinal")}
        onClick={() => void descartar(s.id)}
      >
        ×
      </button>
    </span>
  ));
}
