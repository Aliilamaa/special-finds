import pg from 'pg'

const { escapeIdentifier: quote } = pg

export const RUNTIME_ROLE = 'sf_runtime'

const S = 'SELECT', I = 'INSERT', U = 'UPDATE', D = 'DELETE'

// The staging runtime role's exact rights (security sweep B3.2), the single source for reconcile and verify.
// Every relation in the public schema must be listed, so a migration that adds one updates this map in the
// same change; otherwise staging migrate, bootstrap and runtime startup refuse.
export const RUNTIME_PRIVILEGES = Object.freeze({
  tables: {
    admins: [S, U], // login, account, password; FOR UPDATE needs UPDATE. Admins are created by admin:create.
    admin_sessions: [S, I, U, D],
    admin_notifications: [S, I, U, D],
    admin_password_resets: [S, I, U, D],
    categories: [S, I, U, D],
    brands: [S, I, U, D],
    products: [S, I, U, D],
    media_files: [S, I, U, D],
    // The editor archives these; deletes cascade from products (foreign-key actions run as the table owner).
    product_media: [S, I, U],
    product_options: [S, I, U],
    product_option_values: [S, I, U],
    product_variants: [S, I, U],
    product_save_operations: [S, I, U, D],
    product_save_stage_media: [S, I, U, D],
    product_save_storage_attempts: [S, I, U, D],
    variant_option_values: [S, I, D],
    sku_registry: [S, I, D], // written by triggers, which run with the caller's rights
    orders: [S, I, U],
    // Append-only ledgers and history.
    order_items: [S, I],
    order_status_history: [S, I],
    payment_transactions: [S, I],
    stock_movements: [S, I],
    content_versions: [S, I],
    homepage_pictures: [S, I, U, D],
    email_outbox: [S, I, U],
    store_settings: [S, U],
    variant_stock: [S], // view
    deployment_environment: [S], // only the bootstrap script inserts the marker
    security_events: [S, I], // append-only (trigger); read by the Admin security card
    schema_migrations: [], // migration role only
  },
  // Identity sequences need nothing (the runtime-role tests prove it); any other sequence must be listed.
  sequences: { order_number_seq: ['USAGE'] },
  // Pure SQL helpers the app calls (022): each must exist, be IMMUTABLE and not SECURITY DEFINER; the role gets EXECUTE.
  helpers: ['order_contact_email'],
})

/**
 * The runtime role's own settings (security sweep R10, WP4): a runaway query, a lock wait or an abandoned transaction
 * ends instead of holding the small pool. App transactions do no hashing or network calls inside, and the slowest
 * Admin queries take well under a second. Exactly these, nothing else (a search_path override would change what
 * every unqualified name means).
 */
export const RUNTIME_ROLE_SETTINGS = Object.freeze({
  statement_timeout: '15s',
  lock_timeout: '5s',
  idle_in_transaction_session_timeout: '60s',
})

const TABLE_PRIVILEGES = [S, I, U, D, 'TRUNCATE', 'REFERENCES', 'TRIGGER']
// Column grants exist only for these; has_any_column_privilege also sees table-level grants.
const COLUMN_PRIVILEGES = new Set([S, I, U, 'REFERENCES'])
const SEQUENCE_PRIVILEGES = ['USAGE', S, U]
const RELATIONS = `
  SELECT c.relname, c.relkind = 'S' AS is_sequence,
    EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i') AS is_identity
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') ORDER BY c.relname`

/**
 * Makes the role's grants exactly the matrix, inside the caller's transaction (operator only).
 * REVOKE ALL removes privileges and grant options alike, on a table its column grants too, and CASCADE also
 * removes anything the role passed on with a grant option. Only the operator's own grants can be revoked;
 * verify reports any other grantor's and the callers refuse. Ownership, memberships, attributes and default
 * privileges are never changed here either.
 */
export async function reconcileRuntimePrivileges(client, { role = RUNTIME_ROLE, privileges = RUNTIME_PRIVILEGES } = {}) {
  const grantee = quote(role)
  const relations = (await client.query(RELATIONS)).rows
  const database = quote((await client.query('SELECT current_database() AS name')).rows[0].name)
  const statements = [
    ...relations.map(({ relname, is_sequence }) => `REVOKE ALL ON ${is_sequence ? 'SEQUENCE' : 'TABLE'} public.${quote(relname)} FROM PUBLIC, ${grantee} CASCADE`),
    `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM ${grantee} CASCADE`, // PUBLIC's EXECUTE stays (accepted default)
    `REVOKE ALL ON SCHEMA public FROM ${grantee} CASCADE`,
    'REVOKE CREATE ON SCHEMA public FROM PUBLIC CASCADE',
    `REVOKE ALL ON DATABASE ${database} FROM ${grantee} CASCADE`,
    `REVOKE CREATE ON DATABASE ${database} FROM PUBLIC CASCADE`,
    `GRANT CONNECT ON DATABASE ${database} TO ${grantee}`,
    `GRANT USAGE ON SCHEMA public TO ${grantee}`,
    ...Object.entries(privileges.tables).filter(([, granted]) => granted.length).map(([name, granted]) => `GRANT ${granted.join(', ')} ON TABLE public.${quote(name)} TO ${grantee}`),
    ...Object.entries(privileges.sequences).map(([name, granted]) => `GRANT ${granted.join(', ')} ON SEQUENCE public.${quote(name)} TO ${grantee}`),
    ...(privileges.helpers ?? []).map((name) => `GRANT EXECUTE ON FUNCTION public.${quote(name)} TO ${grantee}`),
    // Role settings: reset everything, then exactly RUNTIME_ROLE_SETTINGS (a per-database override is refused by verify).
    `ALTER ROLE ${grantee} RESET ALL`,
    `ALTER ROLE ${grantee} IN DATABASE ${database} RESET ALL`,
    ...Object.entries(RUNTIME_ROLE_SETTINGS).map(([name, value]) => `ALTER ROLE ${grantee} SET ${name} = ${pg.escapeLiteral(value)}`),
  ]
  await client.query(statements.join(';\n'))
}

