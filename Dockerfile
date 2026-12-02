# Multi-stage production build
FROM node:20-alpine AS builder

WORKDIR /app

# Copy package definitions
COPY client/package*.json ./client/
COPY server/package*.json ./server/

# Install dependencies
RUN cd client && npm ci
RUN cd server && npm ci

# Copy source files
COPY client/ ./client/
COPY server/ ./server/

# Build client and server
RUN cd client && npm run build
RUN cd server && npm run build

# Production runner
FROM node:20-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

# Copy server package & install production deps only
COPY server/package*.json ./
RUN npm ci --omit=dev

# Copy compiled server code
COPY --from=builder /app/server/dist ./dist

# Copy compiled client assets for SPA serving
COPY --from=builder /app/client/dist ../client/dist

# Copy SQL setup scripts for one-click database onboarding
COPY DdlHistory.sql ../DdlHistory.sql
COPY sql/ ../sql/

EXPOSE 4000

CMD ["node", "dist/index.js"]
