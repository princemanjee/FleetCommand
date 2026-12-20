#!/bin/bash
# Exact row count of every table (all schemas except pg_catalog/information_schema) in a supabase db container.
# Usage: rowcounts.sh <container>   -> prints "schema.table<TAB>count" sorted, then a TOTAL line.
set -euo pipefail
c="$1"
docker exec -i "$c" psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 -c "
DO \$\$ DECLARE r record; n bigint; BEGIN
  CREATE TEMP TABLE _rc(t text, n bigint);
  FOR r IN SELECT schemaname s, tablename t FROM pg_tables
           WHERE schemaname NOT IN ('pg_catalog','information_schema')
             AND schemaname NOT LIKE 'pg_temp%' AND schemaname NOT LIKE 'pg_toast%' LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I', r.s, r.t) INTO n;
    INSERT INTO _rc VALUES (r.s || '.' || r.t, n);
  END LOOP; END \$\$;
SELECT t || E'\t' || n FROM _rc ORDER BY t;
SELECT 'TOTAL' || E'\t' || sum(n) FROM _rc;" | grep -v '^DO$'
