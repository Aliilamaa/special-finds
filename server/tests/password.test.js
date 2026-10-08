import assert from 'node:assert/strict'
import test from 'node:test'
import { hashPassword, verifyPassword } from '../security/password.js'
import { validateAdminInput } from '../validation/auth.js'

test('scrypt hashes use random salts and verify with constant-time comparison', async () => {
  const first = await hashPassword('correct horse battery staple')
  const second = await hashPassword('correct horse battery staple')
  assert.match(first, /^scrypt\$N=131072,r=8,p=1,keylen=64\$/)
  assert.notEqual(first, second)
  assert.equal(await verifyPassword('correct horse battery staple', first), true)
  assert.equal(await verifyPassword('wrong password', first), false)
})

test('malformed password hashes fail closed', async () => {
  assert.equal(await verifyPassword('anything', 'scrypt$broken'), false)
  assert.equal(await verifyPassword('anything', null), false)
})

test('Admin creation accepts passphrases and enforces the length policy', () => {
  const input = validateAdminInput({
    username: ' Khadija_Eldor ',
    email: ' Admin@Example.com ',
    name: ' Khadija Eldor ',
    password: 'a long passphrase',
  })
  assert.equal(input.username, 'khadija_eldor')
  assert.equal(input.email, 'admin@example.com')
  assert.throws(
    () => validateAdminInput({ username: 'khadija', email: 'admin@example.com', name: 'Khadija', password: 'too short' }),
    /12 to 1024/,
  )
  for (const username of ['ab', 'a'.repeat(33), 'has space', 'naïve']) {
    assert.throws(
      () => validateAdminInput({ username, email: 'admin@example.com', name: 'Khadija', password: 'a long passphrase' }),
      /Username must be/,
    )
  }
})
