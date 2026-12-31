FROM node:22-alpine
LABEL org.opencontainers.image.title="@sheetpress/mcp@1.0.2"
WORKDIR /app
COPY package.json ./
COPY packages ./packages
RUN npm install --omit=dev --ignore-scripts && npm cache clean --force
USER node
WORKDIR /home/node
ENTRYPOINT ["node", "/app/packages/mcp-server/bin/sheetpress-mcp.js"]
