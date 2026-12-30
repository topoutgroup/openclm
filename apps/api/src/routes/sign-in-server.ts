import { createHash, timingSafeEqual } from 'node:crypto';
import type { Hono } from 'hono';
import { brandLogo, logoSize } from '../brand-logo.js';
import { config } from '../config.js';
import { smtpSettings } from '../email.js';
import type { Repository } from '../repository.js';

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest();
export const LOGO_PATH = '/public/installation/logo.png';

/**
 * What the bundled Keycloak needs to send its own emails with this installation's brand and email server.
 * `infra/keycloak/enable-mcp.mjs` reads it and applies it to the realm.
 */
export function registerSignInServerRoutes(app: Hono, repository: Repository): void {
  // Keycloak cannot put images inside a message, so its emails link to this one.
  app.get(LOGO_PATH, async (context) => {
    const logo = await brandLogo((await repository.getInstallation()).settings);
    if (!logo) return context.json({ error: 'not_found', message: 'This installation has no logo.' }, 404);
    // The link in the emails changes with the image, so it can be kept.
    return context.body(new Uint8Array(logo.png), 200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
  });

  // The answer holds the email password. Only the server that shares the OIDC client secret may ask, from
  // inside the deployment: anything that came through the public proxy is told there is nothing here.
  app.get('/internal/sign-in-server', async (context) => {
    const given = context.req.header('authorization') ?? '';
    const fromProxy = ['x-forwarded-for', 'forwarded', 'x-real-ip'].some((name) => context.req.header(name));
    if (config.AUTH_MODE !== 'oidc' || fromProxy || !timingSafeEqual(digest(given), digest(`Bearer ${config.OIDC_CLIENT_SECRET}`))) return context.json({ error: 'not_found', message: 'Not found.' }, 404);
    const { settings, email } = await repository.getInstallation();
    const logo = await brandLogo(settings);
    context.header('cache-control', 'no-store');
    return context.json({
      name: settings.productName, accentColor: settings.accentColor, supportEmail: settings.supportEmail,
      logo: logo && {
        url: `${new URL(config.OIDC_REDIRECT_URI).origin}${LOGO_PATH}?v=${digest(logo.png).toString('hex').slice(0, 12)}`,
        ...(logo.kind === 'lockup' ? logoSize(logo, 200, 44) : logoSize(logo, 40, 40)), kind: logo.kind, plate: logo.plateOnDark,
      },
      smtp: smtpSettings(email),
    });
  });
}
