# Oracle Always Free: persistent-сервер, не serverless.
# loops() в engine.ts (лайв, конвейер аналитики, экспрессы, flush) запускаются
# сами при !SERVERLESS — поэтому SERVERLESS_MODE здесь НЕ выставляем.
FROM node:22-bookworm-slim

WORKDIR /app

# Зависимости отдельным слоем: пересборка кода не тянет npm ci заново
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

RUN npm run build

EXPOSE 3000
ENV HOSTNAME=0.0.0.0 PORT=3000 NODE_ENV=production

CMD ["npm", "run", "start"]
