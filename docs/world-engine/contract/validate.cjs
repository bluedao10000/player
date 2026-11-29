// 离线契约工具，不是引擎、服务或发布器。只读取明确指定的本地文件。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const Ajv2020 = require('ajv/dist/2020');
const schema = require('./world-blueprint.schema.json');
const root = path.resolve(__dirname, '../../..');
const pilot = path.join(__dirname, 'naruto-pilot.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ajv = new Ajv2020({ strict: true, allErrors: true });
const blueprintSchema = ajv.compile(schema);
const kitSchema = ajv.compile({ $ref: `${schema.$id}#/$defs/kit` });
const readerSchema = ajv.compile({ $ref: `${schema.$id}#/$defs/readerBundle` });
function insist(ok, message) { if (!ok) throw Error(message); }
function conforms(check, value, path) {
  if (!check(value)) throw Error(`${path}: ` + ajv.errorsText(check.errors, { separator: '; ' }));
}
function inside(base, relative) {
  insist(!path.isAbsolute(relative) && relative.split('/').every(x => x && x !== '.' && x !== '..'), `不安全的相对路径 ${relative}`);
  const resolved = fs.realpathSync(path.resolve(base, relative));
  insist(resolved.startsWith(fs.realpathSync(base) + path.sep), `路径逃出根目录 ${relative}`);
  return resolved;
}
function index(rows, key = 'id', group = key) {
  const map = new Map();
  for (const row of rows) {
    insist(!map.has(row[key]), `${group}: 重复 ${row[key]}`);
    map.set(row[key], row);
  }
  return map;
}
function get(map, key, context) {
  insist(map.has(key), `${context}: 未知引用 ${key}`);
  return map.get(key);
}
function dag(map, deps, context) {
  const visiting = new Set(), done = new Set(), ordered = [];
  function visit(row) {
    if (done.has(row.id)) return;
    insist(!visiting.has(row.id), `${context}: 环经过 ${row.id}`);
    visiting.add(row.id);
    for (const id of deps(row)) visit(get(map, id, context));
    visiting.delete(row.id); done.add(row.id); ordered.push(row);
  }
  for (const row of map.values()) visit(row);
  return ordered;
}
function pointer(obj, ptr) {
  return ptr.slice(1).split('/').reduce((v, raw) => {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    insist(!/~(?![01])/.test(raw) && v !== null && typeof v === 'object' && Object.hasOwn(v, key), `无效证据指针 ${ptr}`);
    return v[key];
  }, obj);
}
const equalSet = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
const ascii = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function generate(doc) {
  const rows = [];
  for (const r of [...doc.generation.rules].sort((a, b) => ascii(a.id, b.id))) {
    for (let i = 0; i < r.count; i++) {
      const digest = createHash('sha256').update(`${doc.generation.seed}/${r.id}/${i}`, 'utf8').digest();
      const word = k => digest.readUInt32BE(4 * k);
      const [x, z] = [0, 1].map(k => r.minXZ[k] + word(k) % (r.maxXZ[k] - r.minXZ[k] + 1));
      rows.push([r.id, i, r.assetId, r.kitKey, x, doc.space.terrain.height, z, word(2) % 360, 80 + word(3) % 41]);
    }
  }
  return rows;
}
function validate(doc, base = __dirname) {
  conforms(blueprintSchema, doc, 'blueprint');
  const maps = Object.fromEntries(['assets','evidence','locations','routes','characters','relationships','events','timeStates','hotspots'].map(k => [k, index(doc[k], 'id', k)]));
  const { assets, locations, characters, timeStates, events, evidence } = maps;
  const eps = index(doc.episodes, 'episode');
  const { metadata: m, space } = doc, { firstEpisode, lastEpisode } = m.scope;
  insist(lastEpisode - firstEpisode + 1 === eps.size && [...eps.keys()].every(n => firstEpisode <= n && n <= lastEpisode), '集数范围缺失、倒置或重复');
  const episode = (n, ctx) => get(eps, n, ctx);
  const visible = (row, ep, ctx) => insist(row.firstEpisode <= ep, `${ctx}: 超出可见集数 ${row.id}`);
  for (const key of ['chapterSlug','sceneSlug']) index(doc.episodes, key);
  for (const key of ['anchor','extensionId']) index(doc.episodes.filter(e => e[key] !== null), key);
  const binding = doc.sourceSnapshot, bytes = fs.readFileSync(inside(root, binding.path));
  insist(hash(bytes) === binding.sha256, '来源快照 SHA-256 不符');
  const src = JSON.parse(bytes);
  insist(src.world === m.worldSlug && src.world === m.edition.slug && src.provider === m.edition.provider && src.externalID === m.edition.externalId && src.year === m.edition.year && src.edition === m.edition.label, '作品/版本与来源不匹配');
  const srcEpisodes = index(src.episodes, 'number'), srcPeople = index(src.people, 'slug');
  for (const e of eps.values()) {
    const s = get(srcEpisodes, e.episode, '来源分集');
    insist(s.slug === e.chapterSlug && s.sceneSlug === e.sceneSlug && s.place === e.place && s.official === e.officialUrl, `来源映射不符: 第${e.episode}集`);
  }
  let reader = null;
  if (doc.readerSnapshot !== null) {
    const buf = fs.readFileSync(inside(base,doc.readerSnapshot.path));
    insist(hash(buf) === doc.readerSnapshot.sha256, '读者节选 SHA-256 不符');
    reader = JSON.parse(buf); conforms(readerSchema,reader,'reader-passages');
    insist(reader.worldSlug === m.worldSlug && reader.workId === m.workId && reader.worldRevision === m.sourceWorldRevision, '读者节选跨作品或修订');
    const keys = new Set();
    for (const p of reader.passages) {
      const ep = episode(p.episode,p.blockKey), key = `${p.chapterSlug}/${p.blockKey}`;
      insist(!keys.has(key) && p.chapterSlug === ep.chapterSlug && (p.anchor === null || p.anchor === ep.anchor), `读者节选段落定位错误 ${key}`);
      keys.add(key);
      insist(p.href === `/work/${m.worldSlug}/chapter/${p.chapterSlug}${p.anchor ? '#'+p.anchor : ''}`, `读者节选回跳错误 ${key}`);
    }
  }
  for (const e of evidence.values()) {
    const ep = episode(e.episode, e.id);
    if (e.kind === 'reader') {
      insist(reader && /^\/passages\/(0|[1-9][0-9]*)$/.test(e.pointer) && e.url === null && pointer(reader,e.pointer).episode === e.episode, `读者证据错集或缺少节选 ${e.id}`);
      continue;
    }
    const val = pointer(src, e.pointer);
    const indexInPlan = src.episodes.findIndex(row => row.number === e.episode);
    insist(e.pointer === `/episodes/${indexInPlan}` || e.pointer.startsWith(`/episodes/${indexInPlan}/`), `证据跨集 ${e.id}`);
    insist(e.kind === 'official' ? e.url === ep.officialUrl && e.url === val : e.url === null, `证据来源错误 ${e.id}`);
  }
  function claims(row, last) {
    if ('summary' in row) insist(row.claims.some(c => c.text === row.summary), `${row.id}: 摘要未分类`);
    for (const c of row.claims) {
      const refs = c.evidenceIds.map(id => get(evidence, id, row.id));
      insist(refs.every(e => e.episode <= last), `${row.id}: 断言引用未来集`);
      insist(c.kind === 'CREATIVE' ? refs.length === 0 : refs.length > 0, `${row.id}: 断言证据数量不符`);
      if (c.kind === 'CANON') insist(refs.some(e => e.kind === 'official'), `${row.id}: CANON 缺少直接官方来源`);
    }
  }
  const kits = new Map();
  dag(assets, a => a.dependencies, '资产依赖');
  for (const a of assets.values()) {
    insist(a.path === `assets/${a.sha256}.json`, `资产地址非内容地址 ${a.id}`);
    const f = inside(base, a.path);
    insist(fs.statSync(f).size === a.bytes, `资产字节数不符 ${a.id}`);
    const raw = fs.readFileSync(f);
    insist(hash(raw) === a.sha256, `资产 SHA-256 不符 ${a.id}`);
    const k = JSON.parse(raw); conforms(kitSchema, k, a.id);
    for (const [name, model] of Object.entries(k.models)) {
      insist(model.lod1.length <= model.lod0.length, `远景 LOD 比近景更重 ${name}`);
      for (const p of [...model.lod0, ...model.lod1]) insist(Object.hasOwn(k.materials, p.material), `模型材质不存在 ${name}/${p.material}`);
    }
    kits.set(a.id, k);
  }
  function model(r) {
    const k = get(kits, r.assetId, r.id);
    insist(Object.hasOwn(k.models, r.kitKey), `模型不存在 ${r.id}/${r.kitKey}`);
    return k.models[r.kitKey];
  }
  const { min, max } = space.bounds;
  insist(min.every((v, i) => v < max[i]), '空间边界倒置');
  const bounds = (p, ctx) => insist(p.every((x, i) => min[i] <= x && x <= max[i]), `${ctx}: 越出空间边界`);
  insist(Object.hasOwn(get(kits, space.terrain.assetId, '地形').materials, space.terrain.material), '地形材质不存在');
  bounds([min[0], space.terrain.height, min[2]], '地形');
  // 原语包围盒八角，先厘米转米、缩放、绕 +Y 旋转，再加绝对世界坐标。
  function footprint(r, p, yaw, scale, ctx, lift = 0) {
    const theta = yaw * Math.PI / 180, co = Math.cos(theta), si = Math.sin(theta), f = scale / 100;
    const mesh = model(r);
    for (const part of [...mesh.lod0, ...mesh.lod1]) for (const a of [-.5,.5]) for (const b of [-.5,.5]) for (const c of [-.5,.5]) {
      const [x,y,z] = part.center.map((v,i) => f*(v + [a,b,c][i]*part.size[i]));
      bounds([p[0]+co*x+si*z,p[1]+y,p[2]-si*x+co*z],ctx);
      if (lift) bounds([p[0]+co*x+si*z,p[1]+y+lift,p[2]-si*x+co*z],ctx);
    }
  }
  dag(locations, l => l.parentId === null ? [] : [l.parentId], '地点层级');
  insist(doc.locations.filter(l => l.parentId === null).length === 1, '需要唯一地点根');
  for (const l of locations.values()) {
    episode(l.firstEpisode,l.id); claims(l,l.firstEpisode); bounds(l.position,l.id); footprint(l,l.position,l.rotationY,l.scale,l.id);
    if (l.parentId !== null) visible(get(locations,l.parentId,l.id),l.firstEpisode,l.id);
    if (l.sourcePlace !== null) insist(doc.episodes.some(e => e.place === l.sourcePlace), `地点来源不存在 ${l.id}`);
  }
  for (const r of doc.routes) {
    get(locations,r.from,r.id); get(locations,r.to,r.id); insist(r.from !== r.to, `路线自环 ${r.id}`);
  }
  index(doc.characters.filter(c => c.sourceSlug !== null),'sourceSlug');
  for (const ch of characters.values()) {
    episode(ch.firstEpisode,ch.id); claims(ch,ch.firstEpisode); model(ch);
    if (ch.sourceSlug !== null) get(srcPeople,ch.sourceSlug,ch.id);
    if (ch.initialLocationId !== null) get(locations,ch.initialLocationId,ch.id);
    insist(Object.hasOwn(get(kits,ch.assetId,ch.id).animations,ch.behavior.animation), `动画不存在 ${ch.id}`);
  }
  for (const r of doc.relationships) {
    episode(r.firstEpisode,r.id); claims(r,r.firstEpisode);
    for (const id of [r.from,r.to]) visible(get(characters,id,r.id),r.firstEpisode,r.id);
  }
  const states = dag(timeStates, s => s.afterStateId === null ? [] : [s.afterStateId], '时间态');
  const initial = get(timeStates,doc.initialStateId,'初态');
  insist(initial.afterStateId === null && states.filter(s => s.afterStateId === null).length === 1,'时间态初始指针不唯一');
  dag(events, e => e.requiresEventIds, '事件前置');
  for (const e of events.values()) {
    const ep = episode(e.episode,e.id); claims(e,e.episode);
    const s = get(timeStates,e.stateId,e.id);
    insist(s.episode === e.episode && s.eventIds.includes(e.id), `${e.id}: 时间态与事件不互指`);
    visible(get(locations,e.locationId,e.id),e.episode,e.id);
    for (const id of e.characterIds) visible(get(characters,id,e.id),e.episode,e.id);
    const l = e.storyLink;
    insist(l.chapterSlug === ep.chapterSlug && (l.sceneSlug === null || l.sceneSlug === ep.sceneSlug) && (l.anchor === null || (l.sceneSlug !== null && l.anchor === ep.anchor)), `故事回跳跨章/错锚 ${e.id}`);
    insist(l.href === `/work/${m.worldSlug}/chapter/${l.chapterSlug}${l.anchor === null ? '' : '#'+l.anchor}`, `故事回跳错误 ${e.id}`);
    if (e.trigger === 'after') insist(e.requiresEventIds.length > 0, `自动事件缺少前置事件 ${e.id}`);
  }
  const history = new Map();
  for (const s of states) {
    episode(s.episode,s.id); claims(s,s.episode);
    const prev = history.get(s.afterStateId);
    if (s.afterStateId !== null) insist(get(timeStates,s.afterStateId,s.id).episode <= s.episode, `时间态逆序 ${s.id}`);
    const seen = new Set(prev?.seen), flags = new Set(prev?.flags);
    let last = -1;
    for (const id of s.eventIds) {
      const e = get(events,id,s.id);
      insist(e.stateId === s.id && e.atMs >= last, `时间态内的事件顺序不符 ${id}`); last = e.atMs;
      insist(e.requiresEventIds.every(id => seen.has(id)) && e.requiresFlags.every(f => flags.has(f)), `前置条件未满足 ${id}`);
      seen.add(id); for (const fx of e.effects) flags.add(fx.flag);
    }
    insist(equalSet(flags,new Set(s.flags)),`结算标志与事件效果不一致 ${s.id}`);
    history.set(s.id,{ seen, flags });
    const placements = index(s.placements,'characterId',s.id);
    for (const pl of placements.values()) {
      const ch = get(characters,pl.characterId,s.id), l = get(locations,pl.locationId,s.id);
      visible(ch,s.episode,s.id); visible(l,s.episode,s.id);
      insist(ch.behavior.mode !== 'archive', `档案人物被放入现场 ${ch.id}`);
      const p = l.position.map((v,i) => v + pl.offset[i]); bounds(p,s.id);
      footprint(ch,p,0,1,ch.id,get(kits,ch.assetId,ch.id).animations[ch.behavior.animation].amplitudeCm/100);
    }
    for (const id of s.eventIds) for (const person of events.get(id).characterIds) insist(placements.has(person), `叙事事件出场者缺少时间态位置 ${id}/${person}`);
    if (s.id === initial.id) for (const ch of characters.values()) insist((placements.get(ch.id)?.locationId ?? null) === ch.initialLocationId, `人物初态不符 ${ch.id}`);
    const vertex = doc.locations.filter(l => l.firstEpisode <= s.episode);
    const reachable = new Set(vertex.filter(l => l.parentId === null).map(l => l.id));
    let n; do { n = reachable.size; for (const r of doc.routes) {
      if ([r.from,r.to].some(id => locations.get(id).firstEpisode > s.episode)) continue;
      if (reachable.has(r.from)) reachable.add(r.to);
      if (r.bidirectional && reachable.has(r.to)) reachable.add(r.from);
    } } while (n !== reachable.size);
    insist(reachable.size === vertex.length, `时间态有不可达地点 ${s.id}`);
  }
  for (const h of doc.hotspots) {
    const l = get(locations,h.locationId,h.id), e = h.eventId === null ? null : get(events,h.eventId,h.id);
    insist((h.action === 'open-event') === !!e && (!e || e.locationId === h.locationId), `热点动作/位置错误 ${h.id}`);
    for (const id of h.stateIds) { const s = get(timeStates,id,h.id); visible(l,s.episode,h.id); insist(!e || s.eventIds.includes(e.id), `热点跨时间态 ${h.id}`); }
  }
  const rules = index(doc.generation.rules);
  insist(doc.generation.rules.reduce((n,r) => n+r.count,0) <= 8192, '散布实例超出上限');
  for (const r of rules.values()) {
    model(r); insist(r.minXZ.every((v,i) => v <= r.maxXZ[i]), `生成范围倒置 ${r.id}`);
    for (const a of [r.minXZ,r.maxXZ]) bounds([a[0],space.terrain.height,a[1]],r.id);
  }
  const rows = generate(doc);
  for (const [id,, , ,x,y,z,yaw,scale] of rows) footprint(rules.get(id),[x,y,z],yaw,scale/100,id);
  insist(hash(JSON.stringify(rows)) === doc.generation.expectedSha256,'确定性生成摘要不符');
  insist((m.revision === 1) === (doc.review.previousSha256 === null), '修订与前版摘要不符');
  return rows;
}

// 只比较已经分别验证的两份不可变输入；前版文件原始字节摘要构成版本链。
function compare(previous, bytes, doc) {
  const a = previous.metadata, b = doc.metadata;
  insist(b.revision === a.revision+1 && doc.review.previousSha256 === hash(bytes),'版本链不连续');
  insist(a.id === b.id && a.workId === b.workId && a.worldSlug === b.worldSlug && ['slug','provider','externalId','year','format','label'].every(k => a.edition[k] === b.edition[k]),'迁移偷换作品或版本');
  insist(b.scope.firstEpisode <= a.scope.firstEpisode && b.scope.lastEpisode >= a.scope.lastEpisode,'迁移缩小既有范围');
  for (const key of ['locations','routes','characters','relationships','events','timeStates','hotspots','assets']) {
    const next = index(doc[key]); for (const row of previous[key]) get(next,row.id,`迁移丢失 ${key}`);
  }
  const ep = index(doc.episodes,'episode');
  for (const old of previous.episodes) {
    const cur = get(ep,old.episode,'迁移分集');
    insist(['chapterSlug','sceneSlug','place','extensionId','anchor','officialUrl'].every(k => old[k] === null || old[k] === cur[k]),'迁移破坏阅读定位');
  }
  const ch = index(doc.characters), loc = index(doc.locations), ev = index(doc.events);
  for (const c of previous.characters) insist(c.sourceSlug === ch.get(c.id).sourceSlug,`迁移重用人物 ID ${c.id}`);
  for (const l of previous.locations) insist(l.sourcePlace === loc.get(l.id).sourcePlace,`迁移重用地点 ID ${l.id}`);
  for (const e of previous.events) insist(e.storyLink.href === ev.get(e.id).storyLink.href,`迁移破坏事件回跳 ${e.id}`);
}
function candidate(doc, previousProvided) {
  const { review: r, metadata: m } = doc;
  insist(r.stage === 'candidate' && m.rights === 'cleared-for-publication' && m.sourceVersionId !== null && m.sourceWorldRevision !== null && r.rightsReviewRef && r.contentReviewRef && doc.assets.every(a => a.license.usage === 'redistributable'), '不具备送审条件：核对来源版本、版权、资产分发权及审核凭证');
  insist(m.revision === 1 || previousProvided, '送审须核验前版文件');
}
function load(p) {
  const bytes = fs.readFileSync(p); return { bytes, doc: JSON.parse(bytes), base: path.dirname(path.resolve(p)) };
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2); let file, prev, emit = false, gate = false;
    while (args.length) {
      const a = args.shift();
      if (a === '--generate') emit = true;
      else if (a === '--publish-check') gate = true;
      else if (a === '--previous' && args.length && !prev) prev = args.shift();
      else if (a.startsWith('-') || file) throw Error('用法: node validate.cjs [蓝图.json] [--generate] [--previous 前版.json] [--publish-check]');
      else file = a;
    }
    const now = load(file || pilot), rows = validate(now.doc,now.base);
    if (prev) { const old = load(prev); validate(old.doc,old.base); compare(old.doc,old.bytes,now.doc); }
    if (gate) candidate(now.doc,!!prev);
    if (emit) process.stdout.write(JSON.stringify(rows));
    else console.log(`通过：${now.doc.metadata.id} r${now.doc.metadata.revision}；${now.doc.locations.length} 地点、${now.doc.characters.length} 人物、${now.doc.events.length} 事件、${now.doc.timeStates.length} 时间态、${rows.length} 生成实例。\n蓝图文件 SHA-256: ${hash(now.bytes)}${gate ? '\n静态送审预检通过；未核销凭证，未发布。' : ''}`);
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { validate, generate, compare, candidate, hash, pilot };
