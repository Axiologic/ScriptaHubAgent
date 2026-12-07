import { readFileSync } from 'node:fs';
import { Worker, parentPort } from 'node:worker_threads';
import { createCatalogueRecommendations } from './catalogue-view.mjs';

if (parentPort) {
  let loadedSnapshot;
  let recommend;
  parentPort.on('message', ({ id, snapshot, generation, query, language }) => {
    try {
      if (generation !== loadedSnapshot) {
        const { books = [] } = JSON.parse(readFileSync(snapshot, 'utf8'));
        recommend = createCatalogueRecommendations(books);
        loadedSnapshot = generation;
      }
      parentPort.postMessage({ id, results: recommend(query, language) });
    } catch (error) {
      parentPort.postMessage({ id, error: error.message });
    }
  });
}

export function startCatalogueRecommendations() {
  let worker;
  let nextId = 0;
  const pending = new Map();
  const unavailable = () => Object.assign(new Error('Catalogue recommendations are temporarily unavailable'), { status: 503 });
  const stop = active => {
    if (worker !== active) return;
    worker = undefined;
    for (const request of pending.values()) request.reject(unavailable());
    pending.clear();
    void active.terminate();
  };

  function getWorker() {
    if (worker) return worker;
    const active = new Worker(new URL(import.meta.url), { execArgv: [] });
    worker = active;
    active.on('message', ({ id, results, error }) => {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.reject(unavailable());
      else request.resolve(results);
    });
    active.on('error', () => stop(active));
    active.on('exit', () => stop(active));
    active.unref();
    return active;
  }

  return {
    recommend(snapshot, generation, query, language) {
      const active = getWorker();
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { active.postMessage({ id, snapshot, generation, query, language }); }
        catch {
          pending.delete(id);
          reject(unavailable());
        }
      });
    },
    close() { if (worker) stop(worker); },
  };
}