// The role's settings must be exactly RUNTIME_ROLE_SETTINGS, with no override for this database (which would win).
export async function roleSettingProblems(db, { role = RUNTIME_ROLE } = {}) {
  const rows = (await db.query(
    `SELECT setdatabase <> 0 AS per_database, setconfig FROM pg_db_role_setting
     WHERE setrole = (SELECT oid FROM pg_roles WHERE rolname = $1) AND setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))`,
    [role],
  )).rows
  const problems = rows.filter((row) => row.per_database).map(() => `role ${role} has a per-database setting override`)
  const actual = Object.fromEntries((rows.find((row) => !row.per_database)?.setconfig ?? []).map((entry) => entry.split(/=(.*)/s, 2)))
  for (const [name, value] of Object.entries(RUNTIME_ROLE_SETTINGS)) if (actual[name] !== value) problems.push(`role ${role} ${name} is ${actual[name] ?? 'unset'}, not ${value}`)
  for (const name of Object.keys(actual)) if (!(name in RUNTIME_ROLE_SETTINGS)) problems.push(`role ${role} has an unexpected setting ${name}`)
  return problems
}

// Attributes, memberships and ownership anywhere in the cluster: what no grant can fix. null: no such role.
export async function runtimeRoleProblems(db, { role = RUNTIME_ROLE, requireLogin = true } = {}) {
  const row = (await db.query(`
    SELECT r.oid, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolcanlogin,
      ARRAY(SELECT g.rolname::text FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid ORDER BY 1) AS member_of,
      (SELECT count(*)::int FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o') AS owned
    FROM pg_roles r WHERE r.rolname = $1`, [role])).rows[0]
  if (!row) return null
  const problems = []
  for (const attribute of ['rolsuper', 'rolcreaterole', 'rolcreatedb', 'rolreplication', 'rolbypassrls']) {
    if (row[attribute]) problems.push(`role ${role} has ${attribute.slice(3).toUpperCase()}`)
  }
  if (requireLogin && !row.rolcanlogin) problems.push(`role ${role} cannot log in`)
  for (const group of row.member_of) problems.push(`role ${role} is a member of ${group}`)
  if (row.owned) problems.push(`role ${role} owns ${row.owned} object(s)`)
  return problems
}

// Default privileges in this database that would hand future objects to the role or to PUBLIC.
export async function defaultPrivilegeProblems(db, { role = RUNTIME_ROLE } = {}) {
  const { count } = (await db.query(
    'SELECT count(*)::int AS count FROM pg_default_acl d, aclexplode(d.defaclacl) a WHERE a.grantee = 0 OR a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)',
    [role],
  )).rows[0]
  return count ? [`${count} default privilege(s) grant to ${role} or PUBLIC`] : []
}

/**
 * Read-only catalog comparison of the role's EFFECTIVE rights (PUBLIC grants, inherited memberships and
 * other grantors included) with the matrix. Returns a sorted list of differences; empty means exact.
 * Required table rights are table-level (a column grant does not satisfy them); a forbidden right must
 * not exist on the table or on any column. No right may carry a grant option, at any level.
 */
