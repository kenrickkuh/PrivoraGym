FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
RUN mkdir -p /data && chown node:node /data
ENV DB_PATH=/data/privora.db UPLOADS_DIR=/data/uploads
USER node
EXPOSE 3000
VOLUME ["/data"]
CMD ["node", "server/index.js"]
