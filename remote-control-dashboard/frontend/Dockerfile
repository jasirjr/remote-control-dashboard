# Stage 1: Build the React application
FROM oven/bun:1 AS builder

WORKDIR /app

# Copy dependency files first
COPY package.json bun.lock* ./

# Install dependencies
RUN bun install --frozen-lockfile

# Copy application source
COPY . .

# Build Vite application
RUN bun run build


# Stage 2: Serve using unprivileged Nginx
FROM nginx/nginx-unprivileged:stable-alpine

# Copy Vite production build
COPY --from=builder /app/dist /usr/share/nginx/html

# Copy custom Nginx configuration
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080
