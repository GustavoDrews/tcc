// O Gateway evita expor o RPC administrativo do Anvil: carteiras assinam localmente e enviam
// transações serializadas, enquanto a allowlist bloqueia métodos de conta desbloqueada e administração.
import http from "node:http";

// eth_sendRawTransaction permite que a carteira envie uma transação já assinada sem revelar sua chave.
export const ALLOWED_METHODS = new Set([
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

const MAX_BODY_BYTES = 100 * 1024;
const MAX_BATCH = 50;
// Padrão do limite por IP: folgado para os dApps (~100 chamadas por atualização), mas barra rajadas contra o Anvil.
const DEFAULT_RATE_LIMIT_PER_MINUTE = 1200;
const MAX_TRACKED_CLIENTS = 10_000;

// Balde de fichas por cliente: `capacity` chamadas de uma vez, reabastecido continuamente em `perMinute`.
export function createRateLimiter({ perMinute, capacity = perMinute, now = () => Date.now() }) {
  const buckets = new Map();
  const refill = (bucket, at) => Math.min(capacity, bucket.tokens + ((at - bucket.at) / 60_000) * perMinute);
  return function take(key, cost = 1) {
    const at = now();
    if (buckets.size >= MAX_TRACKED_CLIENTS) {
      // Esquece clientes já reabastecidos para a memória não crescer sem limite.
      for (const [k, bucket] of buckets) if (refill(bucket, at) >= capacity) buckets.delete(k);
    }
    const bucket = buckets.get(key) ?? { tokens: capacity, at };
    bucket.tokens = refill(bucket, at);
    bucket.at = at;
    buckets.set(key, bucket);
    if (bucket.tokens < cost) return false;
    bucket.tokens -= cost;
    return true;
  };
}

// Com `trustProxy`, o IP vem do X-Forwarded-For do proxy da frente (o Caddy sobrescreve o valor enviado pelo
// cliente, então o último item é o IP real); sem ele, do socket.
function clientAddress(request, trustProxy) {
  const forwarded = trustProxy ? String(request.headers["x-forwarded-for"] ?? "").split(",").pop().trim() : "";
  return forwarded || request.socket.remoteAddress || "unknown";
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export function isAllowed(method) {
  return typeof method === "string" && ALLOWED_METHODS.has(method);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    request.on("data", (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(Object.assign(new Error("payload too large"), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function forward(upstreamUrl, payload) {
  const response = await fetch(upstreamUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  return response.json();
}

async function handleRpc(upstreamUrl, parsed) {
  if (Array.isArray(parsed)) {
    if (parsed.length === 0 || parsed.length > MAX_BATCH) {
      return rpcError(null, -32600, "invalid batch size");
    }
    const results = new Array(parsed.length);
    const allowedIndexes = [];
    parsed.forEach((item, index) => {
      if (item && typeof item === "object" && isAllowed(item.method)) allowedIndexes.push(index);
      else results[index] = rpcError(item?.id, -32601, "method not allowed");
    });
    if (allowedIndexes.length > 0) {
      // Encaminha só os itens permitidos e depois restaura a ordem de entrada, mesmo que o upstream responda em outra ordem.
      const upstream = await forward(upstreamUrl, allowedIndexes.map((index) => parsed[index]));
      const byId = new Map((Array.isArray(upstream) ? upstream : [upstream]).map((entry) => [entry?.id, entry]));
      for (const index of allowedIndexes) {
        results[index] = byId.get(parsed[index].id) ?? rpcError(parsed[index].id, -32603, "upstream error");
      }
    }
    return results;
  }
  if (!parsed || typeof parsed !== "object" || !isAllowed(parsed.method)) {
    return rpcError(parsed?.id, -32601, "method not allowed");
  }
  return forward(upstreamUrl, parsed);
}

// Extensões de navegador (MetaMask) enviam Origin com esquema próprio; valida formato do ID.
const EXTENSION_ORIGIN = /^(?:chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function createGateway({ upstreamUrl, allowedOrigins = [], rateLimitPerMinute = DEFAULT_RATE_LIMIT_PER_MINUTE, trustProxy = false }) {
  const origins = new Set(allowedOrigins);
  const takeQuota = createRateLimiter({ perMinute: rateLimitPerMinute });
  const isAllowedOrigin = (origin) => origins.has(origin) || EXTENSION_ORIGIN.test(origin);

  return http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const corsHeaders = {};
    if (origin && isAllowedOrigin(origin)) {
      corsHeaders["access-control-allow-origin"] = origin;
      corsHeaders["vary"] = "Origin";
    }
    const send = (status, body) => {
      const content = JSON.stringify(body);
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(content),
        "x-content-type-options": "nosniff",
        connection: "close",
        ...corsHeaders,
      });
      response.end(content);
    };

    if (request.method === "GET" && request.url === "/healthz") {
      send(200, { status: "ok" });
      return;
    }
    if (request.url !== "/") {
      send(404, { error: "not found" });
      return;
    }
    if (origin && !isAllowedOrigin(origin)) {
      send(403, { error: "origin not allowed" });
      return;
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        ...corsHeaders,
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "600",
      });
      response.end();
      return;
    }
    if (request.method !== "POST") {
      send(405, { error: "method not allowed" });
      return;
    }

    try {
      const raw = await readBody(request);
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        send(400, rpcError(null, -32700, "parse error"));
        return;
      }
      // Cada item de um lote conta como uma chamada.
      if (!takeQuota(clientAddress(request, trustProxy), Array.isArray(parsed) ? Math.max(parsed.length, 1) : 1)) {
        response.setHeader("retry-after", "60");
        send(429, rpcError(null, -32005, "rate limit exceeded"));
        return;
      }
      send(200, await handleRpc(upstreamUrl, parsed));
    } catch (error) {
      if (error?.status === 413) send(413, { error: "payload too large" });
      else send(502, { error: "upstream unavailable" });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const upstreamUrl = process.env.UPSTREAM_RPC_URL ?? "http://anvil:8545";
  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const port = Number(process.env.PORT ?? "8080");
  const rateLimitPerMinute = Number(process.env.RATE_LIMIT_PER_MINUTE ?? DEFAULT_RATE_LIMIT_PER_MINUTE);
  const trustProxy = process.env.TRUST_PROXY === "1";
  createGateway({ upstreamUrl, allowedOrigins, rateLimitPerMinute, trustProxy }).listen(port, "0.0.0.0", () => {
    console.log(`[rpc-gateway] listening on :${port} -> ${upstreamUrl}`);
  });
}
