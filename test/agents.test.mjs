import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Duel, aimShot, apart, describe, headingOf, moveAgent, newAgent, offLine, sameSpace, traceRound } from '../public/js/agents.js';
import { GAME } from '../public/js/gameConfig.js';

// A repeatable random: the same numbers every run.
function seeded(seed = 1) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}
const pair = () => GAME.agents.duel.people.map((person, i) => newAgent({ id: `a${i}`, ...person }));
const config = (changes = {}) => ({ ...GAME.agents.duel, ...changes });

test('headings run like car.heading: 0 north, 90 east', () => {
  assert.equal(headingOf(0, 1), 0);
  assert.equal(Math.round(headingOf(1, 0)), 90);
  assert.equal(Math.round(headingOf(0, -1)), 180);
  assert.equal(Math.round(headingOf(-1, 0)), 270);
});

test('an agent walks the way it is sent and turns round a wall', () => {
  const agent = newAgent({ id: 'x', name: 'X', figure: 'male', colours: {} });
  moveAgent(agent, 0, 1, 2, 1);
  assert.ok(Math.abs(agent.y - 2) < 1e-9 && Math.abs(agent.x) < 1e-9);
  assert.equal(Math.round(agent.heading), 0);
  assert.ok(agent.frame > 0, 'a walking frame');
  const wall = (x, y) => y > 2.5 && Math.abs(x) < 0.3; // straight ahead is blocked
  moveAgent(agent, 0, 1, 2, 0.5, wall);
  assert.ok(Math.abs(agent.x) > 0.1, 'it stepped aside');
  moveAgent(agent, 0, 0, 2, 0.5);
  assert.equal(agent.speed, 0);
  assert.equal(agent.frame, 0, 'standing');
});

test('a round stops at the first body or wall along its way, not behind the shooter', () => {
  const from = { x: 0, y: 0 }, end = { x: 0, y: 50 };
  const near = { x: 0.3, y: 10, radius: 0.9 }, far = { x: 0, y: 30, radius: 0.9 }, behind = { x: 0, y: -5, radius: 0.9 };
  assert.equal(traceRound(from, end, [far, near, behind]).body, near);
  const wall = (x, y) => y > 5 && y < 7;
  const hit = traceRound(from, end, [near], wall);
  assert.equal(hit.kind, 'solid');
  assert.ok(hit.y > 5 && hit.y < 6.1);
  assert.equal(traceRound(from, end, [{ x: 3, y: 20, radius: 0.9 }]), null, 'wide of the line');
  assert.equal(traceRound(from, end, [{ x: 0, y: 0.2, radius: 0.9 }]), null, 'the shooter is not hit by their own round');
});

test('a miss flies off to one side and on past the target', () => {
  const shooter = { x: 0, y: 0 }, target = { x: 0, y: 20 }, spec = GAME.weapons.handgun;
  const landed = aimShot(shooter, target, spec, 1, config(), () => 0);
  assert.ok(landed.lands);
  assert.deepEqual(landed.end, { x: 0, y: 20 });
  const missed = aimShot(shooter, target, spec, 0, config(), seeded(3));
  assert.equal(missed.lands, false);
  assert.ok(apart(missed.end, shooter) > 20 + config().strayMetres - 1e-6);
  assert.ok(Math.abs(missed.end.x) > 0.1, 'off to one side');
});

test('a duel parts, chases, stands and shoots, then swaps hunter, and keeps near the player', () => {
  const agents = pair(), duel = new Duel(agents, config(), seeded(7)), world = { anchor: { x: 0, y: 0 }, blocked: () => false };
  const seen = [];
  for (const event of duel.start(0, world)) seen.push(event);
  for (const agent of agents) {
    assert.ok(apart(agent, duel.centre(world)) <= config().spawnMost + 1e-6);
    assert.ok(GAME.weapons[agent.weapon], 'armed');
  }
  const firstHunter = duel.hunting.id;
  let furthest = 0;
  for (let now = 0; now < 120000; now += 50) {
    for (const event of duel.step(0.05, now, world)) {
      seen.push(event);
      if (event.type === 'shot') duel.struck(event, event.lands ? agents.find((agent) => agent.id === event.target) : null, now);
    }
    for (const agent of agents) furthest = Math.max(furthest, apart(agent, world.anchor));
  }
  const phases = seen.filter((event) => event.type === 'phase').map((event) => event.phase);
  assert.deepEqual(phases.slice(0, 4), ['part', 'chase', 'confront', 'part']);
  const hunters = new Set(seen.filter((event) => event.type === 'phase' && event.phase === 'chase').map((event) => event.hunter));
  assert.equal(hunters.size, 2, 'both take a turn hunting');
  assert.ok(seen.find((event) => event.type === 'phase' && event.phase === 'chase').hunter === firstHunter);
  const shots = seen.filter((event) => event.type === 'shot');
  assert.ok(shots.length > 20, `they shoot (${shots.length})`);
  assert.ok(new Set(shots.map((shot) => shot.agent)).size === 2, 'both shoot');
  assert.ok(seen.some((event) => event.type === 'reload') || shots.length < 10);
  assert.ok(furthest < config().catchUpBeyond, `stayed near (${furthest.toFixed(1)} m)`);
  for (const agent of agents) assert.equal(agent.health, 100, 'invulnerable');
  assert.ok(!seen.some((event) => event.type === 'down'));
});

