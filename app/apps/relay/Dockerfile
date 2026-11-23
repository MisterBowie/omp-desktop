# Modified by OMP Desktop, 2026-11-22. Apache-2.0.
FROM hexpm/elixir:1.20.2-erlang-29.0.2-debian-bookworm-20260623-slim AS toolchain
WORKDIR /work
RUN mix local.hex --force && mix local.rebar --force

FROM toolchain AS build
WORKDIR /app
ENV MIX_ENV=prod
COPY mix.exs mix.lock ./
RUN mix deps.get --only prod
COPY config config
COPY lib lib
RUN mix compile && mix release

FROM debian:bookworm-slim
LABEL org.opencontainers.image.licenses="Apache-2.0"
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libsctp1 openssl ca-certificates util-linux && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/_build/prod/rel/paseo_relay ./
VOLUME ["/var/lib/omp-relay"]
ENV OMP_RELAY_STORE_DIR=/var/lib/omp-relay \
    ERL_CRASH_DUMP=/dev/null \
    HOME=/app \
    PASEO_RELAY_HOST=0.0.0.0 \
    PASEO_RELAY_PORT=4000 \
    PASEO_RELAY_DRAIN=false
EXPOSE 4000
COPY LICENSE UPSTREAM.md /usr/share/doc/omp-relay/
COPY entrypoint.sh /app/entrypoint.sh
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["start"]
