FROM python:3.11-slim
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 update \
    && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
COPY --from=omnicad-wheel omnicad_skill-1.3.0-py3-none-any.whl /tmp/
RUN pip install --no-cache-dir /tmp/omnicad_skill-1.3.0-py3-none-any.whl \
    && rm /tmp/omnicad_skill-1.3.0-py3-none-any.whl
COPY scripts/draft_dxf.py isolation/run_draft.py /opt/halv/
USER 65534:65534
ENTRYPOINT ["python", "/opt/halv/run_draft.py"]
