/** Quanto daria em 100 empresas. Abaixo de 20 a conta engana mais do que informa: `null`. */
export const MINIMO_PARA_PROJETAR = 20;

export function porCem(valor: number, empresas: number): number | null {
  return empresas < MINIMO_PARA_PROJETAR ? null : Math.round((valor / empresas) * 1000) / 10;
}
