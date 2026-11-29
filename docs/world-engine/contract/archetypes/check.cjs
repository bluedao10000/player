'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const Ajv2020 = require('ajv/dist/2020');
const schema = require('../world-blueprint.schema.json');
const { validate, candidate, hash, pilot } = require('../validate.cjs');
const fixtures = require('./fixtures.json');

const contract = path.dirname(pilot);
const archetypes = ['Village', 'Palace', 'City', 'School', 'Nature', 'Space'];
const id = schema.$defs.id;
const closed = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const array = items => ({ type: 'array', items });
const byId = additionalProperties => ({ type: 'object', propertyNames: id, additionalProperties });
const ajv = new Ajv2020({ allErrors: true });
const envelopeShape = ajv.compile(closed({
  envelopeVersion: { const: 'folio-archetype-study/1' },
  baseSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  archetype: { enum: archetypes },
  classification: { const: 'CREATIVE' },
  styles: array(closed({
    id,
    label: { type: 'string', minLength: 1 },
    materialColors: byId(byId({ type: 'string', pattern: '^#[0-9a-fA-F]{6}$' })),
  })),
  scenes: array(closed({ locationId: id, environment: { enum: ['indoor', 'outdoor'] } })),
  propPlacements: array(closed({ stateId: id, id, locationId: id, assetId: id, kitKey: id, offset: schema.$defs.placement.properties.offset })),
}));

const index = (rows, key = 'id') => new Map(rows.map(row => [row[key], row]));
const keyed = rows => Object.fromEntries(rows.map(({ id, ...data }) => [id, data]));
function unique(values, label) {
  assert.equal(new Set(values).size, values.length, `duplicate ${label}`);
}

function validateEnvelope({ blueprint: b, bytes, kits }, e) {
  assert.ok(envelopeShape(e), ajv.errorsText(envelopeShape.errors));
  assert.equal(e.baseSha256, hash(bytes), 'base SHA-256 mismatch');
  unique(e.styles.map(s => s.id), 'style');
  unique(e.scenes.map(s => s.locationId), 'scene');
  unique(e.propPlacements.map(p => `${p.stateId}/${p.id}`), 'state/prop');
  for (const style of e.styles) {
    for (const [assetId, colors] of Object.entries(style.materialColors)) {
      const kit = kits.get(assetId);
      assert.ok(kit, `unknown style asset ${assetId}`);
      for (const material of Object.keys(colors)) {
        assert.ok(Object.hasOwn(kit.materials, material), `unknown style material ${assetId}/${material}`);
      }
    }
  }
  const locations = index(b.locations);
  const states = index(b.timeStates);
  for (const scene of e.scenes) assert.ok(locations.has(scene.locationId), `unknown scene location ${scene.locationId}`);
  for (const prop of e.propPlacements) {
    const state = states.get(prop.stateId);
    const place = locations.get(prop.locationId);
    const models = kits.get(prop.assetId)?.models;
    assert.ok(state, `unknown prop state ${prop.stateId}`);
    assert.ok(place && place.firstEpisode <= state.episode, `prop location not visible ${prop.locationId}`);
    assert.ok(models && Object.hasOwn(models, prop.kitKey), `unknown prop model ${prop.assetId}/${prop.kitKey}`);
    const { lod0, lod1 } = models[prop.kitKey];
    const { min, max } = b.space.bounds;
    for (const part of [...lod0, ...lod1]) for (const [axis, localCm] of part.center.entries()) {
      const center = place.position[axis] + prop.offset[axis] + localCm / 100;
      const half = part.size[axis] / 200;
      assert.ok(min[axis] <= center - half && center + half <= max[axis], `prop exceeds world bounds ${prop.id}`);
    }
  }
}

function load(file, envelope) {
  const bytes = readFileSync(file);
  const blueprint = JSON.parse(bytes);
  const generated = validate(blueprint, contract);
  const kits = new Map(blueprint.assets.map(a => [a.id, JSON.parse(readFileSync(path.join(contract, a.path)))]));
  const data = { blueprint, bytes, kits, generated, envelope };
  validateEnvelope(data, envelope);
  return data;
}

