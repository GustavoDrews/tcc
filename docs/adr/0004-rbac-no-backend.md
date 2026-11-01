# ADR 0004: RBAC estático, aplicado no backend

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Três perfis com necessidades diferentes. Esconder botões não é segurança.

## Decisão

Perfis e permissões vivem em código (`security/rbac.py`), com listas **explícitas** por papel e negar por padrão; cada rota declara a permissão; a API devolve a lista em `/auth/me` e a interface só a consome. Um teste percorre todas as rotas. A matriz está documentada e conferida por teste.

## Consequências

- Mudar permissões exige deploy (aceitável para três perfis); ganha-se auditabilidade e testes exaustivos.
- Gerente e Funcionário diferem principalmente nas operações corretivas (cancelar cobrança, ativar/desativar, regularizar violação, trocar cliente, corrigir versão), que só o Gerente e o Administrador fazem.
- Tarifa continua exclusiva do Administrador **e** do owner (assinada no navegador).