test('agents left behind run back, and far behind reappear around the player', () => {
  const agents = pair(), duel = new Duel(agents, config(), seeded(2)), world = { anchor: { x: 0, y: 0 } };
  duel.start(0, world);
  world.anchor = { x: 100, y: 0 }; // driven off
  const events = duel.step(0.05, 10, world);
  assert.ok(events.some((event) => event.type === 'catchUp'));
  world.anchor = { x: 1000, y: 0 };
  const later = duel.step(0.05, 20, world);
  assert.ok(later.some((event) => event.type === 'teleport'));
  for (const agent of agents) assert.ok(apart(agent, duel.centre(world)) <= config().spawnMost + 1e-6);
});

test('they fight off to one side, and never fire with the player in the line of fire', () => {
  const agents = pair(), duel = new Duel(agents, config(), seeded(11)), world = { anchor: { x: 0, y: 0 } };
  duel.start(0, world);
  assert.ok(Math.abs(apart(duel.centre(world), world.anchor) - config().arenaOffset) < 1e-6);
  let shots = 0, holds = 0;
  for (let now = 0; now < 90000; now += 50) {
    for (const event of duel.step(0.05, now, world)) {
      if (event.type === 'hold') holds++;
      if (event.type !== 'shot') continue;
      shots++;
      const shooter = agents.find((agent) => agent.id === event.agent), target = agents.find((agent) => agent.id === event.target);
      assert.ok(offLine(world.anchor, shooter, target) >= config().holdFireWithin, 'fired across the player');
    }
    if (now % 15000 === 0) world.anchor = { x: world.anchor.x + 3, y: world.anchor.y }; // the player wanders
  }
  assert.ok(shots > 10);
  // Put the player right between them in a standoff: the next shot waits.
  duel.phase = 'confront';
  duel.until = Infinity;
  const mid = { x: (agents[0].x + agents[1].x) / 2, y: (agents[0].y + agents[1].y) / 2 };
  const events = duel.step(0.05, 200000, { anchor: mid });
  assert.ok(!events.some((event) => event.type === 'shot'));
  assert.ok(events.some((event) => event.type === 'hold') || agents.every((agent) => agent.holding));
});

test('with invulnerable off, enough hits put an agent down and it gets up again', () => {
  const agents = pair(), duel = new Duel(agents, config({ invulnerable: 0, downSeconds: 1 }), seeded(4));
  duel.start(0, { anchor: { x: 0, y: 0 } });
  const shot = { agent: 'a0', target: 'a1', damage: 4 };
  const down = duel.struck(shot, agents[1], 1000);
  assert.deepEqual(down, [{ type: 'down', agent: 'a1', by: 'a0' }]);
  assert.equal(agents[0].hits, 1);
  const events = duel.step(0.05, 2500, { anchor: { x: 0, y: 0 } });
  assert.ok(events.some((event) => event.type === 'up'));
  assert.equal(agents[1].health, 100);
});

test('log lines name who, what gun, and what a stray round hit', () => {
  const names = { a0: 'Red', a1: 'Blue' };
  const shot = { type: 'shot', agent: 'a0', target: 'a1', weapon: 'ar15', metres: 18.2, chance: 0.8, lands: false };
  assert.equal(describe(shot, names), 'Red fires AR-15 at Blue, 18 m, 80%: miss');
  assert.equal(describe({ ...shot, lands: true }, names, { kind: 'agent', id: 'a1' }), 'Red fires AR-15 at Blue, 18 m, 80%: hit');
  assert.match(describe(shot, names, { kind: 'player', note: '-25 health' }), /stray, hits YOU \(-25 health\)/);
  assert.match(describe(shot, names, { kind: 'animal', name: 'a deer' }), /hits a deer/);
  assert.equal(describe({ type: 'arm', agent: 'a1', weapon: 'sniper' }, names), 'Blue now has the Sniper Rifle');
});

test('with a building between them they move to see, rather than shooting it', () => {
  const agents = pair(), duel = new Duel(agents, config({ holdFireWithin: 0 }), seeded(5));
  const world = { anchor: { x: -50, y: 0 }, sightBlocked: () => true };
  duel.start(0, world);
  duel.phase = 'confront';
  duel.until = Infinity;
  let shots = 0;
  for (let now = 0; now < 5000; now += 50) for (const event of duel.step(0.05, now, world)) if (event.type === 'shot') shots++;
  assert.equal(shots, 0);
  assert.ok(agents[duel.hunter].speed > 0, 'the hunter goes round');
});

