import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { getConfig } from '../config.js'
import { createPool, withTransaction } from '../db/pool.js'
import {
  createAdmin,
  findAdminByEmail,
  findAdminByIdForUpdate,
  findAdminByUsername,
  updateAdmin,
} from '../repositories/adminRepository.js'
import { deleteSessionsForAdmin } from '../repositories/adminSessionRepository.js'
import { deletePasswordResetsForAdmin } from '../repositories/passwordResetRepository.js'
import { hashPassword } from '../security/password.js'
import { validateAdminInput, validateEmail, validateUsername } from '../validation/auth.js'

async function promptText(prompt) {
  const promptInterface = createInterface({ input: stdin, output: stdout })
  try {
    return await promptInterface.question(prompt)
  } finally {
    promptInterface.close()
  }
}

export async function saveAdmin(pool, { existing, input, passwordHash }) {
  return withTransaction(pool, async (client) => {
    if (!existing) return createAdmin(client, { ...input, passwordHash })
    const locked = await findAdminByIdForUpdate(client, existing.id)
    if (!locked) throw new Error('Admin no longer exists; run the command again.')
    const admin = await updateAdmin(client, locked.id, { ...input, passwordHash })
    await deleteSessionsForAdmin(client, locked.id)
    await deletePasswordResetsForAdmin(client, locked.id)
    return admin
  })
}

function promptHidden(prompt) {
  return new Promise((resolve, reject) => {
    let value = ''
    const finish = (error) => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      stdout.write('\n')
      if (error) reject(error)
      else resolve(value)
    }
    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') return finish()
        if (character === '\u0003') return finish(new Error('Cancelled.'))
        if (character === '\u007f' || character === '\b') value = Array.from(value).slice(0, -1).join('')
        else if (character >= ' ') value += character
      }
    }
    stdout.write(prompt)
    stdin.setRawMode(true)
    stdin.setEncoding('utf8')
    stdin.resume()
    stdin.on('data', onData)
  })
}

export async function runCreateAdmin() {
  if (!stdin.isTTY || !stdout.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('Admin creation requires an interactive terminal.')
  }

  const config = getConfig()
  const pool = createPool(config)
  try {
    const usernameInput = await promptText('Username: ')
    const username = validateUsername(usernameInput)
    if (!username) throw new Error('Username must be 3 to 32 letters, numbers, underscores, or hyphens.')
    const emailInput = await promptText('Email: ')
    const email = validateEmail(emailInput)
    if (!email) throw new Error('Enter a valid email address (maximum 254 characters).')
    const [existingByUsername, existingByEmail] = await Promise.all([
      findAdminByUsername(pool, username),
      findAdminByEmail(pool, email),
    ])
    if (existingByUsername && existingByEmail && existingByUsername.id !== existingByEmail.id) {
      throw new Error('Username and email belong to different Admin accounts.')
    }
    const existing = existingByUsername ?? existingByEmail
    if (existing) {
      const answer = (await promptText(`Admin ${existing.email} already exists. Update username, profile, password, and re-enable it? [y/N] `)).trim().toLowerCase()
      if (answer !== 'y' && answer !== 'yes') throw new Error('No changes made.')
    }

    const name = await promptText('Name: ')
    const password = await promptHidden('Password: ')
    const confirmation = await promptHidden('Confirm password: ')
    if (password !== confirmation) throw new Error('Passwords do not match.')
    const input = validateAdminInput({ username, email, name, password })
    const passwordHash = await hashPassword(input.password)

    const admin = await saveAdmin(pool, { existing, input, passwordHash })
    stdout.write(`Admin ${admin.name} is ready.\n`)
  } finally {
    await pool.end()
  }
}

const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href
if (entry === import.meta.url) {
  runCreateAdmin().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
