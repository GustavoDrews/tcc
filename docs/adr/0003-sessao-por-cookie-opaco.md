# ADR 0003: Sessão por cookie opaco, CSRF e origem exata

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Precisamos de sessão revogável, que sobreviva a vazamento do banco e que não fique ao alcance de JavaScript. Os hosts `client.` e `distributor.` são do mesmo *site*, então `SameSite=Strict` sozinho não protege contra pedidos vindos do irmão.

## Decisão

Token opaco de 256 bits em cookie `HttpOnly`, `SameSite=Strict`, `Secure` e prefixo `__Host-` em produção; o banco guarda só o SHA-256. Expiração ociosa de 30 min e absoluta de 8 h. CSRF por token derivado do cookie por HMAC (nada gravado) + `Origin` **exato** obrigatório em escritas + `Sec-Fetch-Site`. O dApp e a API ficam na mesma origem (proxy), sem CORS. Senhas em Argon2id; limite de tentativas por par usuário+IP e por IP; respostas idênticas para usuário inexistente.

## Consequências

- Nada de token em `localStorage`; revogação imediata (desativar derruba a sessão).
- JWT foi descartado: revogar e expirar por inatividade exigiria estado de qualquer forma.
- Sem MFA nem recuperação por e-mail (roadmap).
