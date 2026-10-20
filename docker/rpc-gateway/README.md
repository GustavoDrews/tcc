# RPC Gateway

Proxy JSON-RPC entre os dApps (no navegador) e o Anvil na VPS. Existe só em `compose.vps.yaml`: localmente os dApps falam direto com o Anvil. Na VPS, o Anvil não tem porta pública e o Gateway é publicado pelo Cloudflare Tunnel em `rpc.<domínio>` → `http://rpc-gateway:8080`.

Objetivo: impedir que o navegador use o RPC administrativo do Anvil (contas desbloqueadas, `anvil_*`, `debug_*`). As carteiras assinam localmente e enviam a transação já serializada por `eth_sendRawTransaction`.

## Comportamento (`server.js`)

| Requisição | Resposta |
|---|---|
| `GET /healthz` | 200 `{"status":"ok"}` (healthcheck do Compose) |
| Caminho diferente de `/` | 404 `{"error":"not found"}` |
| `Origin` fora da lista | 403 `{"error":"origin not allowed"}` |
| `OPTIONS /` | 204 com cabeçalhos CORS |
| Método HTTP diferente de `POST` | 405 `{"error":"method not allowed"}` |
| JSON inválido | 400, erro JSON-RPC `-32700` |
| Método JSON-RPC fora da allowlist | 200 com erro JSON-RPC `-32601` `"method not allowed"` (o item nunca chega ao Anvil) |
| Corpo > 100 KB | 413 |
| Upstream indisponível ou sem resposta em 15 s | 502 `{"error":"upstream unavailable"}` |

- **Allowlist** (`ALLOWED_METHODS`): só leitura (`eth_call`, `eth_getLogs`, `eth_getBlockByNumber` etc.) mais `eth_sendRawTransaction`. Não inclui `eth_sendTransaction`, `eth_accounts`, `eth_sign*`, `anvil_*`, `evm_*` nem `debug_*`.
- **Lotes:** de 1 a 50 itens (fora disso, erro JSON-RPC `-32600` `"invalid batch size"`); os bloqueados são respondidos localmente e a ordem original é preservada.
- **CORS:** origens exatas de `ALLOWED_ORIGINS` (os hosts do Client e do Distributor) e IDs de extensão `chrome-extension://` / `moz-extension://` (MetaMask). Requisições sem `Origin` (curl) são aceitas.

As mensagens de erro ficam em inglês: o smoke test de `.github/workflows/deploy-vps.yml` verifica `"method not allowed"`.

## Configuração

| Variável | Padrão | Uso |
|---|---|---|
| `UPSTREAM_RPC_URL` | `http://anvil:8545` | Nó JSON-RPC interno |
| `ALLOWED_ORIGINS` | vazio | Origens permitidas, separadas por vírgula |
| `PORT` | `8080` | Porta de escuta |

## Testes

```sh
cd docker/rpc-gateway && npm test   # node --test, sem dependências
```

`server.test.js` cobre encaminhamento, bloqueio de métodos administrativos e de conta, lotes, erros de corpo/método e CORS.

## Limitações

Sem autenticação e sem rate limit: qualquer origem permitida, ou um cliente sem `Origin`, pode fazer leituras e enviar transações já assinadas. O contrato continua sendo a autoridade sobre o que cada conta pode fazer.
