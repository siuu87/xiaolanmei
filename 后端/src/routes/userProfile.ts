import type { FastifyInstance } from 'fastify';
import {
  clearProfile,
  getProfile,
  listRevisions,
  rollback,
  saveProfile,
} from '../services/userProfile.js';
import { readCursor, refreshUserProfile, setAutoModel } from '../services/userProfileAuto.js';

/** User Profile / 活手记：单文件六节，1-5 注入、第 6 节隔离。 */
export async function userProfileRoutes(app: FastifyInstance): Promise<void> {
  app.get('/user-profile', async () => {
    const p = getProfile();
    return { ...p, revisions: listRevisions() };
  });

  app.put('/user-profile', async (req, reply) => {
    const body = (req.body ?? {}) as { markdown?: string; force?: boolean };
    if (typeof body.markdown !== 'string') {
      reply.code(400).send({ message: 'markdown 必填' });
      return;
    }
    const r = saveProfile(body.markdown, body.force === true);
    if ('ok' in r) return r;
    reply.code(422).send(r);
  });

  app.get('/user-profile/revisions', async () => listRevisions());

  app.post('/user-profile/rollback', async (req, reply) => {
    const body = (req.body ?? {}) as { id?: string };
    if (!body.id) {
      reply.code(400).send({ message: 'id 必填' });
      return;
    }
    const r = rollback(body.id);
    if ('ok' in r) return r;
    reply.code(422).send(r);
  });

  app.post('/user-profile/clear', async () => clearProfile());

  app.get('/user-profile/auto/status', async () => readCursor());

  app.post('/user-profile/auto/refresh', async (req, reply) => {
    const body = (req.body ?? {}) as { force?: boolean; model?: string };
    if (body.model !== undefined) setAutoModel(body.model.trim() || null);
    const r = await refreshUserProfile({ force: body.force === true, model: body.model });
    if (!r.ok) {
      reply.code(r.code === 'BUSY' ? 409 : 422).send(r);
      return;
    }
    return r;
  });
}
