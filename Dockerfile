
FROM node:20-alpine

WORKDIR /app

# Installa OpenSSL, necessario per Prisma
RUN apk add --no-cache openssl

# Installa le dipendenze
COPY package*.json ./
RUN npm ci

# Copia il progetto
COPY . .

# Build-time placeholder: Compose overrides DATABASE_URL with the real
# container connection at runtime.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/mediguard_db?schema=public"
ENV NEXT_TELEMETRY_DISABLED=1

# Genera Prisma Client
RUN npx prisma generate

# Compila Next.js
RUN npm run build

RUN addgroup -S -g 1001 mediguard && adduser -S -u 1001 -G mediguard mediguard \
    && chown -R mediguard:mediguard /app

ENV NODE_ENV=production
USER mediguard

EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && npm start"]
