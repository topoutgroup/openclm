import type { Context, Hono } from 'hono';
import { CreateExternalContractSchema, UpdateExternalContractSchema, canReadContract } from '@bytecrunch/contracts-domain';
import { currentUser } from '../auth.js';
import { personOf, readableExternalContract } from '../contract-access.js';
import { deleteExternalContract } from '../contract-deletion.js';
import { addExternalContract, readExternalContractFile, updateExternalContract } from '../external-contracts.js';
import { fileResponse } from '../file-response.js';
import type { Repository } from '../repository.js';

/** Contracts signed outside this app. Permissions are checked with the other /v1 routes. */
export function registerExternalContractRoutes(app: Hono, repository: Repository): void {
  const find = (context: Context) => readableExternalContract(repository, currentUser(context), context.req.param('contractId')!);
  const notFound = (context: Context) => context.json({ error: 'not_found', message: 'Contract not found.' }, 404);

  app.get('/v1/external-contracts', async (context) => { const user = currentUser(context); return context.json((await repository.listExternalContracts(user.tenantId)).filter((item) => canReadContract(item, personOf(user)))); });
  app.post('/v1/external-contracts', async (context) => {
    const input = CreateExternalContractSchema.parse(await context.req.json());
    return context.json(await addExternalContract(repository, currentUser(context), input), 201);
  });
  app.get('/v1/external-contracts/:contractId', async (context) => {
    const contract = await find(context);
    return contract ? context.json(contract) : notFound(context);
  });
  app.put('/v1/external-contracts/:contractId', async (context) => {
    const input = UpdateExternalContractSchema.parse(await context.req.json()); const contract = await find(context);
    return contract ? context.json(await updateExternalContract(repository, currentUser(context), contract, input)) : notFound(context);
  });
  app.delete('/v1/external-contracts/:contractId', async (context) => {
    const contract = await find(context);
    if (!contract) return notFound(context);
    await deleteExternalContract(repository, currentUser(context), contract); return context.json({ removed: true });
  });
  app.get('/v1/external-contracts/:contractId/file', async (context) => {
    const contract = await find(context); const bytes = contract?.file && await readExternalContractFile(repository, contract);
    return contract?.file && bytes ? fileResponse(bytes, 'application/pdf', contract.file.fileName) : context.json({ error: 'not_found', message: 'This contract has no stored PDF.' }, 404);
  });
}
