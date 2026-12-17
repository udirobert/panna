FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp/panna OPENBLAS_NUM_THREADS=1 PANNA_MODAL=0 \
    PANNA_INGEST_CACHE_DIR=/data/ingest
WORKDIR /app
COPY requirements-kickoff.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements-kickoff.txt \
    "claude-agent-sdk==0.2.198" "modal==1.7.1"
COPY src/ ./src/
USER 1000:1000
EXPOSE 8101
CMD ["python", "-m", "uvicorn", "src.api.kickoff_site:app", "--host", "0.0.0.0", "--port", "8101", "--no-proxy-headers", "--no-access-log", "--limit-concurrency", "32"]
