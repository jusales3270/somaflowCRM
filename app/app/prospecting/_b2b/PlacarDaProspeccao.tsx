"use client";

/** O placar da prospecção: o que saiu das empresas levadas ao funil e quanto custou cada reunião realizada. */
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import type { Placar } from "@/lib/prospecting/b2b/placar";
import { MINIMO_PARA_PROJETAR, porCem } from "@/lib/prospecting/b2b/por-cem";

export function PlacarDaProspeccao({ placar }: { placar: Placar }) {
  const t = useT();
  if (placar.empresas === 0) return null;
  const linhas: Array<[string, number]> = [
    [t("E-mail entregue"), placar.com_email_entregue],
    [t("Responderam"), placar.responderam],
    [t("Reuniões marcadas"), placar.reunioes_marcadas],
    [t("Reuniões realizadas"), placar.reunioes_realizadas],
  ];
  const custo = (centavos: number) => (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  return (
    <Card className="p-4" data-testid="b2b-placar">
      <h2 className="text-base font-semibold tracking-tight">{t("Placar da prospecção")}</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {placar.empresas} {t("empresas levadas ao funil nos últimos 90 dias.")}{" "}
        {placar.empresas < MINIMO_PARA_PROJETAR ? t("A conta por 100 empresas aparece a partir de 20.") : null}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-5">
        {linhas.map(([rotulo, valor]) => {
          const projetado = porCem(valor, placar.empresas);
          return (
            <div key={rotulo} className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">{rotulo}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{valor}</dd>
              {projetado !== null ? (
                <dd className="text-xs text-muted-foreground tabular-nums">
                  {projetado.toLocaleString("pt-BR")} {t("a cada 100")}
                </dd>
              ) : null}
            </div>
          );
        })}
        <div className="rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">{t("Custo por reunião realizada")}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums">
            {placar.reunioes_realizadas ? custo(placar.custo_brl_cents / placar.reunioes_realizadas) : "—"}
          </dd>
          <dd className="text-xs text-muted-foreground tabular-nums">
            {custo(placar.custo_brl_cents)} {t("em dados no período")}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">
        {t("O custo soma CNPJá, Treg e Serper. Não inclui telefonia, IA nem o tempo da equipe.")}
      </p>
    </Card>
  );
}
