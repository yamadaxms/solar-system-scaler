// 本番データを変更せず、一時ディレクトリと通信スタブで更新の整合性を検証する。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS, COMMON_REQUEST, publishDatasets, parseArguments, runUpdate, parseHorizonsResponse, makeDataset } from '../tools/update-spacecraft-data.mjs';
import { loadSpacecraftData, validateSpacecraftManifest, validateSpacecraftData, interpolateSpacecraft, spacecraftMetadata } from '../js/spacecraft.js';
const dataRoot = fileURLToPath(new URL('../data/spacecraft/', import.meta.url));
const original = await Promise.all(TARGETS.map(async target => JSON.parse(await readFile(join(dataRoot, `${target.id}.json`), 'utf8'))));
const clone = value => structuredClone(value);
function small(value, revision = 'test-a') {
  const data = clone(value); data.samples = data.samples.slice(0, 3);
  const [startJdTdb, endJdTdb] = [data.samples[0][0], data.samples.at(-1)[0]];
  data.validIntervals = [{ startJdTdb, endJdTdb, quality: 'unknown', qualitySource: data.source.url }];
  data.validPeriod = { startJdTdb, endJdTdb }; data.dataVersion = revision; data.revision = revision; return data;
}
const samples = revision => original.map(data => small(data, revision));
const withDirectory = async run => {
  const directory = await mkdtemp(join(tmpdir(), 'solar-spacecraft-update-'));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
};
const files = async directory => Object.fromEntries(await Promise.all((await readdir(directory)).sort().map(async name => [name, await readFile(join(directory, name), 'utf8')])));
async function load(directory, transform = async (_, value) => value) {
  const logged = []; const previous = console.error; console.error = (...args) => logged.push(args);
  try {
    const store = await loadSpacecraftData(async url => {
      const name = basename(new URL(url).pathname);
      const value = await transform(name, JSON.parse(await readFile(join(directory, name), 'utf8')));
      return { ok: true, json: async () => value };
    }); return { store, logged };
  } finally { console.error = previous; }
}
const available = store => [...store.entries.values()].filter(entry => entry.dataset).length;
const seed = directory => publishDatasets(samples('test-a'), { outputDir: directory });
function fakeResponse(id, rows = [[2458849.5, 1, 2, 3], [2458850.5, 2, 4, 6], [2458851.5, 3, 6, 9]]) {
  return { signature: { version: '1.2', source: 'NASA/JPL Horizons API' }, result:
    `Target body name: Test (${id})\nCenter body name: Sun (10)\nCenter-site name: BODY CENTER\nOutput units : AU-D\nOutput type : GEOMETRIC cartesian states\nReference frame : Ecliptic of J2000.0\nJDTDB\n$$SOE\n${rows.map(row => `${row[0]}, A.D. 2020-Jan-01 00:00:00, ${row.slice(1).join(', ')},`).join('\n')}\n$$EOE\n` };
}

