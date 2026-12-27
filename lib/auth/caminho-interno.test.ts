import { describe, expect, it } from "vitest";

import { caminhoInterno, safeNext } from "./safe-next";

const PDF = "/api/v1/messages/55555555-5555-4555-8555-555555555555/media?baixar=1";

describe("destino do login e caminho da ponte", () => {
  it("o login nunca despacha para uma API nem para o túnel do Sentry", () => {
    expect(safeNext(PDF, "/app")).toBe("/app");
    expect(safeNext("/monitoring", "/app")).toBe("/app");
    expect(safeNext("/app/inbox", "/app")).toBe("/app/inbox");
  });

  it("a ponte refaz a mesma URL, inclusive a do PDF do Inbox", () => {
    expect(caminhoInterno(PDF, "/app")).toBe(PDF);
  });

  it("a ponte continua recusando o que sai do site", () => {
    for (const fora of ["https://evil.example", "//evil.example", "/\\evil.example", "/a\nb", "javascript:alert(1)"]) {
      expect(caminhoInterno(fora, "/app")).toBe("/app");
    }
  });
});
