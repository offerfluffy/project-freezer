# One image for both the backend and the simulator (compose picks the command).

# --- build: compile TypeScript with dev dependencies ---
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# --- runtime: compiled JS, production dependencies, SQL schema; runs as non-root ---
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY sql ./sql
COPY public ./public
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