test('本番5機の7306点を変更せず検証する', () => {
  for (const data of original) { validateSpacecraftData(data); assert.equal(data.samples.length, 7306); }
});
test('初回一括発行は形式版/セット版/個別版を区別して全5機を読める', async () => withDirectory(async directory => {
  const manifest = await seed(directory); assert.equal(manifest.schemaVersion, 1); assert.equal(manifest.dataVersion, 'test-a');
  assert.equal(manifest.spacecraft.length, 5);
  for (const entry of manifest.spacecraft) { assert.equal(entry.revision, 'test-a'); assert.equal(entry.file, `./${entry.id}.test-a.json`); }
  assert.equal(available((await load(directory)).store), 5);
}));
test('1機のtest-b更新後も旧test-aの4機を読めて旧ファイルは不変', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory);
  const manifest = await publishDatasets([small(original[0], 'test-b')], { outputDir: directory, overwrite: true });
  assert.equal(manifest.dataVersion, 'test-b'); assert.deepEqual(manifest.spacecraft.map(entry => entry.revision), ['test-b', 'test-a', 'test-a', 'test-a', 'test-a']);
  for (const [name, text] of Object.entries(before)) if (name !== 'manifest.json') assert.equal(await readFile(join(directory, name), 'utf8'), text);
  const { store, logged } = await load(directory); assert.equal(available(store), 5); assert.equal(logged.length, 0);
}));
test('全5機を新しい個別版へ再更新できる', async () => withDirectory(async directory => {
  await seed(directory); const manifest = await publishDatasets(samples('test-b'), { outputDir: directory, overwrite: true });
  assert(manifest.spacecraft.every(entry => entry.revision === 'test-b')); assert.equal(available((await load(directory)).store), 5);
}));
test('旧dataVersionのみの固定名5ファイルも読み込み個別更新できる', async () => withDirectory(async directory => {
  const manifest = JSON.parse(await readFile(join(dataRoot, 'manifest.json'), 'utf8'));
  for (let index = 0; index < TARGETS.length; index++) {
    const data = small(original[index], manifest.dataVersion); delete data.revision;
    const entry = manifest.spacecraft[index]; delete entry.revision; entry.file = `./${data.id}.json`; entry.dataVersion = data.dataVersion;
    await writeFile(join(directory, `${data.id}.json`), JSON.stringify(data));
  }
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest)); assert.equal(available((await load(directory)).store), 5);
  const next = await publishDatasets([small(original[0], 'test-b')], { outputDir: directory, overwrite: true });
  assert.equal(next.spacecraft[1].revision, manifest.dataVersion); assert.equal(available((await load(directory)).store), 5);
}));
test('初回1機発行はファイルを作らず拒否する', async () => withDirectory(async directory => {
  await assert.rejects(publishDatasets([small(original[0])], { outputDir: directory }), /初回/); assert.deepEqual(await readdir(directory), []);
}));
test('overwriteなしで既存セットを変更しない', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory);
  await assert.rejects(publishDatasets([small(original[0], 'test-b')], { outputDir: directory }), /保護/); assert.deepEqual(await files(directory), before);
}));
test('同一個別版の別内容を上書きしない', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory); const changed = small(original[0]); changed.samples[1][1] += 1;
  await assert.rejects(publishDatasets([changed], { outputDir: directory, overwrite: true }), /同一個別版/); assert.deepEqual(await files(directory), before);
}));
test('同じ個別ファイルの再利用でセット版だけ変更できる', async () => withDirectory(async directory => {
  await seed(directory); const manifest = await publishDatasets([small(original[0])], { outputDir: directory, overwrite: true, dataVersion: 'set-b' });
  assert.equal(manifest.dataVersion, 'set-b'); assert.equal(manifest.spacecraft[0].revision, 'test-a'); assert.equal(available((await load(directory)).store), 5);
}));
test('個別ファイル書き込み途中の故障でも旧全データを保つ', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory); let count = 0;
  await assert.rejects(publishDatasets(samples('test-b'), { outputDir: directory, overwrite: true, fileSystem: {
    writeFile: async (...args) => { if (++count === 3) throw new Error('disk write failure'); return writeFile(...args); },
  } }), /disk write failure/); assert.deepEqual(await files(directory), before); assert.equal(available((await load(directory)).store), 5);
}));
test('manifestのrename失敗でも旧セットを維持する', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory);
  await assert.rejects(publishDatasets(samples('test-b'), { outputDir: directory, overwrite: true, fileSystem: {
    rename: async () => { throw new Error('manifest rename failure'); },
  } }), /manifest rename failure/); assert.deepEqual(await files(directory), before); assert.equal(available((await load(directory)).store), 5);
}));
test('同時更新/中断lockがあれば旧データを変更しない', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory); await mkdir(join(directory, '.update-lock'));
  await assert.rejects(publishDatasets(samples('test-b'), { outputDir: directory, overwrite: true }), /update-lock/);
  await rm(join(directory, '.update-lock'), { recursive: true }); assert.deepEqual(await files(directory), before);
}));
test('更新データの形式不正を公開前に検出する', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory); const invalid = small(original[0], 'test-b'); invalid.frame = 'EQJ';
  await assert.rejects(publishDatasets([invalid], { outputDir: directory, overwrite: true }), /spacecraft_data_invalid/); assert.deepEqual(await files(directory), before);
}));
test('既存manifest破損を保持して更新を中止する', async () => withDirectory(async directory => {
  await writeFile(join(directory, 'manifest.json'), '{broken');
  await assert.rejects(publishDatasets(samples('test-b'), { outputDir: directory, overwrite: true }), /既存manifest/); assert.equal(await readFile(join(directory, 'manifest.json'), 'utf8'), '{broken');
}));
test('未更新対象の破損がある場合もmanifestを変更しない', async () => withDirectory(async directory => {
  await seed(directory); const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  await writeFile(join(directory, manifest.spacecraft[4].file), '{broken'); const before = await files(directory);
  await assert.rejects(publishDatasets([small(original[0], 'test-b')], { outputDir: directory, overwrite: true })); assert.deepEqual(await files(directory), before);
}));
test('個別版不一致では1機だけ利用不能とし元例外をログ出力する', async () => withDirectory(async directory => {
  await seed(directory); const { store, logged } = await load(directory, async (name, value) => { if (name.startsWith('voyager-1.')) value.revision = 'incorrect'; return value; });
  assert.equal(available(store), 4); assert.equal(store.entries.get('voyager-1').dataset, null); assert.equal(logged.length, 1); assert(logged[0][1] instanceof Error); assert.match(logged[0][2], /SpacecraftDataError/);
}));
test('1機のJSON取得失敗でも他4機と元causeを維持する', async () => withDirectory(async directory => {
  await seed(directory); const cause = new Error('fetch failure');
  const { store, logged } = await load(directory, async (name, value) => { if (name.startsWith('voyager-2.')) throw cause; return value; });
  assert.equal(available(store), 4); assert.equal(logged[0][1].cause, cause);
  const failed = store.entries.get('voyager-2'); const metadata = spacecraftMetadata(failed);
  assert.equal(metadata.revision, failed.body.revision); assert.deepEqual(metadata.validPeriod, failed.body.validPeriod);
  assert.deepEqual(metadata.communication, failed.body.communication);
}));

