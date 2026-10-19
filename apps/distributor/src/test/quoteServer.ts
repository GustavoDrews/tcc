// Provedor de cotação controlado das suítes de integração: HTTP real em 127.0.0.1, sem acesso à Internet.
// Responde no formato do CoinGecko /simple/price; status, preço e horário são ajustados pelo teste.

// node:http sem @types/node (o tsconfig do app só carrega vite/client): tipagem mínima local e import dinâmico.
interface FixtureResponse {
  writeHead(status: number, headers: Record<string, string>): void;
  end(body: string): void;
}
interface NodeHttp {
  createServer(handler: (request: { url?: string }, response: FixtureResponse) => void): {
    listen(port: number, host: string, done: () => void): void;
    address(): { port: number };
    close(done: () => void): void;
  };
}

export interface QuoteFixture {
  url: string;
  state: { status: number; price: number; updatedAt: number };
  requests: string[];
  close: () => Promise<void>;
}

export async function startQuoteServer(price: number): Promise<QuoteFixture> {
  const http = (await import(/* @vite-ignore */ "node:" + "http")) as NodeHttp;
  const state = { status: 200, price, updatedAt: Math.floor(Date.now() / 1000) };
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? "");
    response.writeHead(state.status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    response.end(JSON.stringify(state.status === 200 ? { ethereum: { brl: state.price, last_updated_at: state.updatedAt } } : { error: "fixture" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${server.address().port}/api/v3/simple/price?ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full`,
    state,
    requests,
    close: () => new Promise<void>((done) => server.close(() => done()))
  };
}

// O jsdom substitui AbortController/AbortSignal por implementações que o fetch nativo do Node (e o viem) recusam;
// no navegador isso não ocorre. Restaura as classes nativas para as suítes jsdom que falam HTTP de verdade.
export async function restoreNodeAbortController(): Promise<void> {
  const util = (await import(/* @vite-ignore */ "node:" + "util")) as { transferableAbortController(): AbortController };
  globalThis.AbortController = util.transferableAbortController().constructor as typeof AbortController;
  globalThis.AbortSignal = new globalThis.AbortController().signal.constructor as typeof AbortSignal;
}
