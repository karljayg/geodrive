import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS_MOST, DRAW_BEHIND, HeardAgents, QUIET, cleanAgentMembers, packAgentPlace, readAgentPlace, sameSpaceAs } from '../public/js/agentsShared.js';
import { FLAGS } from '../public/js/protocol.js';

const LOOK = { figure: 'male', colours: { skin: '#C68642', jacket: '#c62828', jeans: '#2b2f3a', shoes: '#1b1b1b', hair: '#2a1a10' } };
const RED = { id: 'agent0', name: 'Red', ...LOOK }, BLUE = { id: 'agent1', name: 'Blue', ...LOOK };
const AT = { lat: 38.95, lng: -77.45 }, metre = 1 / 111320;

test('who the agents are is checked: ids, names, looks and how many', () => {
  const clean = cleanAgentMembers([RED, BLUE]);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].colours.skin, '#c68642', 'colours as protocol.js keeps them');
  assert.equal(cleanAgentMembers([RED, { ...BLUE, id: 'agent0' }]), null, 'the same id twice');
  assert.equal(cleanAgentMembers([{ ...RED, id: 'player1' }]), null, 'not an agent id');
  assert.equal(cleanAgentMembers([{ ...RED, name: 'x'.repeat(40) }]), null);
  assert.equal(cleanAgentMembers([{ ...RED, figure: 'robot' }]), null);
  assert.equal(cleanAgentMembers([]), null);
  assert.equal(cleanAgentMembers(Array.from({ length: AGENTS_MOST + 1 }, (_, i) => ({ ...RED, id: `agent${i}` }))), null);
  assert.equal(cleanAgentMembers('Red'), null);
});

test('a place goes out and comes back the same, and anything odd is refused', () => {
  const ids = new Set(['agent0']);
  const row = packAgentPlace({ id: 'agent0', ...AT, heading: 370.4, gait: 3, flags: FLAGS.onFoot, building: '12_-34', floor: 2 });
  assert.deepEqual(readAgentPlace(row, ids), { id: 'agent0', ...AT, heading: 10, gait: 3, flags: FLAGS.onFoot, building: '12_-34', floor: 2 });
  assert.equal(readAgentPlace(packAgentPlace({ id: 'agent0', ...AT, heading: 0, gait: 0, flags: 0 }), ids).building, null, 'outdoors');
  assert.equal(readAgentPlace(['agent9', ...row.slice(1)], ids), null, 'not one of theirs');
  assert.equal(readAgentPlace([...row.slice(0, 1), 'x', ...row.slice(2)], ids), null);
  assert.equal(readAgentPlace([...row.slice(0, 6), 'nope', 2], ids), null, 'a bad building');
  assert.equal(readAgentPlace([...row.slice(0, 6), null, 2], ids), null, 'a floor with no building');
  assert.equal(readAgentPlace(row.slice(0, 7), ids), null);
});

test('a shot is heard in the same space: both outdoors, or the same floor of one building', () => {
  assert.ok(sameSpaceAs({ building: null }, { building: null, floor: 3 }));
  assert.ok(sameSpaceAs({ building: 'a', floor: 2 }, { building: 'a', floor: 2 }));
  assert.ok(!sameSpaceAs({ building: 'a', floor: 2 }, { building: 'a', floor: 1 }));
  assert.ok(!sameSpaceAs({ building: 'a', floor: 1 }, { building: null }));
});

test('heard agents are drawn between places, hidden indoors on the map, shown in their room, and fade without news', () => {
  const heard = new HeardAgents(), people = heard.asPeople();
  heard.set('karl', [RED, BLUE]);
  assert.deepEqual(people.othersOnline.map((m) => m.name), ['Red', 'Blue']);
  heard.heard([packAgentPlace({ id: 'agent0', ...AT, heading: 0, gait: 1, flags: 0 })], 0);
  heard.heard([packAgentPlace({ id: 'agent0', lat: AT.lat + 10 * metre, lng: AT.lng, heading: 0, gait: 2, flags: 0 }), ['agent7', 1, 2, 3, 4, 5, null, null]], 200);
  const mid = people.drawnAt('agent0', 100 + DRAW_BEHIND);
  assert.ok(Math.abs(mid.lat - (AT.lat + 5 * metre)) < 1e-7, 'halfway between the two places');
  assert.ok(mid.flags & FLAGS.onFoot);
  assert.equal(people.drawnAt('agent1', 300), null, 'nothing heard of Blue');
  assert.equal(people.drawnAt('agent0', 200 + QUIET + 1), null, 'gone quiet');

  heard.heard([packAgentPlace({ id: 'agent1', ...AT, heading: 90, gait: 4, flags: 0, building: '1_2', floor: 3 })], 1000);
  assert.ok(people.drawnAt('agent1', 1000).flags & FLAGS.indoors, 'hidden from the map indoors');
  const room = heard.inRoom('1_2', 3, 1000);
  assert.equal(room.length, 1);
  assert.equal(room[0].member.name, 'Blue');
  assert.equal(room[0].place.gait, 4);
  assert.equal(heard.inRoom('1_2', 2, 1000).length, 0, 'another floor');

  heard.set('karl', null);
  assert.equal(people.othersOnline.length, 0);
  assert.equal(people.member('agent0'), null);
});