// 地点目录从可读地点出发，按地点组织该态的角色、道具、热点和文章入口。
function directory({ blueprint: b, envelope: e }, stateId) {
  const state = b.timeStates.find(s => s.id === stateId);
  const places = b.locations.filter(l => l.firstEpisode <= state.episode);
  const ids = new Set(places.map(l => l.id));
  return {
    episode: state.episode,
    flags: state.flags,
    places: Object.fromEntries(places.map(l => {
      const environment = e.scenes.find(s => s.locationId === l.id)?.environment ?? null;
      const events = b.events.filter(item => item.locationId === l.id && item.stateId === stateId);
      return [l.id, {
        parentId: l.parentId,
        environment,
        xz: [l.position[0], l.position[2]],
        characters: state.placements.filter(p => p.locationId === l.id).map(p => p.characterId).sort(),
        props: e.propPlacements.filter(p => p.locationId === l.id && p.stateId === stateId).map(p => p.id).sort(),
        hotspots: keyed(b.hotspots.filter(h => h.locationId === l.id && h.stateIds.includes(stateId)).map(h => ({ id: h.id, eventId: h.eventId }))),
        readings: keyed(events.map(item => ({ id: item.id, href: item.storyLink.href, characterIds: item.characterIds, claims: item.claims }))),
      }];
    })),
    routes: b.routes.filter(r => ids.has(r.from) && ids.has(r.to)),
  };
}

// 空间清单从状态出发，以绝对 XYZ、资产模型和生效颜色装配数据，不实例化引擎对象。
function scene({ blueprint: b, envelope: e, kits }, stateId, styleId) {
  const state = index(b.timeStates).get(stateId);
  const style = styleId === undefined ? undefined : index(e.styles).get(styleId);
  if (styleId !== undefined) assert.ok(style, `unknown style ${styleId}`);
  const environments = index(e.scenes, 'locationId');
  const palettes = new Map(Object.entries(style?.materialColors ?? {}));
  function color(assetId, material) {
    const palette = palettes.get(assetId);
    return palette && Object.hasOwn(palette, material) ? palette[material] : kits.get(assetId).materials[material].color;
  }
  const model = ({ assetId, kitKey }) => ({
    assetId, kitKey,
    parts: kits.get(assetId).models[kitKey].lod0.map(p => ({
      shape: p.shape, center: p.center.map(cm => cm / 100), size: p.size.map(cm => cm / 100), color: color(assetId, p.material),
    })),
  });
  const places = new Map();
  for (const l of b.locations) {
    if (l.firstEpisode <= state.episode) places.set(l.id, { ...l, model: model(l), environment: environments.get(l.id)?.environment ?? null });
  }
  const worldPosition = ({ locationId, offset }) => places.get(locationId).position.map((value, i) => value + offset[i]);
  const characters = index(b.characters);
  const events = index(b.events);
  return {
    episode: state.episode, flags: state.flags, places,
    routes: b.routes.filter(({ from, to }) => places.has(from) && places.has(to)),
    characters: state.placements.map(p => ({ id: p.characterId, locationId: p.locationId, position: worldPosition(p), model: model(characters.get(p.characterId)) })),
    props: e.propPlacements.filter(p => p.stateId === stateId).map(p => ({ id: p.id, locationId: p.locationId, position: worldPosition(p), model: model(p) })),
    hotspots: b.hotspots.filter(h => h.stateIds.includes(stateId) && places.has(h.locationId)),
    readings: state.eventIds.map(id => events.get(id)),
    terrainColor: color(b.space.terrain.assetId, b.space.terrain.material),
  };
}

// 仅在断言时把空间清单折回目录形状，两条解释路径各自选择可见实体与回跳。
function sceneReadings({ episode, flags, places, routes, characters, props, hotspots, readings }) {
  const rows = new Map([...places].map(([id, l]) => [id, {
    parentId: l.parentId, environment: l.environment, xz: [l.position[0], l.position[2]], characters: [], props: [], hotspots: {}, readings: {},
  }]));
  for (const p of characters) rows.get(p.locationId).characters.push(p.id);
  for (const p of props) rows.get(p.locationId).props.push(p.id);
  for (const h of hotspots) rows.get(h.locationId).hotspots[h.id] = { eventId: h.eventId };
  for (const r of readings) rows.get(r.locationId).readings[r.id] = { href: r.storyLink.href, characterIds: r.characterIds, claims: r.claims };
  for (const p of rows.values()) { p.characters.sort(); p.props.sort(); }
  return { episode, flags, places: Object.fromEntries(rows), routes };
}

