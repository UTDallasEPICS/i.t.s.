import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { db } from './db'
import { env } from './env'
import { emailOTP } from 'better-auth/plugins/email-otp'
import { eq } from 'drizzle-orm'
import { user } from '../db/schema'
import { APIError } from 'better-auth/api'
import nodemailer from 'nodemailer'

const transporter = nodemailer.createTransport({
  host: env.EMAIL_HOST,
  port: 587,
  secure: false,
  auth: {
    user: env.EMAIL_USER,
    pass: env.EMAIL_PASS,
  },
})

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: 'sqlite',
  }),
  user: {
    additionalFields: {
      // Expose the org on the session user so the client can derive access
      // without a second /api/me round-trip. Server-owned: clients may never
      // set orgId (admins do, via /api/users).
      orgId: {
        type: 'string',
        required: false,
        input: false,
      },
    },
  },
  databaseHooks: {
    session: {
      create: {
        before: async (newSession) => {
          const [foundUser] = await db
            .select({ isArchived: user.isArchived })
            .from(user)
            .where(eq(user.id, newSession.userId))

          if (!foundUser || foundUser.isArchived) {
            throw new APIError('FORBIDDEN', {
              message: 'Account is unavailable',
            })
          }
        },
      },
    },
  },
  plugins: [
    emailOTP({
      // Only provisioned users may sign in: a new user without an org would be NPTS.
      disableSignUp: true,
      async sendVerificationOTP({ email, otp }) {
        if (process.env.NODE_ENV === 'development' && process.env.DEV_OTP_SKIP_EMAIL === '1'
          && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(env.BETTER_AUTH_URL).hostname)) return
        await transporter.sendMail({
          from: env.EMAIL_FROM,
          to: email,
          subject: 'OTP for ITS',
          html: `Your OTP is: ${otp}`,
        })
      },
    }),
  ],
})
