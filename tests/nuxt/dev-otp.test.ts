// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

let directory: string
let path: string

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'its-dev-otp-test-'))
  path = join(directory, 'test.db')
  const db = new Database(path)
  db.exec('CREATE TABLE verification (identifier TEXT, value TEXT, createdAt INTEGER, expiresAt INTEGER)')
  const insert = db.prepare('INSERT INTO verification VALUES (?, ?, ?, ?)')
  insert.run('sign-in-otp-person@example.com', '123456:0', 1700000000, 1700000300)
  insert.run('sign-in-otp-person@example.com', '654321:1', 1700000600, 1700000900)
  insert.run('sign-in-otp-other@example.com', '999999:0', 1700000700, 1700000900)
  insert.run('email-verification-otp-person@example.com', '777777:0', 1700000800, 1700000900)
  db.close()
})

afterAll(() => rmSync(directory, { recursive: true, force: true }))

function run(env: Record<string, string>) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/dev-otp.ts'], {
    encoding: 'utf8', env: { ...process.env, DATABASE_URL: `file:${path}`, BETTER_AUTH_URL: 'http://localhost:3000', ...env },
  })
}

describe('development OTP lookup', () => {
  it('shows the latest sign-in code with its email and creation time', () => {
    const result = run({ NODE_ENV: 'development' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Email: other@example.com')
    expect(result.stdout).toContain('Code: 999999')
    expect(result.stdout).toContain(new Date(1700000700 * 1000).toISOString())
    expect(result.stdout).not.toContain('777777')
  })

  it('accepts a plain filesystem DATABASE_URL without the file: prefix', () => {
    const result = run({ NODE_ENV: 'development', DATABASE_URL: path })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Code: 999999')
  })

  it('refuses production and non-local auth URLs', () => {
    const prod = run({ NODE_ENV: 'production' })
    const remote = run({ NODE_ENV: 'development', BETTER_AUTH_URL: 'https://example.com' })
    expect(prod.status).not.toBe(0)
    expect(remote.status).not.toBe(0)
    expect(prod.stdout).not.toContain('999999')
    expect(remote.stdout).not.toContain('999999')
  })

  it('does not create a missing database', () => {
    const missingFile = run({ NODE_ENV: 'development', DATABASE_URL: `file:${join(directory, 'missing.db')}` })
    expect(missingFile.status).not.toBe(0)
    expect(missingFile.stdout).not.toContain('999999')
  })
})