const village = load(pilot, fixtures.village);
const palace = load(path.join(__dirname, 'palace-v1.json'), fixtures.palace);

test('Village 两个配色只换原语材质和地表，目录、位姿及叙事一致', () => {
  const unpainted = ({ model, ...entity }) => ({
    ...entity,
    model: { ...model, parts: model.parts.map(({ color, ...part }) => part) },
  });
  for (const stateId of ['bells', 'lunch']) {
    const warm = scene(village, stateId, 'woodcut');
    const cool = scene(village, stateId, 'celadon');
    for (const view of [warm, cool]) assert.deepEqual(sceneReadings(view), directory(village, stateId));
    assert.deepEqual([warm.terrainColor, cool.terrainColor], ['#A7A364', '#7FA5A0']);
    const nearParts = view => view.places.get('village').model.parts;
    assert.deepEqual([nearParts(warm)[2].color, nearParts(cool)[2].color], ['#6C3F2A', '#436C71']);
    assert.equal(nearParts(warm)[0].color, '#9D9E8F');
    assert.deepEqual([...warm.places.values()].map(unpainted), [...cool.places.values()].map(unpainted));
    assert.deepEqual(warm.characters.map(unpainted), cool.characters.map(unpainted));
  }
  const early = scene(village, 'bells');
  const late = scene(village, 'lunch');
  const kakashi = view => view.characters.find(c => c.id === 'kakashi');
  assert.deepEqual([kakashi(early).locationId, kakashi(late).locationId], ['training-ground', 'training-ground']);
  assert.deepEqual([kakashi(early).position, kakashi(late).position], [[18, 0, -7], [18, 0, -5]]);
  assert.ok(!early.places.has('lunch-post') && late.places.has('lunch-post'));
  assert.deepEqual(early.hotspots.map(h => h.id), ['read-bells', 'inspect-lookout']);
  assert.equal(late.readings[0].storyLink.href, '/work/naruto-tv-2002/chapter/kakashis-decision#passage-shared-lunch');
  assert.deepEqual(scene(village, 'bells'), early);
  assert.equal(village.generated.length, 13);
  assert.equal(hash(JSON.stringify(village.generated)), '47ce1890e906918d29474f6832d85c3d8c0179643cff60ba0dea13df4cb9077b');
});

test('Palace 地点归属与进出路线独立，同一集的三次观察可换位置', () => {
  const expectedPlaces = {
    palace: [null, null],
    gate: ['palace', 'outdoor'],
    courtyard: ['palace', 'outdoor'],
    'medicine-hall': ['courtyard', 'outdoor'],
    pharmacy: ['medicine-hall', 'indoor'],
  };
  const expectedRoutes = [
    ['palace', 'gate', true, 'walk'], ['gate', 'courtyard', true, 'walk'],
    ['courtyard', 'medicine-hall', true, 'walk'], ['medicine-hall', 'pharmacy', true, 'jump'],
  ];
  const [dawn, noon, dusk] = ['dawn', 'noon', 'dusk'].map(stateId => {
    const view = scene(palace, stateId);
    const list = directory(palace, stateId);
    assert.deepEqual(sceneReadings(view), list);
    assert.deepEqual(Object.fromEntries(Object.entries(list.places).map(([id, p]) => [id, [p.parentId, p.environment]])), expectedPlaces);
    assert.deepEqual(list.routes.map(r => [r.from, r.to, r.bidirectional, r.mode]), expectedRoutes);
    return view;
  });
  assert.deepEqual([dawn.episode, noon.episode, dusk.episode], [1, 1, 1]);
  assert.deepEqual(noon.places.get('pharmacy').position, [15, 1, 9]);
  assert.deepEqual([dawn, noon, dusk].map(v => v.characters.map(c => [c.id, c.locationId, c.position])), [
    [['keeper', 'courtyard', [11, 0, 2]]], [['keeper', 'pharmacy', [17, 1, 10]]], [['keeper', 'pharmacy', [14, 1, 11]]],
  ]);
  assert.deepEqual([dawn, noon, dusk].map(v => v.readings.map(r => r.storyLink.href)), [
    ['/work/archetype-palace-fixture/chapter/palace-visit#passage-visit'],
    ['/work/archetype-palace-fixture/chapter/palace-visit'], [],
  ]);
  for (const removed of ['reach-hall', 'enter-room']) {
    const disconnected = structuredClone(palace.blueprint);
    disconnected.routes = disconnected.routes.filter(r => r.id !== removed);
    assert.throws(() => validate(disconnected, contract), /不可达地点/);
  }
  assert.throws(() => candidate(palace.blueprint, false), /不具备送审条件/);
});

