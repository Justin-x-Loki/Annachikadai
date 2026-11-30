# Annachikadai web: build the Expo static SPA, then serve it with nginx on port 3000.
# EXPO_PUBLIC_* values are inlined at build time (public values only, protected by RLS).
# With none set, the app still starts and shows a "Backend key not set" banner.

# ---- Build stage ----
FROM node:22-slim AS build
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
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 3000
CMD ["nginx", "-g", "daemon off;"]
