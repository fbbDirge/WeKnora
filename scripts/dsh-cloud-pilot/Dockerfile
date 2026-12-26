FROM public.ecr.aws/docker/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /opt/pilot
COPY package.json package-lock.json ./
COPY node_modules/ ./node_modules/
COPY --chown=node:node profile.json /home/node/.dsh/profiles/web/package.json
COPY runtime.patch.yml probe.mjs ./
ENV DSH_HOME=/home/node/.dsh HOME=/home/node \
    DSH_TELEMETRY_DISABLED=1 DSH_ENTERPRISE_MOBILE_ACCESS=false \
    DSH_ENTERPRISE_LOCK_EMPLOYEE_HOME=true DSH_ENTERPRISE_ALLOW_CUSTOM_ORIGIN=false \
    NODE_OPTIONS="--max-old-space-size=384"
RUN mkdir -p /home/node/workspace /home/node/.dsh/profiles/web/node_modules/@wxg-prc-cpg && \
    ln -s /opt/pilot/node_modules/@wxg-prc-cpg/dsh-enterprise-login \
      /home/node/.dsh/profiles/web/node_modules/@wxg-prc-cpg/dsh-enterprise-login && \
    chown -Rh node:node /home/node && chmod 700 /home/node
USER node
WORKDIR /home/node/workspace
ENTRYPOINT ["/usr/local/bin/node", "/opt/pilot/node_modules/@deepseek-ai/dsh/lib/bin.js"]
CMD ["--profile","web","--patch","/opt/pilot/runtime.patch.yml","--no-open","--host","127.0.0.1","--port","3080"]
