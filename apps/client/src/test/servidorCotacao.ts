// Provedor de cotação controlado das suítes de integração: HTTP real em 127.0.0.1, sem acesso à Internet.
// Responde no formato do CoinGecko /simple/price; status, preço e horário são ajustados pelo teste.

// node:http sem @types/node (o tsconfig do app só carrega vite/client): tipagem mínima local e import dinâmico.
interface RespostaDados {
  writeHead(status: number, cabecalhos: Record<string, string>): void;
  end(corpo: string): void;
}
interface HttpNode {
  createServer(tratador: (requisicao: { url?: string }, resposta: RespostaDados) => void): {
    listen(port: number, host: string, concluido: () => void): void;
    address(): { port: number };
    close(concluido: () => void): void;
  };
}

export interface DadosCotacao {
  url: string;
  estado: { status: number; preco: number; atualizadoEm: number };
  requisicoes: string[];
  fechar: () => Promise<void>;
}

export async function iniciarServidorCotacao(preco: number): Promise<DadosCotacao> {
  const http = (await import(/* @vite-ignore */ "node:" + "http")) as HttpNode;
  const estado = { status: 200, preco, atualizadoEm: Math.floor(Date.now() / 1000) };
  const requisicoes: string[] = [];
  const servidor = http.createServer((requisicao, resposta) => {
    requisicoes.push(requisicao.url ?? "");
    resposta.writeHead(estado.status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    resposta.end(JSON.stringify(estado.status === 200 ? { ethereum: { brl: estado.preco, last_updated_at: estado.atualizadoEm } } : { error: "fixture" }));
  });
  await new Promise<void>((concluido) => servidor.listen(0, "127.0.0.1", concluido));
  return {
    url: `http://127.0.0.1:${servidor.address().port}/api/v3/simple/price?ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full`,
    estado,
    requisicoes,
    fechar: () => new Promise<void>((concluido) => servidor.close(() => concluido()))
  };
}

// O jsdom substitui AbortController/AbortSignal por implementações que o fetch nativo do Node (e o viem) recusam;
// no navegador isso não ocorre. Restaura as classes nativas para as suítes jsdom que falam HTTP de verdade.
export async function restaurarAbortControllerNode(): Promise<void> {
  const util = (await import(/* @vite-ignore */ "node:" + "util")) as { transferableAbortController(): AbortController };
  globalThis.AbortController = util.transferableAbortController().constructor as typeof AbortController;
  globalThis.AbortSignal = new globalThis.AbortController().signal.constructor as typeof AbortSignal;
}
