FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin ota
WORKDIR /app
COPY services/ota/server.py ./
USER ota
EXPOSE 3443
CMD ["python3", "server.py"]
