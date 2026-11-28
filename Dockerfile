# Community360: imagen de producción (Railway usa este Dockerfile en lugar de adivinar el lenguaje).
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

# Dependencias primero (aprovecha la caché de capas); solo las de producción
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Código de la app (lo que excluye .dockerignore no entra)
COPY . .

# Sin privilegios de administrador dentro del contenedor
USER node

# El puerto lo asigna Railway mediante la variable PORT; la app ya la lee
CMD ["node", "src/index.js"]
