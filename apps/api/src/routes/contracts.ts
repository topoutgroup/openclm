import type { Hono } from 'hono';
import { DeleteContractsSchema, SelectedContractsSchema } from '@bytecrunch/contracts-domain';
import { currentUser } from '../auth.js';
import { deleteContracts } from '../contract-deletion.js';
import { exportContracts, type PrepareAgreement } from '../contract-export.js';
import type { Repository } from '../repository.js';

/** Work on many contracts at once, both agreements and contracts signed elsewhere. Permissions are checked with the other /v1 routes. */
export function registerContractRoutes(app: Hono, repository: Repository, prepareAgreement: PrepareAgreement): void {
  app.post('/v1/contracts/export', async (context) => {
    const { contracts } = SelectedContractsSchema.parse(await context.req.json());
    return new Response(exportContracts(repository, currentUser(context), contracts, prepareAgreement), {
      headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="contracts-${new Date().toISOString().slice(0, 10)}.zip"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
    });
  });
  app.post('/v1/contracts/delete/check', async (context) => {
    const { contracts } = SelectedContractsSchema.parse(await context.req.json());
    return context.json(await deleteContracts(repository, currentUser(context), contracts, false));
  });
  app.post('/v1/contracts/delete', async (context) => {
    const { contracts } = DeleteContractsSchema.parse(await context.req.json());
    return context.json(await deleteContracts(repository, currentUser(context), contracts, true));
  });
  app.get('/v1/contracts/deletions', async (context) => context.json(await repository.listContractDeletions(currentUser(context).tenantId, 200)));
}
