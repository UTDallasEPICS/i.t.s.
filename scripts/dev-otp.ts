import 'dotenv/config'
import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const database = process.env.DATABASE_URL
const authUrl = process.env.BETTER_AUTH_URL

if (process.env.NODE_ENV !== 'development') {
  throw new Error('OTP lookup requires NODE_ENV=development.')
}
if (!database) throw new Error('Set DATABASE_URL to the local development SQLite file.')
if (!authUrl || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(authUrl).hostname)) {
  throw new Error('OTP lookup requires a localhost BETTER_AUTH_URL.')
}

const path = resolve(database.replace(/^file:/, ''))
if (!existsSync(path)) throw new Error('Development database does not exist.')
const db = new Database(path, { readonly: true, fileMustExist: true })
try {
  const row = db.prepare(`
    SELECT identifier, value, createdAt, expiresAt FROM verification
    WHERE identifier LIKE 'sign-in-otp-%'
    ORDER BY createdAt DESC, rowid DESC LIMIT 1
  `).get() as { identifier: string, value: string, createdAt: number, expiresAt: number } | undefined
  if (!row) throw new Error('No sign-in code found.')
  const code = row.value.split(':')[0]
  if (!code || !/^\d{6}$/.test(code)) throw new Error('Stored OTP is not a plaintext six-digit code.')
  const expiresAt = new Date(row.expiresAt * 1000)
  console.log(`Email: ${row.identifier.replace(/^sign-in-otp-/, '')}`)
  console.log(`Created: ${new Date(row.createdAt * 1000).toISOString()}`)
  console.log(`Code: ${code}`)
  console.log(`Expires: ${expiresAt.toISOString()}${row.expiresAt * 1000 <= Date.now() ? ' (expired)' : ''}`)
} finally {
  db.close()
}
