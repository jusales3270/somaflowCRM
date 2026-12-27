import { beforeEach, describe, expect, it, vi } from "vitest";

const dns = vi.hoisted(() => ({ resolveMx: vi.fn(), resolve4: vi.fn(), resolve6: vi.fn() }));
vi.mock("node:dns/promises", () => ({ ...dns, default: dns }));
import { dominioRecebe } from "./dominio-recebe";

const erro = (code: string) => Object.assign(new Error(code), { code });
let n = 0;
const email = () => `a@d${(n += 1)}.test`;

describe("o domínio recebe e-mail?", () => {
  beforeEach(() => vi.resetAllMocks());
  it("com MX, sim; MX nulo, não", async () => {
    dns.resolveMx.mockResolvedValueOnce([{ exchange: "mx.test", priority: 1 }]);
    expect(await dominioRecebe(email())).toBe(true);
    dns.resolveMx.mockResolvedValueOnce([{ exchange: "", priority: 0 }]);
    expect(await dominioRecebe(email())).toBe(false);
  });
  it("sem MX mas com endereço, sim; sem nada, não", async () => {
    dns.resolveMx.mockRejectedValue(erro("ENODATA"));
    dns.resolve6.mockRejectedValue(erro("ENODATA"));
    dns.resolve4.mockResolvedValueOnce(["203.0.113.1"]);
    expect(await dominioRecebe(email())).toBe(true);
    dns.resolve4.mockRejectedValueOnce(erro("ENOTFOUND"));
    expect(await dominioRecebe(email())).toBe(false);
  });
  it("DNS fora do ar é 'não sei', e não fica lembrado", async () => {
    const e = email();
    dns.resolveMx.mockRejectedValueOnce(erro("ESERVFAIL"));
    expect(await dominioRecebe(e)).toBeNull();
    dns.resolveMx.mockResolvedValueOnce([{ exchange: "mx.test", priority: 1 }]);
    expect(await dominioRecebe(e)).toBe(true);
    expect(await dominioRecebe(e)).toBe(true);
    expect(dns.resolveMx).toHaveBeenCalledTimes(2);
  });
});
