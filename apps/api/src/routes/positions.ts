import type { Hono } from 'hono';
import { UpdateCompanyPositionsSchema, type CompanyPositions } from '@bytecrunch/contracts-domain';
import { currentUser } from '../auth.js';
import type { Repository } from '../repository.js';

/**
 * The company's own negotiating positions. They are kept apart from the company record, which other
 * routes share, because the other party must never see them. Permissions are checked with the other /v1 routes.
 */
export function registerPositionRoutes(app: Hono, repository: Repository): void {
  app.get('/v1/entity/positions', async (context) => context.json(await repository.getCompanyPositions(currentUser(context).tenantId)));
  app.put('/v1/entity/positions', async (context) => {
    const { positions, updatedAt } = UpdateCompanyPositionsSchema.parse(await context.req.json()); const user = currentUser(context);
    // Strictly later than the version replaced, so that two saves in one millisecond still count as two versions.
    const savedAt = new Date(Math.max(Date.now(), updatedAt ? Date.parse(updatedAt) + 1 : 0)).toISOString();
    const saved: CompanyPositions = { positions, updatedBy: user.email, updatedAt: savedAt };
    if (await repository.saveCompanyPositions(user.tenantId, saved, updatedAt)) return context.json(saved);
    return context.json({ error: 'conflict', message: 'Someone else changed the positions. Reload the page to see their version, then make your change again.' }, 409);
  });
}
