// 検証対象もブラウザと同じmanifestから解決し、旧版ファイルの誤検証を防ぐ。
import { readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { loadSpacecraftData } from '../js/spacecraft.js';

export async function readSpacecraft(root) {
  const store = await loadSpacecraftData(async url => ({
    ok: true,
    json: async () => JSON.parse(await readFile(join(root, 'data/spacecraft', basename(url.pathname)), 'utf8')),
  }));
  if (!store.manifest) throw store.error;
  const datasets = new Map();
  for (const [id, { dataset, error }] of store.entries) {
    if (error) throw error;
    datasets.set(id, dataset);
  }
  return datasets;
}
