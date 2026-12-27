"use client";

/**
 * A caixa de e-mail da prospecção: por ela saem as cadências, e é nela que o sistema procura respostas e
 * devoluções. Salvar testa a entrada nos dois servidores; a senha nunca volta para a tela.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { EstadoDaCaixa } from "@/lib/cadencias/caixa";

type Formulario = Omit<EstadoDaCaixa, "lida_em" | "ultimo_erro"> & { senha: string };
const VAZIO: Formulario = {
  endereco: "",
  nome_remetente: "",
  smtp_host: "",
  smtp_port: 465,
  imap_host: "",
  imap_port: 993,
  usuario: "",
  senha: "",
};

export function CaixaDaProspeccao() {
  const t = useT();
  const tag = useTagDeIdioma();
  const queryClient = useQueryClient();
  const chave = ["cadencias", "caixa"];
  const estado = useQuery({
    queryKey: chave,
    queryFn: async () => (await apiClient.get<{ data: { caixa: EstadoDaCaixa | null } }>("/api/v1/cadencias/caixa")).data.caixa,
  });
  const [editado, setEditado] = useState<Partial<Formulario>>({});
  const [ocupado, setOcupado] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const caixa = estado.data ?? null;
  const { lida_em, ultimo_erro, ...salva } = caixa ?? { ...VAZIO, lida_em: null, ultimo_erro: null };
  const f: Formulario = { ...VAZIO, ...salva, ...editado };
  const mudar = (campo: keyof Formulario, valor: string | number) => setEditado((e) => ({ ...e, [campo]: valor }));

  async function agir(acao: () => Promise<unknown>, aviso: string) {
    setOcupado(true);
    try {
      await acao();
      setEditado({});
      setConfirmando(false);
      await queryClient.invalidateQueries({ queryKey: chave });
      toast.success(aviso);
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  const texto = (campo: "endereco" | "nome_remetente" | "smtp_host" | "imap_host" | "usuario", rotulo: string, exemplo = "") => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`caixa-${campo}`}>{rotulo}</Label>
      <Input id={`caixa-${campo}`} value={f[campo]} placeholder={exemplo} autoComplete="off" onChange={(e) => mudar(campo, e.target.value)} />
    </div>
  );
  const porta = (campo: "smtp_port" | "imap_port", rotulo: string, opcoes: number[]) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`caixa-${campo}`}>{rotulo}</Label>
      <select
        id={`caixa-${campo}`}
        className="h-11 rounded-md border bg-background px-2 text-sm lg:h-9"
        value={f[campo]}
        onChange={(e) => mudar(campo, Number(e.target.value))}
      >
        {opcoes.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </select>
    </div>
  );

  if (estado.isLoading) return null;
  return (
    <Card className="space-y-4 p-6" data-testid="caixa-da-prospeccao">
      <div>
        <h2 className="text-base font-semibold">{t("Caixa da prospecção")}</h2>
        <p className="mt-1 text-sm text-text-muted">
          {t("Um endereço só para prospectar, separado do e-mail do sistema. As cadências saem por ele, e quem responde ou não existe sai da sequência sozinho.")}
        </p>
      </div>
      {estado.isError ? (
        <p className="text-sm text-destructive">{t("Não foi possível carregar a caixa.")}</p>
      ) : (
        <>
          {caixa ? (
            <p className="text-sm" role="status" data-testid="caixa-estado">
              {ultimo_erro ? (
                <span className="text-destructive">
                  {t("Não foi possível ler a caixa. Confira o servidor de leitura (IMAP), o usuário e a senha.")}
                </span>
              ) : lida_em ? (
                <>
                  {t("Última leitura:")} {new Date(lida_em).toLocaleString(tag)}
                </>
              ) : (
                t("Conectada. A primeira leitura acontece em até 5 minutos.")
              )}
            </p>
          ) : (
            <p className="text-sm text-text-muted">{t("Sem caixa, as cadências saem pelo e-mail do sistema e as respostas não são detectadas.")}</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {texto("endereco", t("Endereço de e-mail"), "contato@example.com")}
            {texto("nome_remetente", t("Nome que aparece para quem recebe"))}
            {texto("smtp_host", t("Servidor de envio (SMTP)"), "smtp.example.com")}
            {porta("smtp_port", t("Porta de envio"), [465, 587, 2525])}
            {texto("imap_host", t("Servidor de leitura (IMAP)"), "imap.example.com")}
            {porta("imap_port", t("Porta de leitura"), [993, 143])}
            {texto("usuario", t("Usuário"))}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="caixa-senha">{t("Senha da caixa")}</Label>
              <Input
                id="caixa-senha"
                type="password"
                autoComplete="new-password"
                value={f.senha}
                placeholder={caixa ? t("Deixe em branco para manter a atual") : ""}
                onChange={(e) => mudar("senha", e.target.value)}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={ocupado || !f.endereco || !f.smtp_host || !f.imap_host || !f.usuario || (!caixa && !f.senha)}
              onClick={() => void agir(() => apiClient.put("/api/v1/cadencias/caixa", f), t("Caixa testada e salva."))}
            >
              {ocupado ? t("Testando...") : t("Testar e salvar")}
            </Button>
            {caixa ? (
              <Button
                variant="outline"
                disabled={ocupado}
                onClick={() =>
                  confirmando ? void agir(() => apiClient.delete("/api/v1/cadencias/caixa"), t("Caixa removida.")) : setConfirmando(true)
                }
              >
                {confirmando ? t("Confirmar: remover a caixa") : t("Remover caixa")}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </Card>
  );
}
