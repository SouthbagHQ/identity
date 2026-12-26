import { env } from "$env/dynamic/private";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { sveltekitCookies } from "better-auth/svelte-kit";
import { jwt, twoFactor, username } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { getRequestEvent } from "$app/server";
import { getDb } from "$lib/server/db";
import { openAPI } from "better-auth/plugins";
import { TRUSTED_ORIGINS } from "$lib/server/cors";
import { hashPassword, verifyPassword } from "$lib/server/password";
import { southbagTrustPlugin } from "$lib/server/plugins/southbag-trust";
import { southbagId } from "$lib/server/plugins/southbag-id";
import { palantirPlugin } from "$lib/server/plugins/palantir";

import { passedPin } from "$lib/server/pin";

const COOKIE_DOMAIN = "southbag.cc";

/**
 * Cookies scoped to `southbag.cc` are rejected outright by the browser when you
 * are on localhost, which silently breaks every login on the dev server. Only
 * share cookies across subdomains when we are actually on one.
 */
const isSouthbagOrigin = (() => {
  try {
    const { hostname } = new URL(env.ORIGIN ?? "");
    return hostname === COOKIE_DOMAIN || hostname.endsWith(`.${COOKIE_DOMAIN}`);
  } catch {
    return false;
  }
})();

const authConfig = {
  appName: "Southbag Identity™",
  baseURL: env.ORIGIN,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [...TRUSTED_ORIGINS],
  advanced: {
    crossSubDomainCookies: {
      enabled: isSouthbagOrigin,
      domain: COOKIE_DOMAIN,
    },
  },
  emailAndPassword: {
    enabled: true,
    password: { hash: hashPassword, verify: verifyPassword },
  },
  user: {
    deleteUser: {
      enabled: true,
    },
  },
  plugins: [
    // The canonical Southbag username lives here; every service derives its handle from it.
    username({
      minUsernameLength: 3,
      maxUsernameLength: 20,
    }),
    jwt({
      jwt: {
        issuer: env.ORIGIN,
      },
    }),
    oauthProvider({
      loginPage: "/login",
      consentPage: "/consent",
      signup: {
        page: "/pin",
        // Runs after primary auth for every OAuth authorization path, including
        // the provider's own credential/2FA continuation and consent submission.
        shouldRedirect: async ({ session }) => {
          const event = getRequestEvent();
          if (event.locals.socialOAuth) return false;
          return !(await passedPin(event.platform!.env.DB, session));
        },
      },
      // An hour, not the library's ten minutes. The signed oauth_query
      // (and the authorization code) expired while slow clients - the OS
      // shell's ten-dialogue consent gauntlet under emulation - were still
      // working through the consent page they had just been served, and the
      // user saw only "Something went wrong. Please try again."
      codeExpiresIn: 3600,
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      allowPlainCodeChallengeMethod: true,
      scopes: [
        "openid",
        "profile",
        "email",
        "money",
        "accounts",
        "transfer_everything",
        "offline_access",
      ],
      // The canonical Southbag username rides along as preferred_username so every
      // service can derive its handle from Identity instead of inventing its own.
      customUserInfoClaims: async ({ user, scopes }) =>
        scopes.includes("profile")
          ? { preferred_username: (user as { username?: string | null }).username ?? undefined }
          : {},
      silenceWarnings: {
        oauthAuthServerConfig: true,
        openidConfig: true,
      },
    }),
    twoFactor({
      issuer: "Southbag Identity™",
    }),
    southbagId(),
    palantirPlugin(),
    openAPI(),
  ],
} satisfies Omit<Parameters<typeof betterAuth>[0], "database" | "plugins"> & {
  plugins: Exclude<
    Parameters<typeof betterAuth>[0]["plugins"],
    undefined
  >;
};

export const createAuth = (d1: D1Database) =>
  betterAuth({
    ...authConfig,
    database: drizzleAdapter(getDb(d1), { provider: "sqlite" }),
    plugins: [
      ...authConfig.plugins,
      southbagTrustPlugin(d1),
      sveltekitCookies(getRequestEvent), // keep this last
    ],
  });

/**
 * DO NOT USE!
 *
 * This instance is used by the `better-auth` CLI for schema generation ONLY.
 * To access `auth` at runtime, use `event.locals.auth`.
 */
export const auth = createAuth(null!);
