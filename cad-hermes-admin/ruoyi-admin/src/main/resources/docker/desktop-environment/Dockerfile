FROM halv-cad-draft:local AS electron-runtime
USER root
COPY electron-v44.11.5-linux-x64.zip /tmp/electron.zip
RUN echo '765b846228245704d7796aaa8621b753cc5bbb9aec8d7ccd32c5fc268aa0348a  /tmp/electron.zip' | sha256sum -c - \
    && python3 -m zipfile -e /tmp/electron.zip /opt/halv/electron \
    && chmod 0755 /opt/halv/electron/electron

FROM halv-cad-draft:local

USER root
RUN apt-get update \
    && apt-get install --yes --no-install-recommends bubblewrap ripgrep libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d --owner=65534 --group=65534 /workspace

# Match Desktop's V8 wire format, which differs from standalone Node 24.
COPY --from=electron-runtime /opt/halv/electron /opt/halv/electron
COPY terminal.py /opt/halv/terminal.py
RUN ln -s /opt/halv/electron/electron /usr/local/bin/node
ENV ELECTRON_RUN_AS_NODE=1
RUN node -p 'process.versions.v8' && python3 -m omnicad --help

WORKDIR /workspace
USER 65534:65534
ENTRYPOINT []