// A square building of three floors, 10 m across, with its stairs in a corner, and everything an agent asks of one.
function withBuilding(anchor) {
  const box = { x0: 26, x1: 36, y0: -5, y1: 5 }, inBox = (x, y) => x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1, stairs = { x: 34, y: 3, floors: 3 };
  return {
    anchor, indoors: true, ground: 1, playerInside: null,
    blocked: (x, y, agent) => (agent.inside ? !inBox(x, y) : inBox(x, y) && !inBox(agent.x, agent.y)),
    refuge: () => ({ key: 'B' }),
    wallPoint: (key, agent) => ({ x: Math.max(box.x0, Math.min(box.x1, agent.x)), y: Math.max(box.y0, Math.min(box.y1, agent.y)), ...(inBox(agent.x, agent.y) ? { x: box.x0, y: Math.max(box.y0, Math.min(box.y1, agent.y)) } : {}) }),
    enter: (key, agent) => (Math.abs(agent.x - box.x0) < 1 && agent.y > box.y0 && agent.y < box.y1 ? { x: box.x0 + 1, y: agent.y } : (Math.hypot(agent.x - Math.max(box.x0, Math.min(box.x1, agent.x)), agent.y - Math.max(box.y0, Math.min(box.y1, agent.y))) < 1 ? { x: Math.max(box.x0 + 1, Math.min(box.x1 - 1, agent.x)), y: Math.max(box.y0 + 1, Math.min(box.y1 - 1, agent.y)) } : null)),
    exit: (key, agent) => ({ x: box.x0 - 1, y: agent.y }),
    stairs: () => stairs,
    atStairs: (key, agent) => Math.hypot(agent.x - stairs.x, agent.y - stairs.y) < 1.6,
  };
}

test('the hunted runs into a building, both use the stairs, and they come back out', () => {
  const agents = pair(), duel = new Duel(agents, config({ enterChance: 1, upstairsChance: 0.7, downstairsChance: 0.2, leaveChance: 0.5, arenaOffset: 0 }), seeded(9));
  const world = withBuilding({ x: 0, y: 0 });
  duel.start(0, world);
  const seen = [];
  for (let now = 0; now < 240000; now += 50) {
    for (const event of duel.step(0.05, now, world)) {
      seen.push(event);
      if (event.type === 'shot') {
        assert.ok(sameSpace({ inside: event.inside }, { inside: event.targetInside }), 'never shoots through floors or walls');
      }
    }
    for (const agent of agents) if (agent.inside) assert.ok(agent.x > 26 && agent.x < 36 && agent.y > -5 && agent.y < 5, 'inside means within the walls');
  }
  const types = (type) => seen.filter((event) => event.type === type);
  assert.ok(types('enter').length >= 2, `in (${types('enter').length})`);
  assert.equal(new Set(types('enter').map((event) => event.agent)).size, 2, 'the hunter follows them in too');
  assert.ok(types('stairs').some((event) => event.up), 'up the stairs');
  assert.ok(types('stairs').some((event) => !event.up), 'and down');
  assert.ok(types('leave').length >= 1, 'and out again');
  assert.ok(types('shot').length > 10);
  assert.match(describe({ type: 'stairs', agent: 'a0', level: 2, up: true, what: 'a home' }, { a0: 'Red' }), /Red takes the stairs up to floor 2 of a home/);
});

test('when the buildings go (the player drives off) agents inside are put outdoors', () => {
  const agents = pair(), duel = new Duel(agents, config(), seeded(1)), world = withBuilding({ x: 0, y: 0 });
  duel.start(0, world);
  agents[0].inside = { key: 'B', level: 2 };
  duel.step(0.05, 10, { anchor: { x: 0, y: 0 } });
  assert.equal(agents[0].inside, null);
});

test('every agent option in Settings, Testing is a number in GAME.agents.duel', async () => {
  const { AGENT_OPTIONS } = await import('../public/js/testWindows.js');
  for (const option of AGENT_OPTIONS) {
    assert.equal(typeof GAME.agents.duel[option.key], 'number', option.key);
    if (option.least) assert.equal(typeof GAME.agents.duel[option.key.replace(/Most$/, 'Least')], 'number');
    if (!option.check) assert.ok(GAME.agents.duel[option.key] >= option.min && GAME.agents.duel[option.key] <= option.max, `${option.key} fits its slider`);
  }
});

test('two who end up on the same spot back off before shooting it out', () => {
  const agents = pair(), duel = new Duel(agents, config({ holdFireWithin: 0 }), seeded(3)), world = { anchor: { x: -60, y: 0 } };
  duel.start(0, world);
  Object.assign(agents[0], { x: 0, y: 0 });
  Object.assign(agents[1], { x: 0, y: 0 });
  duel.phase = 'confront';
  duel.until = Infinity;
  for (let now = 0; now < 3000; now += 50) duel.step(0.05, now, world);
  assert.ok(apart(agents[0], agents[1]) >= config().standApart - 0.5, `${apart(agents[0], agents[1]).toFixed(2)} m apart`);
});
