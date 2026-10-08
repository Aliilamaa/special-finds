export class DatabaseSafetyError extends Error {
  constructor(message) {
    super(message)
    this.name = 'DatabaseSafetyError'
  }
}

export async function currentDatabase(db) {
  const result = await db.query('SELECT current_database() AS name')
  const name = result.rows[0]?.name
  if (!name) throw new DatabaseSafetyError('Could not verify the current database.')
  return name
}

export async function assertTestDatabase(db) {
  const name = await currentDatabase(db)
  if (!name.endsWith('_test')) {
    throw new DatabaseSafetyError('Destructive test operations require a database whose name ends in _test.')
  }
  return name
}

export async function assertResetDatabase(db, nodeEnv) {
  if (nodeEnv === 'production') throw new DatabaseSafetyError('Database reset is disabled in production.')
  const name = await currentDatabase(db)
  if (!name.endsWith('_dev') && !name.endsWith('_test')) {
    throw new DatabaseSafetyError('Database reset requires a database whose name ends in _dev or _test.')
  }
  return name
}
