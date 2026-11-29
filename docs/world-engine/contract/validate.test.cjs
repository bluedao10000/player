'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validate, generate, compare, candidate, hash, pilot } = require('./validate.cjs');
const base = path.dirname(pilot), raw = fs.readFileSync(pilot), fresh = () => JSON.parse(raw);
const invalid = (edit, message) => { const d = fresh(); edit(d); assert.throws(() => validate(d),message); };

test('完整试点：结构、主键、资产和真实来源快照', () => {
  const d = fresh(); const rows = validate(d);
  assert.deepEqual([d.locations.length,d.characters.length,d.events.length,d.timeStates.length,rows.length],[6,6,3,2,13]);
  assert.deepEqual(d.timeStates.map(s => s.placements.length),[4,4]);
});
test('生成向量可逐字节复现，不依赖规则登记顺序', () => {
  const d = fresh(), first = generate(d); d.generation.rules.reverse();
  const reversed = validate(d); assert.deepEqual(first,reversed);
  assert.deepEqual(first[0],['north-trees',0,'village-kit','tree',30,0,-21,282,109]);
  assert.equal(hash(JSON.stringify(first)),'47ce1890e906918d29474f6832d85c3d8c0179643cff60ba0dea13df4cb9077b');
});
for (const [label,edit,reason] of [
  ['未知契约版本',d => d.schemaVersion='2.0.0',/constant/],
  ['拒绝额外字段',d => d.events[0].script='custom',/additional properties/],
  ['重复 ID',d => d.locations.push(d.locations[0]),/重复/],
  ['未知引用',d => d.routes[0].to='absent',/未知引用/],
  ['地点层级循环',d => d.locations[0].parentId='academy',/环经过/],
  ['资产循环',d => d.assets[0].dependencies.push('village-kit'),/环经过/],
  ['事件循环',d => d.events[0].requiresEventIds=['team-accepted'],/环经过/],
  ['时间态循环',d => d.timeStates[0].afterStateId='lunch',/环经过/],
  ['版本错配',d => d.metadata.edition.externalId='999',/作品\/版本/],
  ['源文件变更',d => d.sourceSnapshot.sha256='0'.repeat(64),/快照 SHA/],
  ['已发布读者节选变更',d => d.readerSnapshot.sha256='0'.repeat(64),/节选 SHA/],
  ['把其他章节的段落当成本集出处',d => d.evidence.find(e => e.id==='read-bells').pointer='/passages/2',/读者证据错集/],
  ['读者节选作品主键不符',d => d.metadata.workId='00000000-0000-0000-0000-000000000000',/跨作品或修订/],
  ['证据指针越界',d => d.evidence[0].pointer='/episodes/999',/无效证据指针/],
  ['证据错集',d => d.evidence[0].episode=2,/证据跨集/],
  ['引用未来证据',d => d.characters[0].claims[0].evidenceIds=['plan-5'],/未来集/],
  ['来源等级冒充官方',d => d.events[0].claims[0].kind='CANON',/缺少直接官方/],
  ['无出处推断',d => d.events[2].claims[1].evidenceIds=[],/证据数量/],
  ['场景错章',d => d.events[0].storyLink.chapterSlug='kakashis-decision',/错锚/],
  ['原段错链',d => d.events[1].storyLink.href='/work/naruto-tv-2002/chapter/kakashis-decision#other',/故事回跳错误/],
  ['集数范围缺口',d => d.metadata.scope.lastEpisode=4,/集数范围/],
  ['初态提前透露地点',d => d.timeStates[0].placements[0].locationId='lunch-post',/超出可见集数/],
  ['档案人物偷入现场',d => d.timeStates[0].placements[0].characterId='iruka',/档案人物/],
  ['断开路线',d => { d.routes=d.routes.filter(r => r.to!=='lunch-post'); },/不可达地点/],
  ['坐标越界',d => d.locations[0].position=[200,0,0],/越出空间边界/],
  ['模型占地越界',d => d.locations[0].scale=25,/越出空间边界/],
  ['材质缺失',d => d.space.terrain.material='unknown',/材质不存在/],
  ['模型缺失',d => d.locations[1].kitKey='missing',/模型不存在/],
  ['动画缺失',d => d.characters[1].behavior.animation='missing',/动画不存在/],
  ['热点跨态',d => d.hotspots[0].stateIds=['lunch'],/热点跨时间态/],
  ['缺少前置旗标',d => d.events[1].requiresFlags=['no-such-flag'],/前置条件未满足/],
  ['未结算效果',d => d.timeStates[1].flags.pop(),/结算标志/],
  ['同态事件次序错误',d => d.timeStates[1].eventIds.reverse(),/前置条件未满足/],
  ['错误生成摘要',d => d.generation.seed='different',/确定性生成摘要/],
  ['路径逃逸',d => d.sourceSnapshot.path='docs/../apps/file.json',/不安全的相对路径/],
]) test(label,() => invalid(edit,reason));

test('读取真实原件字节，不能仅比登记值、文件名或长度',t => {
  const d = fresh(), temp=fs.mkdtempSync(path.join(os.tmpdir(),'folio-contract-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  fs.copyFileSync(path.join(base,d.readerSnapshot.path),path.join(temp,d.readerSnapshot.path));
  fs.mkdirSync(path.join(temp,'assets')); const a = d.assets[0], altered=fs.readFileSync(path.join(base,a.path));
  altered[0] ^= 1; fs.writeFileSync(path.join(temp,a.path),altered);
  assert.throws(() => validate(d,temp),/资产 SHA-256/);
});
test('只读版本比较：拒绝断链、稳定键丢失、原有段落锚点改变',() => {
  const old = fresh(), next = fresh(); next.metadata.revision++; next.review.previousSha256 = hash(raw);
  validate(next); compare(old,raw,next);
  assert.throws(() => compare(old,Buffer.from('wrong'),next),/版本链不连续/);
  const removed = structuredClone(next); removed.locations.pop(); assert.throws(() => compare(old,raw,removed),/迁移丢失/);
  next.episodes[3].anchor = 'changed'; assert.throws(() => compare(old,raw,next),/破坏阅读定位/);
});
test('送审预检：草稿永不通过，清权也不等于发布',() => {
  const d = fresh(); assert.throws(() => candidate(d,false),/不具备送审条件/);
  d.review.stage='candidate'; d.metadata.rights='cleared-for-publication';
  d.review.rightsReviewRef='test-only-rights'; d.review.contentReviewRef='test-only-content';
  assert.throws(() => candidate(d,false),/不具备送审条件/);
  d.assets[0].license.usage='redistributable'; candidate(d,false);
  d.metadata.revision++; assert.throws(() => candidate(d,false),/核验前版/);
});
