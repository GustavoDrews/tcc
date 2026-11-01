// Proxy na frente do Anvil: as carteiras assinam localmente e só enviam a transação serializada; a allowlist barra
// métodos de conta desbloqueada e de administração do nó.
import http from "node:http";

// eth_sendRawTransaction recebe a transação já assinada; a chave nunca passa por aqui.
export const METODOS_PERMITIDOS = new Set([
  "eth_chainId",
  "net_version",
  "net_listening",
  "web3_clientVersion",
  "eth_blockNumber",
  "eth_getBalance",
  "eth_getCode",
  "eth_getStorageAt",
  "eth_getTransactionCount",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getBlockReceipts",
  "eth_getBlockTransactionCountByNumber",
  "eth_getBlockTransactionCountByHash",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getLogs",
  "eth_sendRawTransaction",
]);

const TAMANHO_MAXIMO_CORPO = 100 * 1024;
const TAMANHO_MAXIMO_LOTE = 50;
// Folgado para os dApps (~100 chamadas por atualização), mas barra rajada contra o Anvil.
const LIMITE_PADRAO_POR_MINUTO = 1200;
const MAXIMO_CLIENTES_RASTREADOS = 10_000;

// Balde de fichas por cliente: `capacidade` chamadas de uma vez, reabastecido continuamente em `porMinuto`.
export function criarLimitador({ porMinuto, capacidade = porMinuto, agora = () => Date.now() }) {
  const baldes = new Map();
  const reabastecer = (balde, em) => Math.min(capacidade, balde.fichas + ((em - balde.em) / 60_000) * porMinuto);
  return function consumir(chave, custo = 1) {
    const em = agora();
    if (baldes.size >= MAXIMO_CLIENTES_RASTREADOS) {
      // Esquece quem já reabasteceu, senão o mapa cresce sem limite.
      for (const [k, balde] of baldes) if (reabastecer(balde, em) >= capacidade) baldes.delete(k);
    }
    const balde = baldes.get(chave) ?? { fichas: capacidade, em };
    balde.fichas = reabastecer(balde, em);
    balde.em = em;
    baldes.set(chave, balde);
    if (balde.fichas < custo) return false;
    balde.fichas -= custo;
    return true;
  };
}

// Com `confiarProxy`, o IP vem do último item do X-Forwarded-For (o Caddy sobrescreve o que o cliente mandou);
// sem ele, do socket.
function enderecoCliente(requisicao, confiarProxy) {
  const encaminhado = confiarProxy ? String(requisicao.headers["x-forwarded-for"] ?? "").split(",").pop().trim() : "";
  return encaminhado || requisicao.socket.remoteAddress || "desconhecido";
}

function erroRpc(id, codigo, mensagem) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code: codigo, message: mensagem } };
}

export function isPermitido(metodo) {
  return typeof metodo === "string" && METODOS_PERMITIDOS.has(metodo);
}

function lerCorpo(requisicao) {
  return new Promise((resolve, reject) => {
    const pedacos = [];
    let tamanho = 0;
    let recusado = false;
    requisicao.on("data", (pedaco) => {
      if (recusado) return;
      tamanho += pedaco.length;
      if (tamanho > TAMANHO_MAXIMO_CORPO) {
        recusado = true;
        reject(Object.assign(new Error("payload grande demais"), { status: 413 }));
        return;
      }
      pedacos.push(pedaco);
    });
    requisicao.on("end", () => resolve(Buffer.concat(pedacos).toString("utf8")));
    requisicao.on("error", reject);
  });
}

