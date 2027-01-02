import { passkey } from '@better-auth/passkey';
import { sso } from '@better-auth/sso';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { emailOTP, twoFactor } from 'better-auth/plugins';
import type pg from 'pg';
import type { EmailSender } from '@bloomonn/email';
import type { Logger } from '@bloomonn/observability';
import { combineAmr, isStrong, methodForPath, parseAmr } from './amr.js';
import type { IdentityConfig } from './config.js';
import { signInCodeEmail } from './email.js';

/**
 * Endpoints that add, change or remove a second factor. Once someone has a strong factor, these
 * need a session that used one; otherwise access to the mailbox alone would be enough to swap in an
 * attacker's authenticator or passkey and pass the MFA requirement. A first enrolment (no factor
 * yet) is allowed from an email-code session: the invitation to the mailbox is the root of trust.
 */
const FACTOR_MANAGEMENT_PATHS: ReadonlySet<string> = new Set([
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/get-totp-uri',
  '/two-factor/generate-backup-codes',
  '/passkey/generate-register-options',
  '/passkey/verify-registration',
  '/passkey/update-passkey',
  '/passkey/delete-passkey',
]);

export const AUTH_BASE_PATH = '/v1/auth';
const OTP_TTL_SECONDS = 300;

/**
 * Endpoints that are not exposed over HTTP. Password sign-in is off (Bloomonn is passwordless),
 * self sign-up is off (people join by invitation), and SSO providers are managed by the platform
 * console (Phase 2), never by tenant users.
 */
const DISABLED_PATHS = [
  '/sign-up/email',
  '/sign-in/email',
  '/sign-in/social',
  '/sso/register',
  '/sso/update-provider',
  '/sso/delete-provider',
  '/sso/request-domain-verification',
  '/sso/verify-domain',
  '/sso/providers',
  '/sso/get-provider',
];

export interface AuthDependencies {
  config: IdentityConfig;
  pool: pg.Pool;
  email: EmailSender;
  logger: Logger;
}

/**
 * Better Auth configured for Bloomonn (ADR-0004): email OTP, TOTP and backup codes, passkeys and
 * SSO; host-only secure cookies per tenant host; every session stamped with its authentication
 * methods. Auth tables live in the identity database as platform tables (no tenant owns a person).
 */
export function createAuth({ config, pool, email, logger }: AuthDependencies) {
  const production = config.NODE_ENV === 'production';
  const base = config.PLATFORM_BASE_DOMAIN;

  return betterAuth({
    appName: 'Bloomonn',
    database: pool,
    secret: config.AUTH_SECRET,
    basePath: AUTH_BASE_PATH,
    // The gateway forwards each tenant host; only platform subdomains are accepted.
    baseURL: {
      // Locally the web app runs on a port (acme.bloomonn.localhost:3000); production has none.
      allowedHosts: [base, `*.${base}`, ...(production ? [] : [`${base}:*`, `*.${base}:*`])],
      protocol: production ? 'https' : 'auto',
    },
    trustedOrigins: [
      `https://${base}`,
      `https://*.${base}`,
      ...(production ? [] : [`http://*.${base}`, `http://*.${base}:*`]),
    ],
    telemetry: { enabled: false },
    disabledPaths: DISABLED_PATHS,
    emailAndPassword: { enabled: false },
    rateLimit: {
      enabled: true,
      storage: 'database',
      modelName: 'auth_rate_limit',
      window: 60,
      max: 60,
      // Per client address. Offices share one address behind NAT, so these are generous; each code
      // also allows only 3 attempts, and the gateway adds per-tenant limits.
      customRules: {
        '/email-otp/send-verification-otp': { window: 300, max: 30 },
        '/sign-in/email-otp': { window: 300, max: 60 },
        '/two-factor/verify-totp': { window: 300, max: 30 },
        '/two-factor/verify-backup-code': { window: 300, max: 15 },
      },
    },
    user: {
      modelName: 'auth_user',
    },
    account: {
      modelName: 'auth_account',
      accountLinking: { enabled: false },
    },
    verification: { modelName: 'auth_verification' },
    session: {
      modelName: 'auth_session',
      expiresIn: config.AUTH_SESSION_TTL_SECONDS,
      updateAge: 3600,
      freshAge: 600,
      additionalFields: {
        amr: { type: 'string', required: false, input: false, defaultValue: '' },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => {
            const method = methodForPath(context?.path);
            const current = context?.context.session;
            const previous =
              current && current.user.id === session.userId
                ? (current.session as { amr?: unknown }).amr
                : undefined;
            return { data: { ...session, amr: combineAmr(previous, method) } };
          },
        },
      },
    },
    advanced: {
      cookiePrefix: 'bloomonn',
      useSecureCookies: production,
      trustedProxyHeaders: true,
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
      defaultCookieAttributes: { sameSite: 'lax', httpOnly: true, secure: production },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Belt and braces for disabledPaths: provider management is never reachable over HTTP.
        if (
          ctx.request &&
          ctx.path.startsWith('/sso/') &&
          !ctx.path.startsWith('/sso/callback') &&
          !ctx.path.startsWith('/sso/saml')
        ) {
          throw new APIError('NOT_FOUND');
        }
        if (ctx.request && FACTOR_MANAGEMENT_PATHS.has(ctx.path)) {
          const current = await getSessionFromCtx(ctx);
          if (!current) return; // the endpoint itself answers 401
          const user = current.user as { id: string; twoFactorEnabled?: boolean | null };
          const passkeys = await ctx.context.adapter.count({
            model: 'passkey',
            where: [{ field: 'userId', value: user.id }],
          });
          const hasFactor = user.twoFactorEnabled === true || passkeys > 0;
          const amr = parseAmr((current.session as { amr?: unknown }).amr);
          if (hasFactor && !isStrong(amr)) {
            throw new APIError('FORBIDDEN', {
              code: 'STEP_UP_REQUIRED',
              message: 'Verify with your authenticator app or passkey before changing them.',
            });
          }
        }
      }),
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: OTP_TTL_SECONDS,
        allowedAttempts: 3,
        disableSignUp: true,
        storeOTP: 'hashed',
        sendVerificationOTP: async ({ email: to, otp, type }) => {
          if (type !== 'sign-in') return;
          await email.send(signInCodeEmail(to, otp, OTP_TTL_SECONDS / 60));
          logger.info({ event: 'auth.otp_sent' }, 'sign-in code sent');
        },
      }),
      twoFactor({
        issuer: 'Bloomonn',
        allowPasswordless: true,
        schema: { twoFactor: { modelName: 'auth_two_factor' } },
      }),
      passkey({
        rpID: base,
        rpName: 'Bloomonn',
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        schema: { passkey: { modelName: 'auth_passkey' } },
      }),
      sso({
        modelName: 'auth_sso_provider',
        disableImplicitSignUp: true,
        providersLimit: 0,
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
