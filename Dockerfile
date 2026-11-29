FROM python:3.12-slim
WORKDIR /app
COPY server.py index.html places.js ./
ENV PORT=8080 PYTHONUNBUFFERED=1
EXPOSE 8080
USER nobody
CMD ["python", "server.py"]
