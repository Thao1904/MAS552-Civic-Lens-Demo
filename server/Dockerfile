# The Civic Lens backend on Cloud Run (.github/workflows/deploy-backend.yml builds this).
# The API keys are not in the image: Cloud Run mounts them from Secret Manager under /secrets
# (server/keys.py reads them there).
FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py ./

ENV CIVIC_LENS_SECRETS_DIR=/secrets \
    PYTHONUNBUFFERED=1

# Cloud Run says which port to listen on in $PORT
CMD exec uvicorn app:app --host 0.0.0.0 --port ${PORT:-8080}
