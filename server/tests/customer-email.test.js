import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CUSTOMER_EMAIL_PROVIDERS, checkCustomerEmail } from '../../shared/customer-email.js'

const INVALID = 'Enter a valid email address.'
const UNSUPPORTED = 'Please use a supported email provider.'

test('exactly the approved provider list, every family included', () => {
  assert.deepEqual([...CUSTOMER_EMAIL_PROVIDERS].sort(), [
    'aol.com', 'gmail.com', 'gmx.com', 'gmx.net', 'googlemail.com', 'hotmail.com', 'icloud.com', 'live.com', 'mac.com',
    'mail.com', 'me.com', 'msn.com', 'outlook.com', 'proton.me', 'protonmail.com', 'yahoo.ca', 'yahoo.co.uk',
    'yahoo.com', 'yahoo.com.au', 'yahoo.de', 'yahoo.fr', 'zoho.com',
  ])
  for (const domain of CUSTOMER_EMAIL_PROVIDERS) assert.deepEqual(checkCustomerEmail(`maya.saad@${domain}`), { email: `maya.saad@${domain}` }, domain)
})

test('the domain is lowercased, whitespace trimmed, and the local part kept as typed', () => {
  assert.deepEqual(checkCustomerEmail('Maya.Saad@GMAIL.COM'), { email: 'Maya.Saad@gmail.com' })
  assert.deepEqual(checkCustomerEmail('  maya+orders@Yahoo.Co.UK  '), { email: 'maya+orders@yahoo.co.uk' })
  assert.deepEqual(checkCustomerEmail('M@Proton.Me'), { email: 'M@proton.me' })
})

test('anything outside the list is refused: custom, business, made-up, typo, subdomain and lookalike domains', () => {
  for (const email of [
    'someone@asdad.com', 'owner@specialfindslb.com', 'person@company.com', 'person@university.edu', 'a@example.com',
    'user@gmial.com', 'user@gmail.co', 'user@gmail.com.lb', 'user@mail.gmail.com', 'user@gmailcom.com', 'user@ggmail.com',
    'user@outlook.fr', 'user@hotmail.co.uk', 'user@yahoo.com.lb', 'user@yahoo.es', 'user@icloud.co', 'user@protonmail.ch',
    'user@gmx.de', 'user@zoho.eu', 'user@aol.co.uk', 'user@mail.com.au', 'user@xn--gmail-9ta.com',
  ]) assert.deepEqual(checkCustomerEmail(email), { error: UNSUPPORTED }, email)
})

test('malformed addresses keep the syntax message, before any provider check', () => {
  for (const email of [
    '', '   ', 'maya', 'maya@', '@gmail.com', 'maya@gmail', 'maya@@gmail.com', 'maya@gmail..com', 'ma..ya@gmail.com', '.maya@gmail.com',
    'maya @gmail.com', 'maya@gmail.com,other@gmail.com', 'maya@gmail.com\n', 'maya@gmail.com\u0000', 'måya@gmail.com',
    `${'a'.repeat(65)}@gmail.com`, `${'a'.repeat(250)}@gmail.com`, null, undefined, 7, ['maya@gmail.com'], { email: 'maya@gmail.com' },
  ]) assert.deepEqual(checkCustomerEmail(email), { error: INVALID }, String(email))
})

test('control characters (tab, newline) are never trimmed into a valid address', () => {
  for (const email of ['maya@gmail.com\t', '\tmaya@gmail.com', 'maya@gmail.com\r\nBcc: x@gmail.com']) assert.deepEqual(checkCustomerEmail(email), { error: INVALID }, JSON.stringify(email))
})
