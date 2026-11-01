# ADR 0002: Autenticação do funcionário fora da blockchain

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

O portal só abria para a carteira igual a `owner()`. O "gate" era cosmético (as leituras são públicas e quem barra as escritas é o contrato), não havia identidade de pessoa, e toda escrita saía com a chave do owner no navegador. Não há como saber **qual funcionário** fez o quê.

## Decisão

Autenticar pessoas por **usuário e senha** no backend, com perfis (Administrador, Gerente, Funcionário). Usuário e carteira são identidades independentes: `users` não tem coluna de carteira. O contrato continua sendo a autoridade sobre o que uma conta on-chain pode fazer.

## Consequências

- Cada operação tem autor, parâmetros e transação (`chain_operations`).
- Ser Administrador no portal não torna ninguém owner do contrato, nem o contrário.
- O dApp do Cliente segue usando só a carteira do cliente e não muda.
- Os dados de leitura on-chain continuam públicos: o RBAC de leitura é só organização (`docs/autenticacao-rbac.md` §6).
