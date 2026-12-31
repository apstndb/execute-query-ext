# Both image indexes cover amd64 and arm64. Avoid a moving apt repository.
FROM gcr.io/distroless/base-debian13:nonroot@sha256:90ec1ffea069bc956aefca8e868eaf22db7126950e25fc63913c07a5c518ec75 AS data
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS runtime
COPY --from=data /usr/share/zoneinfo/ /usr/share/zoneinfo/
COPY --from=data /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN test -s /usr/share/zoneinfo/America/Los_Angeles && test -s /etc/ssl/certs/ca-certificates.crt

FROM runtime
COPY LICENSE LICENSE.googlesql LICENSE.emulator THIRD_PARTY_NOTICES GOOGLESQL_COMMIT EMULATOR_COMMIT VERSION /usr/share/doc/execute-query-ext/
COPY --chmod=0755 execute_query_ext /usr/local/bin/execute_query_ext
COPY --chmod=0755 spanner_ddl_inspector /usr/local/bin/spanner_ddl_inspector
USER 65532:65532
ENV HOME=/tmp
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/execute_query_ext"]
CMD ["--version"]
