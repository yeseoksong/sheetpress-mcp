FROM node:22-alpine
RUN npm install -g @sheetpress/mcp@1.0.0 && npm cache clean --force
USER node
WORKDIR /home/node
ENTRYPOINT ["sheetpress-mcp"]
