import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { bundleOptions } from '../scripts/bundle-options.ts';
import type { CookbookClient, Recipe, ShoppingItem } from '../src/api/index.js';
import type { LiveCollection } from '../src/api/firestore/liveCollection.js';

type Plan = typeof import('../src/domain/shopping/plan.js');
type Api = typeof import('../src/api/shopping/shopping.js') &
  typeof import('../src/tools/shopping/shared.js');

describe('shopping items', () => {
  let dir: string;
  let plan: Plan;
  let api: Api;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cookbook-shopping-'));
    const outfile = join(dir, 'shopping.mjs');
    await build({
      ...bundleOptions,
      stdin: {
        contents: [
          "export * from './src/domain/shopping/plan.ts';",
          "export * from './src/api/shopping/shopping.ts';",
          "export { applyPlan } from './src/tools/shopping/shared.ts';",
        ].join('\n'),
        resolveDir: bundleOptions.absWorkingDir,
        loader: 'ts',
      },
      outfile,
      logLevel: 'silent',
    });
    const bundle = await import(pathToFileURL(outfile).href);
    plan = bundle;
    api = bundle;
  });
  after(() => rm(dir, { recursive: true, force: true }));

  //#region read side
  it('reads recipeserve, defaulting to 1 as the app does', async () => {
    const shopping = new api.ShoppingApi(() =>
      fakeCollection([
        { id: 'a', data: { name: 'rice', qty: 1, measure: 'cup', serving: 8, recipeserve: 4 } },
        { id: 'b', data: { name: 'milk', qty: 2, measure: 'cup', serving: 4 } },
        { id: 'c', data: { name: 'eggs', qty: 6, measure: '', recipeserve: 0 } },
      ]),
    );
    const items = await shopping.items('list');
    assert.deepEqual(
      items.map((i) => [i.serving, i.recipeserve]),
      [
        [8, 4],
        [4, 1],
        [1, 1],
      ],
    );
    assert.deepEqual(items.map(plan.effectiveQty), [2, 8, 6]);
  });

  it('labels an app-shaped item at the quantity the app shows', () => {
    const rice = item({ name: 'rice', item: '1 cup rice', qty: 1, measure: 'cup' });
    assert.equal(plan.itemLabel(rice), '1 cup rice');
    assert.equal(plan.itemLabel({ ...rice, serving: 8, recipeserve: 4 }), '2 cup rice');
  });
  //#endregion

  //#region write side
  it('adds the final quantity with serving and recipeserve of 1', () => {
    const lines = plan.recipeLines(recipe(8), 1);
    const { adds } = plan.planAdditions([], lines, new Map(), 42);
    const rice = adds.find((a) => a.name === 'rice')!;
    assert.deepEqual(
      [rice.qty, rice.measure, rice.serving, rice.recipeserve, rice.recipe],
      [2, 'cup', 1, 1, 42],
    );
  });

  it('scales a recipe to the requested servings without the app scaling it again', () => {
    const lines = plan.recipeLines(recipe(8), 4 / 8);
    const { adds } = plan.planAdditions([], lines, new Map(), 42);
    const rice = adds.find((a) => a.name === 'rice')!;
    assert.equal(plan.effectiveQty(rice), 1);
  });

  it('rounds packaged items up to whole packages', () => {
    const lines = plan.recipeLines(recipe(8), 12 / 8);
    const { adds } = plan.planAdditions([], lines, new Map(), 42);
    const beans = adds.find((a) => a.name === '15 oz can black beans')!;
    assert.equal(plan.effectiveQty(beans), 2);
    assert.equal(beans.item, '2 × 15 oz can black beans');
  });

  it('merges into an app-shaped item using the quantity the app shows', () => {
    // the app added 1 cup from a 4-serving recipe at 8 servings: it shows 2 cups
    const rice = item({
      name: 'rice',
      item: '1 cup rice',
      qty: 1,
      measure: 'cup',
      serving: 8,
      recipeserve: 4,
    });
    const lines = [{ name: 'rice', qty: 1, measure: 'cup' }];
    const { adds, merges } = plan.planAdditions([rice], lines, new Map(), 0);
    assert.equal(adds.length, 0);
    assert.deepEqual([merges[0].qty, merges[0].measure, merges[0].text], [3, 'cup', '3 cup rice']);
  });

  it('merges packaged items by count', () => {
    const beans = item({
      name: '15 oz can black beans',
      item: '1 × 15 oz can black beans',
      qty: 1,
      measure: '',
    });
    const lines = plan.recipeLines(recipe(8), 12 / 8);
    const { merges } = plan.planAdditions([beans], lines, new Map(), 42);
    assert.equal(merges.find((m) => m.item.id === beans.id)?.text, '3 × 15 oz can black beans');
  });

  it('writes a merge as a normalized item', async () => {
    const rice = item({ name: 'rice', qty: 1, measure: 'cup', serving: 8, recipeserve: 4 });
    const writes: unknown[] = [];
    const client = { shopping: new api.ShoppingApi(() => fakeCollection([], writes)) };
    const lines = [{ name: 'rice', qty: 1, measure: 'cup' }];
    const merged = plan.planAdditions([rice], lines, new Map(), 0);
    await api.applyPlan(client as unknown as CookbookClient, 'list', merged);
    assert.deepEqual(writes, [
      [
        'patch',
        rice.id,
        { qty: 3, measure: 'cup', item: '3 cup rice', serving: 1, recipeserve: 1 },
      ],
    ]);
  });
  //#endregion
});

//#region fixtures
function item(fields: Partial<ShoppingItem>): ShoppingItem {
  return {
    id: 'item',
    name: '',
    item: '',
    qty: 0,
    measure: '',
    aisle: '',
    complete: false,
    serving: 1,
    recipeserve: 1,
    recipe: 0,
    ...fields,
  };
}

function fakeCollection(
  docs: { id: string; data: Record<string, unknown> }[],
  writes: unknown[] = [],
): LiveCollection {
  const batch = {
    add: (fields: unknown) => (writes.push(['add', fields]), 'new'),
    set: (id: string, fields: unknown) => writes.push(['set', id, fields]),
    patch: (id: string, fields: unknown) => writes.push(['patch', id, fields]),
    delete: (ids: unknown) => writes.push(['delete', ids]),
  };
  return {
    docs: async () => docs as Awaited<ReturnType<LiveCollection['docs']>>,
    open: () => {},
    write: async (build) => build(batch as Parameters<typeof build>[0]),
    [Symbol.asyncDispose]: async () => {},
  };
}

function recipe(serving: number): Recipe {
  return {
    id: 42,
    name: 'Rice and beans',
    category: [],
    desc: '',
    preptime: 0,
    cooktime: 0,
    serving,
    fave: false,
    rating: 0,
    cookcount: 0,
    lastcook: null,
    source: '',
    notes: '',
    created: '2026-01-01T00:00:00.000Z',
    changed: '2026-01-01T00:00:00.000Z',
    video: '',
    nutrition: '',
    pairings: '',
    displayphoto: '',
    photos: [],
    links: [],
    ingredientstype: 0,
    othertime: 0,
    othertimetype: '',
    servingtype: '',
    ingredients: [
      { id: 1, quantity: 2, measure: 'cup', name: 'rice', notes: '', group: '' },
      { id: 2, quantity: 15, measure: 'oz', name: 'can black beans', notes: '', group: '' },
    ],
    instructions: [],
  };
}
//#endregion
