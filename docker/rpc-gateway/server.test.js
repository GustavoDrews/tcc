import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createGateway, createRateLimiter } from "./server.js";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function setup(options = {}) {
  const seen = [];
  const upstream = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (c) => chunks.push(c));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      seen.push(body);
      const answer = (item) => ({ jsonrpc: "2.0", id: item.id, result: `ok:${item.method}` });
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)));
    });
  });
  const upstreamPort = await listen(upstream);
  const gateway = createGateway({
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
    allowedOrigins: ["https://client.example"],
    ...options,
  });
  const port = await listen(gateway);
  const call = (body, headers = {}) =>
    fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { seen, call, port, close: () => { upstream.closeAllConnections(); gateway.closeAllConnections(); upstream.close(); gateway.close(); } };
}

test("encaminha métodos permitidos", async (t) => {
  const env = await setup();
  t.after(env.close);
  for (const method of ["eth_chainId", "eth_call", "eth_getLogs", "eth_sendRawTransaction", "eth_getTransactionReceipt", "eth_blockNumber"]) {
    const body = await (await env.call({ jsonrpc: "2.0", id: 1, method, params: [] })).json();
    assert.equal(body.result, `ok:${method}`);
  }
});

test("bloqueia métodos administrativos e de conta desbloqueada", async (t) => {
  const env = await setup();
  t.after(env.close);
  for (const method of ["anvil_setBalance", "anvil_impersonateAccount", "evm_mine", "evm_increaseTime", "debug_traceTransaction", "hardhat_reset", "eth_sendTransaction", "eth_sign", "personal_sign", "eth_accounts", ""]) {
    const body = await (await env.call({ jsonrpc: "2.0", id: 7, method, params: [] })).json();
    assert.equal(body.error.code, -32601, method);
    assert.equal(body.id, 7);
  }
  assert.equal(env.seen.length, 0);
});

test("batch: bloqueados nunca chegam ao upstream e ordem é preservada", async (t) => {
  const env = await setup();
  t.after(env.close);
  const body = await (await env.call([
    { jsonrpc: "2.0", id: 1, method: "eth_chainId" },
    { jsonrpc: "2.0", id: 2, method: "evm_mine" },
    { jsonrpc: "2.0", id: 3, method: "eth_blockNumber" },
  ])).json();
  assert.equal(body[0].result, "ok:eth_chainId");
  assert.equal(body[1].error.code, -32601);
  assert.equal(body[2].result, "ok:eth_blockNumber");
  assert.deepEqual(env.seen[0].map((i) => i.method), ["eth_chainId", "eth_blockNumber"]);
});

test("JSON inválido, lote vazio, corpo grande e método HTTP", async (t) => {
  const env = await setup();
  t.after(env.close);
  assert.equal((await env.call("{not json")).status, 400);
  assert.equal((await (await env.call([])).json()).error.code, -32600);
  const big = await env.call({ jsonrpc: "2.0", id: 1, method: "eth_call", params: ["x".repeat(200 * 1024)] }).catch(() => null);
  assert.ok(big === null || big.status === 413);
  assert.equal((await fetch(`http://127.0.0.1:${env.port}/`)).status, 405);
  assert.equal((await fetch(`http://127.0.0.1:${env.port}/healthz`)).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${env.port}/other`)).status, 404);
});

test("CORS restrito às origens configuradas", async (t) => {
  const env = await setup();
  t.after(env.close);
  const ok = await env.call({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }, { origin: "https://client.example" });
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://client.example");
  const denied = await env.call({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }, { origin: "https://evil.example" });
  assert.equal(denied.status, 403);
  const preflight = await fetch(`http://127.0.0.1:${env.port}/`, { method: "OPTIONS", headers: { origin: "https://client.example" } });
  assert.equal(preflight.status, 204);
});

test("CORS permite extensões (chrome/moz) e bloqueia origens web arbitrárias", async (t) => {
  const env = await setup();
  t.after(env.close);
  const call = (origin) => env.call({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }, { origin });
  const chrome = `chrome-extension://${"a".repeat(32)}`;
  const moz = "moz-extension://0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
  for (const origin of [chrome, moz]) {
    const r = await call(origin);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("access-control-allow-origin"), origin);
  }
  const pre = await fetch(`http://127.0.0.1:${env.port}/`, { method: "OPTIONS", headers: { origin: chrome } });
  assert.equal(pre.status, 204);
  for (const origin of ["https://example.com", "https://attacker.example", "null", "chrome-extension://evil", "chrome-extension://" + "a".repeat(32) + ".evil.com", "moz-extension://x", "https://" + "a".repeat(32) + ".chrome-extension://"]) {
    const r = await call(origin);
    assert.equal(r.status, 403, origin);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  }
});

test("limite por IP: lote conta cada item e o excesso recebe 429 sem chegar ao upstream", async (t) => {
  const { seen, call, close } = await setup({ rateLimitPerMinute: 3 });
  t.after(close);
  const item = (id) => ({ jsonrpc: "2.0", id, method: "eth_chainId", params: [] });
  assert.equal((await call([item(1), item(2)])).status, 200);
  assert.equal((await call(item(3))).status, 200);
  const blocked = await call(item(4));
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "60");
  assert.equal((await blocked.json()).error.message, "rate limit exceeded");
  assert.equal(seen.length, 2);
});

test("limite por IP usa o X-Forwarded-For só com trustProxy", async (t) => {
  const item = { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] };
  const trusted = await setup({ rateLimitPerMinute: 1, trustProxy: true });
  t.after(trusted.close);
  assert.equal((await trusted.call(item, { "x-forwarded-for": "203.0.113.1" })).status, 200);
  assert.equal((await trusted.call(item, { "x-forwarded-for": "203.0.113.1" })).status, 429);
  assert.equal((await trusted.call(item, { "x-forwarded-for": "203.0.113.2" })).status, 200);

  // Sem proxy confiável, o cabeçalho é ignorado: trocar o valor não escapa do limite.
  const direct = await setup({ rateLimitPerMinute: 1 });
  t.after(direct.close);
  assert.equal((await direct.call(item, { "x-forwarded-for": "203.0.113.1" })).status, 200);
  assert.equal((await direct.call(item, { "x-forwarded-for": "203.0.113.2" })).status, 429);
});

test("balde reabastece com o tempo", () => {
  let now = 0;
  const take = createRateLimiter({ perMinute: 60, now: () => now });
  assert.equal(take("a", 60), true);
  assert.equal(take("a"), false);
  now += 1000;
  assert.equal(take("a"), true);
  assert.equal(take("a"), false);
  assert.equal(take("b"), true);
});
