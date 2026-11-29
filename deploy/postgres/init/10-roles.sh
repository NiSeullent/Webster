#!/bin/sh
# Runs once, when the Postgres volume is initialised (docker-entrypoint-initdb.d).
#
# Roles (docs/ops/security.md):
#   $POSTGRES_USER          superuser, used only by this script and by operators;
#   $POSTGRES_OWNER_USER    owns the schema and runs migrations (`webster migrate up`); not a superuser;
#   $POSTGRES_APP_USER      the running server: DML only (no DDL, no TRUNCATE, cannot disable triggers), so the
#                           append-only audit log and immutable versions are enforced against the application (D-9.1).
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner="$POSTGRES_OWNER_USER" -v owner_pw="$POSTGRES_OWNER_PASSWORD" \
  -v app="$POSTGRES_APP_USER" -v app_pw="$POSTGRES_APP_PASSWORD" -v db="$POSTGRES_DB" <<'EOSQL'
CREATE ROLE :"owner" LOGIN PASSWORD :'owner_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE :"app" LOGIN PASSWORD :'app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"db" OWNER TO :"owner";
ALTER SCHEMA public OWNER TO :"owner";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app";
-- Extensions need elevated rights on some installations; pre-create them (data-model.md D-1.7).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
-- Everything the owner creates later (migrations) is usable — but not alterable — by the app role.
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO :"app";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO :"app";
EOSQL