async function encaminhar(urlDestino, payload) {
  const resposta = await fetch(urlDestino, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  return resposta.json();
}

async function tratarRpc(urlDestino, pedido) {
  if (Array.isArray(pedido)) {
    if (pedido.length === 0 || pedido.length > TAMANHO_MAXIMO_LOTE) {
      return erroRpc(null, -32600, "tamanho de lote inválido");
    }
    const resultados = new Array(pedido.length);
    const permitidos = [];
    pedido.forEach((item, indice) => {
      if (item && typeof item === "object" && isPermitido(item.method)) permitidos.push(indice);
      else resultados[indice] = erroRpc(item?.id, -32601, "método não permitido");
    });
    if (permitidos.length > 0) {
      // Só os itens permitidos seguem; a ordem de entrada é restaurada mesmo que o Anvil responda em outra.
      const destino = await encaminhar(urlDestino, permitidos.map((indice) => pedido[indice]));
      const porId = new Map((Array.isArray(destino) ? destino : [destino]).map((entrada) => [entrada?.id, entrada]));
      for (const indice of permitidos) {
        resultados[indice] = porId.get(pedido[indice].id) ?? erroRpc(pedido[indice].id, -32603, "erro no nó");
      }
    }
    return resultados;
  }
  if (!pedido || typeof pedido !== "object" || !isPermitido(pedido.method)) {
    return erroRpc(pedido?.id, -32601, "método não permitido");
  }
  return encaminhar(urlDestino, pedido);
}

// Extensões de navegador (MetaMask) mandam Origin com esquema próprio; o formato do ID é conferido.
const ORIGEM_EXTENSAO = /^(?:chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function criarGateway({ urlDestino, origensPermitidas = [], limitePorMinuto = LIMITE_PADRAO_POR_MINUTO, confiarProxy = false }) {
  const origens = new Set(origensPermitidas);
  const consumirCota = criarLimitador({ porMinuto: limitePorMinuto });
  const isOrigemPermitida = (origem) => origens.has(origem) || ORIGEM_EXTENSAO.test(origem);

  return http.createServer(async (requisicao, resposta) => {
    const origem = requisicao.headers.origin;
    const cabecalhosCors = {};
    if (origem && isOrigemPermitida(origem)) {
      cabecalhosCors["access-control-allow-origin"] = origem;
      cabecalhosCors["vary"] = "Origin";
    }
    const enviar = (status, corpo) => {
      const conteudo = JSON.stringify(corpo);
      resposta.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(conteudo),
        "x-content-type-options": "nosniff",
        connection: "close",
        ...cabecalhosCors,
      });
      resposta.end(conteudo);
    };

    if (requisicao.method === "GET" && requisicao.url === "/healthz") {
      enviar(200, { estado: "ok" });
      return;
    }
    if (requisicao.url !== "/") {
      enviar(404, { erro: "não encontrado" });
      return;
    }
    if (origem && !isOrigemPermitida(origem)) {
      enviar(403, { erro: "origem não permitida" });
      return;
    }
    if (requisicao.method === "OPTIONS") {
      resposta.writeHead(204, {
        ...cabecalhosCors,
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "600",
      });
      resposta.end();
      return;
    }
    if (requisicao.method !== "POST") {
      enviar(405, { erro: "método não permitido" });
      return;
    }

    try {
      const bruto = await lerCorpo(requisicao);
      let pedido;
      try {
        pedido = JSON.parse(bruto);
      } catch {
        enviar(400, erroRpc(null, -32700, "JSON inválido"));
        return;
      }
      // Cada item de um lote conta como uma chamada.
      if (!consumirCota(enderecoCliente(requisicao, confiarProxy), Array.isArray(pedido) ? Math.max(pedido.length, 1) : 1)) {
        resposta.setHeader("retry-after", "60");
        enviar(429, erroRpc(null, -32005, "limite de chamadas excedido"));
        return;
      }
      enviar(200, await tratarRpc(urlDestino, pedido));
    } catch (erro) {
      if (erro?.status === 413) enviar(413, { erro: "payload grande demais" });
      else enviar(502, { erro: "nó indisponível" });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const urlDestino = process.env.URL_RPC_DESTINO ?? "http://anvil:8545";
  const origensPermitidas = (process.env.ORIGENS_PERMITIDAS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const porta = Number(process.env.PORTA ?? "8080");
  const limitePorMinuto = Number(process.env.LIMITE_POR_MINUTO ?? LIMITE_PADRAO_POR_MINUTO);
  const confiarProxy = process.env.CONFIAR_PROXY === "1";
  criarGateway({ urlDestino, origensPermitidas, limitePorMinuto, confiarProxy }).listen(porta, "0.0.0.0", () => {
    console.log(`[rpc-gateway] ouvindo em :${porta} -> ${urlDestino}`);
  });
}
