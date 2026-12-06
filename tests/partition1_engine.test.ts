import { InMemoryStore } from '../src/storage/adapters/memory/inMemoryStore.js';
import { engineScenarios } from './helpers/engineScenarios.js';

// Fast default run: no database needed
engineScenarios('in-memory adapter', async () => new InMemoryStore());