test('途中まで書けたファイルも作業領域ごと除去して旧セットを維持する', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory);
  await assert.rejects(publishDatasets(samples('test-b'), { outputDir: directory, overwrite: true, fileSystem: {
    writeFile: async (path, text, options) => { await writeFile(path, text.slice(0, 10), options); throw new Error('partial write failure'); },
  } }), /partial write failure/);
  assert.deepEqual(await files(directory), before); assert.equal(available((await load(directory)).store), 5);
}));

test('manifest確定前には新規ファイルが揃っていても旧5機だけを読む', async () => withDirectory(async directory => {
  await seed(directory);
  const { rename: realRename } = await import('node:fs/promises');
  await publishDatasets(samples('test-b'), { outputDir: directory, overwrite: true, fileSystem: {
    rename: async (...args) => {
      const { store } = await load(directory); assert.equal(available(store), 5);
      assert([...store.entries.values()].every(entry => entry.dataset.revision === 'test-a'));
      await realRename(...args);
    },
  } });
  const { store } = await load(directory); assert([...store.entries.values()].every(entry => entry.dataset.revision === 'test-b'));
}));
test('manifest取得失敗は理由付きの5機利用不能状態と診断を返す', async () => withDirectory(async directory => {
  const { store, logged } = await load(directory); assert.equal(store.entries.size, 5); assert.equal(available(store), 0); assert.equal(logged.length, 1);
}));
test('形式版・中心・時刻系・非有限座標・危険なファイル名を拒否する', () => {
  for (const mutate of [d => d.schemaVersion = 2, d => d.center = 'earth', d => d.timeScale = 'UTC', d => d.samples[0][1] = NaN]) {
    const data = small(original[0]); mutate(data); assert.throws(() => validateSpacecraftData(data), /spacecraft_data_invalid/);
  }
  const manifest = { schemaVersion: 1, dataVersion: 'test', referenceEpochJdTdb: 2461041.5, spacecraft: TARGETS.map(target => ({ ...target, file: `./${target.id}.json`, revision: 'test' })) };
  manifest.spacecraft[0].file = '../voyager-1.json'; assert.throws(() => validateSpacecraftManifest(manifest));
});
test('両端サンプルは正確に返し期間外・欠損・非有限時刻は補間しない', () => {
  const data = small(original[0]); const start = data.samples[0][0]; const end = data.samples.at(-1)[0];
  assert.equal(interpolateSpacecraft(data, start).sampleExact, true); assert.equal(interpolateSpacecraft(data, end).sampleExact, true);
  assert.throws(() => interpolateSpacecraft(data, start - 1e-6), /spacecraft_out_of_range/); assert.throws(() => interpolateSpacecraft(data, end + 1e-6), /spacecraft_out_of_range/);
  assert.throws(() => interpolateSpacecraft(data, NaN), /spacecraft_interpolation_failed/);
  const gap = small(original[0]); gap.samples.splice(1, 1); assert.throws(() => interpolateSpacecraft(gap, start + 0.5), /spacecraft_missing_interval/);
});
test('Horizonsの別対象・座標系・空座標・重複日時を拒否する', () => {
  const valid = fakeResponse(-31); assert.equal(parseHorizonsResponse(valid, -31).samples.length, 3); assert.throws(() => parseHorizonsResponse(valid, -32), /対象ID/);
  const wrongFrame = clone(valid); wrongFrame.result = wrongFrame.result.replace('Ecliptic of J2000.0', 'ICRF'); assert.throws(() => parseHorizonsResponse(wrongFrame, -31), /ヘッダー/);
  const blank = clone(valid); blank.result = blank.result.replace('1, 2, 3,', '1, , 3,'); assert.throws(() => parseHorizonsResponse(blank, -31), /欠落/);
  assert.throws(() => parseHorizonsResponse(fakeResponse(-31, [[2458849.5, 1, 2, 3], [2458849.5, 4, 5, 6]]), -31), /重複/);
});
test('Horizons取得期間不足や刻み欠損を公開前に検出する', () => {
  assert.throws(() => makeDataset(TARGETS[0], fakeResponse(-31, [[2458849.5, 1, 2, 3], [2458851.5, 3, 4, 5]]), COMMON_REQUEST,
    { start: '2020-01-01', end: '2020-01-03', dataVersion: 'test', retrievedAt: '2026-12-13T00:00:00Z' }), /全期間/);
});
test('CLIの不正暦日・未知ID・重複ID・パスを含む版を拒否する', () => {
  for (const args of [['--start', '2020-02-30'], ['--body', 'other'], ['--body', 'voyager-1,voyager-1'], ['--data-version', '../bad']]) assert.throws(() => parseArguments(args));
  assert.equal(parseArguments(['--body', 'voyager-1']).targets.length, 1);
});
test('順次取得と独立した通信確認日時・代表寸法の保持', async () => withDirectory(async directory => {
  const data = samples('test-a'); data[0].communication = { status: 'ended', asOf: '2003-01-23T00:00:00Z', verifiedAt: '2026-12-10T00:00:00Z', source: 'https://www.nasa.gov/', note: 'fixture' };
  data[0].representativeDimensionKm = 0.004; data[0].representativeDimensionSource = 'https://www.nasa.gov/'; data[0].representativeDimensionDefinition = 'fixture';
  await publishDatasets(data, { outputDir: directory }); let active = 0; let maxActive = 0; const ids = [];
  const options = parseArguments(['--output', directory, '--overwrite', '--start', '2020-01-01', '--end', '2020-01-03', '--data-version', 'test-b']);
  const { manifest } = await runUpdate(options, { log: () => {}, fetchImpl: async url => {
    active++; maxActive = Math.max(maxActive, active); const id = Number(new URL(url).searchParams.get('COMMAND').replaceAll("'", '')); ids.push(id);
    await Promise.resolve(); active--; return { ok: true, json: async () => fakeResponse(id) };
  } });
  assert.deepEqual(ids, TARGETS.map(target => target.horizonsId)); assert.equal(maxActive, 1);
  const updated = JSON.parse(await readFile(join(directory, manifest.spacecraft[0].file), 'utf8'));
  assert.deepEqual(updated.communication, data[0].communication); assert.equal(updated.representativeDimensionKm, 0.004); assert.equal(updated.representativeDimensionDefinition, 'fixture'); assert.equal(available((await load(directory)).store), 5);
}));
test('途中のHorizons取得失敗で既存セットを一切変更しない', async () => withDirectory(async directory => {
  await seed(directory); const before = await files(directory); let count = 0;
  const options = parseArguments(['--output', directory, '--overwrite', '--start', '2020-01-01', '--end', '2020-01-03', '--data-version', 'test-b']);
  await assert.rejects(runUpdate(options, { log: () => {}, fetchImpl: async url => {
    if (++count === 3) throw new Error('Horizons unavailable'); const id = Number(new URL(url).searchParams.get('COMMAND').replaceAll("'", '')); return { ok: true, json: async () => fakeResponse(id) };
  } }), /Horizons unavailable/); assert.deepEqual(await files(directory), before);
}));
test('初回1機のCLI実行は外部通信前に拒否する', async () => withDirectory(async directory => {
  let called = false; await assert.rejects(runUpdate(parseArguments(['--output', directory, '--body', 'voyager-1']), { log: () => {}, fetchImpl: async () => { called = true; throw new Error('unexpected fetch'); } }), /初回/);
  assert.equal(called, false); assert.deepEqual(await readdir(directory), []);
}));
