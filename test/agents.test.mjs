import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Duel, aimShot, apart, describe, headingOf, moveAgent, newAgent, offLine, traceRound } from '../public/js/agents.js';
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
