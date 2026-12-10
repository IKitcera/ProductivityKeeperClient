FROM node:20 AS build
WORKDIR /app

# NOTE: only package.json is copied (not package-lock.json). npm's lockfile
# reconciliation crashes on this dependency graph ("Cannot read properties of
# null (reading 'children')"); a clean resolve from package.json alone works.
COPY package.json ./
RUN npm install --force
COPY . ./
RUN npm run build -- --configuration=production

FROM nginx:1.27-alpine AS final
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/productivity-keeper-client/browser /usr/share/nginx/html

EXPOSE 80
