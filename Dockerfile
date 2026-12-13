# Annachikadai web: build the Expo static SPA, then serve it with nginx on port 3000.
# EXPO_PUBLIC_* values are inlined at build time (public values only, protected by RLS).
# With none set, the app still starts and shows a "Backend key not set" banner.

# ---- Build stage ----
FROM node:22.23-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG EXPO_PUBLIC_SUPABASE_URL=""
ARG EXPO_PUBLIC_SUPABASE_ANON_KEY=""
ARG EXPO_PUBLIC_SUPABASE_REGION=""
ARG EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX=""
ARG EXPO_PUBLIC_DEMO_OWNER_PASSWORD=""
ENV EXPO_PUBLIC_SUPABASE_URL=$EXPO_PUBLIC_SUPABASE_URL \
    EXPO_PUBLIC_SUPABASE_ANON_KEY=$EXPO_PUBLIC_SUPABASE_ANON_KEY \
    EXPO_PUBLIC_SUPABASE_REGION=$EXPO_PUBLIC_SUPABASE_REGION \
    EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX=$EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX \
    EXPO_PUBLIC_DEMO_OWNER_PASSWORD=$EXPO_PUBLIC_DEMO_OWNER_PASSWORD \
    CI=1

RUN npx expo export -p web

# ---- Run stage ----
FROM nginx:1.28-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 3000
# busybox wget ships with the alpine image; 127.0.0.1 avoids an IPv6 localhost surprise.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:3000/ || exit 1
CMD ["nginx", "-g", "daemon off;"]
