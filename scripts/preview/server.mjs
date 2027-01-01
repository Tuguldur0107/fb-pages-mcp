// The dashboard with made-up data on http://localhost:8790/admin (log in with an empty name and "sample-only").
// node scripts/preview/server.mjs
import express from 'express';
import { createAdminRouter } from '../../src/admin.js';
import { createBotActions } from '../../src/bot/actions.js';
import { createSettings } from '../../src/bot/settings.js';
import { sampleDeps } from './sample.js';

const { deps } = sampleDeps();
const app = express();
app.use(createAdminRouter({ ...deps, actions: createBotActions({ store: deps.store, messenger: deps.messenger, pauseHours: 24 }), settings: createSettings({ store: deps.store, env: {} }) }));
const port = Number(process.env.PORT || 8790);
app.listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/admin`));
