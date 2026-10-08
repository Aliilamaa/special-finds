\set ON_ERROR_STOP on

SELECT 'CREATE ROLE sf_dev LOGIN'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'sf_dev')
\gexec

SELECT 'CREATE ROLE sf_test LOGIN'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'sf_test')
\gexec

\echo Set a local password for sf_dev. Input is hidden and is not stored by this script.
\password sf_dev
\echo Set a different local password for sf_test. Input is hidden and is not stored by this script.
\password sf_test

SELECT 'CREATE DATABASE special_finds_dev OWNER sf_dev'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'special_finds_dev')
\gexec

SELECT 'CREATE DATABASE special_finds_test OWNER sf_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'special_finds_test')
\gexec

ALTER DATABASE special_finds_dev OWNER TO sf_dev;
ALTER DATABASE special_finds_test OWNER TO sf_test;

REVOKE ALL ON DATABASE special_finds_dev FROM PUBLIC;
REVOKE ALL ON DATABASE special_finds_test FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE special_finds_dev TO sf_dev;
GRANT CONNECT, TEMPORARY ON DATABASE special_finds_test TO sf_test;
REVOKE ALL ON DATABASE special_finds_dev FROM sf_test;
REVOKE ALL ON DATABASE special_finds_test FROM sf_dev;

\echo Local roles and databases are ready.
