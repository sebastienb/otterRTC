FROM node:25-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

EXPOSE 3000

CMD ["node", "dist/src/index.js", "server", "--host", "0.0.0.0", "--port", "3000"]
