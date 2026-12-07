import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { FoodCategory, ServiceArea } from '@freshbridge/contracts';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';

export function createCatalogRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): Router {
  const router = Router();
  router.use(requireAuth(deps));

  router.get('/categories', async (_req: Request, res: Response) => {
    const result = await deps.pool.query<{
      id: string;
      code: string;
      name: string;
      storage_requirement: 'AMBIENT' | 'CHILLED' | 'FROZEN';
      is_permitted: boolean;
    }>(
      `SELECT fc.id, fc.code, fc.name, fc.storage_requirement, fc.is_permitted
       FROM food_categories fc
       JOIN food_policy_versions fpv ON fpv.id = fc.policy_version_id
       WHERE fpv.is_active = TRUE
       ORDER BY fc.name ASC`,
    );

    const categories: FoodCategory[] = result.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      storageRequirement: r.storage_requirement,
      isPermitted: r.is_permitted,
    }));

    res.status(200).json({ categories });
  });

  router.get('/service-areas', async (_req: Request, res: Response) => {
    const result = await deps.pool.query<{
      id: string;
      code: string;
      name: string;
    }>(`SELECT id, code, name FROM service_areas ORDER BY name ASC`);

    const serviceAreas: ServiceArea[] = result.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
    }));

    res.status(200).json({ serviceAreas });
  });

  return router;
}