test('道具快照可在同集换场或消失，复用同一内容地址和模型键', () => {
  const states = ['dawn', 'noon', 'dusk', 'dawn'];
  assert.deepEqual(states.map(id => scene(palace, id).props.map(({ id, locationId, position }) => [id, locationId, position])), [
    [['signpost', 'courtyard', [9, 0, 6]]], [['signpost', 'pharmacy', [16, 1, 8]]], [], [['signpost', 'courtyard', [9, 0, 6]]],
  ]);
  assert.deepEqual(palace.blueprint.assets, village.blueprint.assets);
  const model = scene(palace, 'noon').props[0].model;
  assert.equal(model.kitKey, 'post');
  assert.deepEqual(model, scene(village, 'lunch').places.get('lunch-post').model);
  assert.deepEqual(scene(palace, 'noon').places.get('pharmacy').model, scene(village, 'lunch').places.get('academy').model);
});

test('v1 可用有路线的静态地标摆放道具；封闭字段拒绝逐态道具和外观替换', () => {
  for (const edit of [
    b => { b.propPlacements = []; },
    b => { b.locations[0].environment = 'outdoor'; },
    b => { b.timeStates[0].propPlacements = []; },
    b => { b.timeStates[0].placements[0].kitKey = 'figure'; },
  ]) {
    const b = structuredClone(palace.blueprint);
    edit(b);
    assert.throws(() => validate(b, contract), /additional properties/);
  }
  const b = structuredClone(palace.blueprint);
  b.locations.push({ ...b.locations[2], id: 'static-sign', nodeType: 'landmark', parentId: 'courtyard', position: [9, 0, 6], kitKey: 'post' });
  b.routes.push({ ...b.routes[2], id: 'reach-sign', to: 'static-sign' });
  validate(b, contract);
  const withoutProps = { ...palace.envelope, propPlacements: [] };
  for (const state of b.timeStates) {
    const places = directory({ blueprint: b, envelope: withoutProps }, state.id).places;
    assert.ok(Object.hasOwn(places, 'static-sign'));
  }
});

test('封套拒绝错版、坏引用、未来集泄漏、重复同态实例和越界', () => {
  for (const [data, edit, error] of [
    [palace, e => { e.envelopeVersion = 'folio-archetype-study/2'; }, /constant/],
    [palace, e => { e.baseSha256 = '0'.repeat(64); }, /base SHA-256 mismatch/],
    [palace, e => { e.scenes[0].locationId = 'missing'; }, /unknown scene location/],
    [palace, e => { e.propPlacements[0].stateId = 'missing'; }, /unknown prop state/],
    [palace, e => { e.propPlacements[0].kitKey = 'missing'; }, /unknown prop model/],
    [palace, e => { e.propPlacements.push(e.propPlacements[0]); }, /duplicate state\/prop/],
    [palace, e => { e.propPlacements[0].offset[0] = 32; }, /prop exceeds world bounds/],
    [village, e => { e.styles[0].materialColors['village-kit'].missing = '#123456'; }, /unknown style material/],
    [village, e => { e.propPlacements.push({ ...fixtures.palace.propPlacements[0], stateId: 'bells', locationId: 'lunch-post' }); }, /prop location not visible/],
  ]) {
    const envelope = structuredClone(data.envelope);
    edit(envelope);
    assert.throws(() => validateEnvelope(data, envelope), error);
  }
});