export async function verifyRuntimePrivileges(db, { role = RUNTIME_ROLE, requireLogin = true, privileges = RUNTIME_PRIVILEGES } = {}) {
  const problems = await runtimeRoleProblems(db, { role, requireLogin })
  if (!problems) return [`role ${role} does not exist`]
  problems.push(...await defaultPrivilegeProblems(db, { role }))
  problems.push(...await roleSettingProblems(db, { role }))

  const maintain = Number((await db.query("SELECT current_setting('server_version_num') AS version")).rows[0].version) >= 170000
  const tableKinds = maintain ? [...TABLE_PRIVILEGES, 'MAINTAIN'] : TABLE_PRIVILEGES
  const relations = (await db.query(RELATIONS)).rows
  const rights = (await db.query(`
    SELECT c.relname, p.privilege, has_table_privilege($1, c.oid, p.privilege) AS table_level,
      CASE WHEN p.privilege = ANY ($3::text[]) THEN has_any_column_privilege($1, c.oid, p.privilege) END AS any_column,
      has_table_privilege($1, c.oid, p.privilege || ' WITH GRANT OPTION') AS table_grant,
      CASE WHEN p.privilege = ANY ($3::text[]) THEN has_any_column_privilege($1, c.oid, p.privilege || ' WITH GRANT OPTION') END AS any_column_grant
    FROM pg_class c CROSS JOIN unnest($2::text[]) AS p(privilege)
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    UNION ALL
    SELECT c.relname, p.privilege, has_sequence_privilege($1, c.oid, p.privilege), NULL, has_sequence_privilege($1, c.oid, p.privilege || ' WITH GRANT OPTION'), NULL
    FROM pg_class c CROSS JOIN unnest($4::text[]) AS p(privilege)
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'`,
  [role, tableKinds, [...COLUMN_PRIVILEGES], SEQUENCE_PRIVILEGES])).rows

  const expected = new Map()
  for (const { relname, is_sequence, is_identity } of relations) {
    const granted = is_sequence ? privileges.sequences[relname] ?? (is_identity ? [] : undefined) : privileges.tables[relname]
    if (granted) expected.set(relname, granted)
    else problems.push(`${is_sequence ? 'sequence' : 'relation'} ${relname} is not in the runtime privilege matrix`)
  }
  for (const name of [...Object.keys(privileges.tables), ...Object.keys(privileges.sequences)]) {
    if (!relations.some((relation) => relation.relname === name)) problems.push(`relation ${name} is missing`)
  }
  const columnOnly = (columns, table) => (columns && !table ? ' (column grant)' : '')
  for (const { relname, privilege, table_level, any_column, table_grant, any_column_grant } of rights) {
    const granted = expected.get(relname)
    if (!granted) continue
    if (granted.includes(privilege)) {
      if (!table_level) problems.push(`${role} lacks ${privilege} on ${relname}`)
    } else if (any_column ?? table_level) {
      problems.push(`${role} has ${privilege} on ${relname}${columnOnly(any_column, table_level)}`)
    }
    if (any_column_grant ?? table_grant) problems.push(`${role} can grant ${privilege} on ${relname}${columnOnly(any_column_grant, table_grant)}`)
  }

  const access = (await db.query(`SELECT has_schema_privilege($1, 'public', 'USAGE') AS usage, has_schema_privilege($1, 'public', 'CREATE') AS create_schema,
    has_schema_privilege($1, 'public', 'USAGE WITH GRANT OPTION') AS grant_usage,
    has_database_privilege($1, current_database(), 'CONNECT') AS connect, has_database_privilege($1, current_database(), 'CREATE') AS create_database,
    has_database_privilege($1, current_database(), 'CONNECT WITH GRANT OPTION') OR has_database_privilege($1, current_database(), 'TEMPORARY WITH GRANT OPTION') AS grant_database`, [role])).rows[0]
  if (!access.usage) problems.push(`${role} lacks USAGE on schema public`)
  if (access.create_schema) problems.push(`${role} has CREATE on schema public`)
  if (access.grant_usage) problems.push(`${role} can grant USAGE on schema public`)
  if (!access.connect) problems.push(`${role} lacks CONNECT on the database`)
  if (access.create_database) problems.push(`${role} has CREATE on the database`)
  if (access.grant_database) problems.push(`${role} can grant CONNECT or TEMPORARY on the database`)

  // Every app function is a trigger function (callable only as a trigger) or a listed immutable helper, and none is
  // SECURITY DEFINER. PUBLIC's EXECUTE on them, and PUBLIC's CONNECT and TEMPORARY on the database, are accepted defaults.
  const helpers = new Set(privileges.helpers ?? [])
  const functions = (await db.query(`SELECT proname, prorettype = 'trigger'::regtype AS is_trigger, prosecdef, provolatile = 'i' AS immutable,
    has_function_privilege($1, oid, 'EXECUTE') AS execute, has_function_privilege($1, oid, 'EXECUTE WITH GRANT OPTION') AS grant_execute
    FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`, [role])).rows
  for (const name of helpers) if (!functions.some((fn) => fn.proname === name)) problems.push(`helper function ${name} is missing`)
  for (const fn of functions) {
    if (helpers.has(fn.proname)) {
      if (!fn.immutable) problems.push(`helper function ${fn.proname} is not IMMUTABLE`)
      if (!fn.execute) problems.push(`${role} lacks EXECUTE on function ${fn.proname}`)
    } else if (!fn.is_trigger) problems.push(`function ${fn.proname} is not a trigger function or a listed helper`)
    if (fn.prosecdef) problems.push(`function ${fn.proname} is SECURITY DEFINER`)
    if (fn.grant_execute) problems.push(`${role} can grant EXECUTE on function ${fn.proname}`)
  }
  return problems.sort()
}
