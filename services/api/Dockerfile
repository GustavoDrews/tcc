# Build com contexto na raiz do repositório (a ABI do contrato vem de packages/abi).
FROM python:3.13-slim AS build
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PIP_DISABLE_PIP_VERSION_CHECK=1
RUN pip install --no-cache-dir uv==0.12.3
WORKDIR /app
# Dependências primeiro: a camada só é refeita quando o uv.lock muda.
COPY services/api/pyproject.toml services/api/uv.lock services/api/README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY services/api/src ./src
RUN uv sync --frozen --no-dev

FROM python:3.13-slim
RUN useradd --system --uid 10001 --no-create-home api
WORKDIR /app
COPY --from=build /app /app
COPY services/api/alembic.ini ./alembic.ini
COPY services/api/migrations ./migrations
COPY packages/abi/RegistroEnergia.json ./abi/RegistroEnergia.json
ENV PATH="/app/.venv/bin:$PATH" API_CAMINHO_ABI=/app/abi/RegistroEnergia.json PYTHONUNBUFFERED=1
USER api
EXPOSE 8000
# O IP do cliente vem de `API_SALTOS_PROXY_CONFIAVEIS` (X-Forwarded-For), não do uvicorn.
CMD ["uvicorn", "tcc_api.main:criar_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers", "--no-server-header"]
