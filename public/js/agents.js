// Agents: computer-run people who move and shoot near the player, for watching how things look. Pure, tested.
// A crew is some agents and a behaviour that moves them. The only behaviour so far is Duel: two take turns to chase each other, then stand and shoot it out,
// with unlimited rounds and, while config.invulnerable is 1, unlimited health. Another behaviour needs only start(now, world) and step(dt, now, world),
// both returning events, and the same agent records (newAgent), so the view (agentsView.js) can show it unchanged.
// Places are metres from an origin, x east and y north. Headings are degrees from north, like car.heading. Times are ms.
import { GAME } from './gameConfig.js';
import { hitChance } from './weapons.js';
import { shotWound } from './worldOps.js';
import { cadenceOf, frameFor } from './footPerson.js';

const LOOK_AHEAD = 0.8;                        // m checked in front of a step for a wall
const DODGES = [0, 30, -30, 60, -60, 90, -90, 135, -135];
const MUZZLE_OUT = 0.6;                        // m from the shooter before a round can meet anything
const EXIT_REACH = 1.3;                        // m from an outer wall that an agent steps out through it
const STAIRS_MS = 700;                         // a floor's climb
const OUTDOORS = { inside: null, x: NaN, y: NaN }; // someone not yet anywhere, for asking whether a spot is clear

// Whether two things are in the same place: both outdoors, or on the same floor of the same building. inside is { key, level } or null.
export const sameSpace = (a, b) => (a.inside?.key ?? null) === (b.inside?.key ?? null) && (a.inside?.level ?? 0) === (b.inside?.level ?? 0);

const rad = (degrees) => (degrees * Math.PI) / 180;
// How far a point is from the segment a to b, in metres.
export function offLine(point, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
  const t = length2 > 1e-9 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2)) : 0;
  return Math.hypot(a.x + dx * t - point.x, a.y + dy * t - point.y);
}
const deg = (radians) => (radians * 180) / Math.PI;
export const headingOf = (dx, dy) => ((deg(Math.atan2(dx, dy)) % 360) + 360) % 360;
export const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const between = (least, most, random) => least + (most - least) * random();
const wholeBetween = (least, most, random) => Math.round(between(least, most, random));

export function newAgent({ id, name, figure, colours }, x = 0, y = 0, heading = 0) {
  return {
    id, name, look: { figure, colours }, x, y, heading, speed: 0, running: false, stride: 0, frame: 0,
    weapon: null, loaded: 0, reloadUntil: 0, nextShotAt: 0, burstLeft: 0, health: 100, downUntil: 0, inside: null, goal: null,
    shots: 0, hits: 0, taken: 0,
  };
}

// Walks or runs an agent along (dx, dy) for dt seconds, round anything blocked(x, y) says is solid. Returns the metres moved.
export function moveAgent(agent, dx, dy, speed, dt, blocked = () => false) {
  const length = Math.hypot(dx, dy);
  if (!(length > 1e-6) || !(speed > 0) || !(dt > 0)) {
    agent.speed = 0;
    agent.running = false;
    agent.frame = 0;
    return 0;
  }
  const want = headingOf(dx, dy);
  for (const dodge of DODGES) {
    const heading = want + dodge, ux = Math.sin(rad(heading)), uy = Math.cos(rad(heading));
    if (blocked(agent.x + ux * LOOK_AHEAD, agent.y + uy * LOOK_AHEAD)) continue;
    const step = speed * dt;
    agent.x += ux * step;
    agent.y += uy * step;
    agent.heading = ((heading % 360) + 360) % 360;
    agent.speed = speed;
    agent.running = speed > 2.2;
    agent.stride += cadenceOf(speed, agent.running) * dt;
    agent.frame = frameFor(speed, agent.running, agent.stride);
    return step;
  }
  agent.speed = 0; // boxed in: stand and wait for the chase to turn
  agent.running = false;
  agent.frame = 0;
  return 0;
}

export function stand(agent, faceX, faceY) {
  agent.speed = 0;
  agent.running = false;
  agent.frame = 0;
  if (faceX !== undefined) agent.heading = headingOf(faceX - agent.x, faceY - agent.y);
}

// A shot from one agent at another. Where the round ends: on the target if it lands, else off to one side and on past it.
// The view traces that line (traceRound) for anything in the way, so a round that lands can still be stopped short.
export function aimShot(shooter, target, spec, accuracy, config, random = Math.random) {
  const metres = apart(shooter, target), chance = Math.min(1, hitChance(metres, spec) * accuracy), lands = random() < chance;
  let end = { x: target.x, y: target.y };
  if (!lands) {
    const off = rad(between(config.missDegreesLeast, config.missDegreesMost, random) * (random() < 0.5 ? -1 : 1));
    const heading = rad(headingOf(target.x - shooter.x, target.y - shooter.y)) + off, reach = metres + config.strayMetres;
    end = { x: shooter.x + Math.sin(heading) * reach, y: shooter.y + Math.cos(heading) * reach };
  }
  return { metres, chance, lands, end };
}

// The first thing a round meets on its way from `from` to `end`: { kind: 'body', body, x, y, t } for one of bodies ({ x, y, radius }),
// { kind: 'solid', x, y, t } where solidAt(x, y) is true, or null if it reaches the end. t is 0 at from and 1 at end.
export function traceRound(from, end, bodies, solidAt = () => false, step = 1) {
  const dx = end.x - from.x, dy = end.y - from.y, length = Math.hypot(dx, dy);
  if (!(length > 1e-6)) return null;
  const start = Math.min(1, MUZZLE_OUT / length);
  let best = null;
  for (const body of bodies) {
    const t = ((body.x - from.x) * dx + (body.y - from.y) * dy) / (length * length);
    if (t < start || t > 1) continue;
    const off = Math.hypot(from.x + dx * t - body.x, from.y + dy * t - body.y);
    if (off <= body.radius && (!best || t < best.t)) best = { kind: 'body', body, x: from.x + dx * t, y: from.y + dy * t, t };
  }
  const steps = Math.ceil(length / step), last = best ? best.t : 1;
  for (let i = 0; i <= steps; i++) {
    const t = start + ((1 - start) * i) / steps;
    if (t > last) break;
    const x = from.x + dx * t, y = from.y + dy * t;
    if (solidAt(x, y)) return { kind: 'solid', x, y, t };
  }
  return best;
}

// Two who take turns: part, the hunter chases, they stand and shoot, then the other hunts. Rounds are unlimited and health is too while invulnerable.
export class Duel {
  // agents: two from newAgent. config: GAME.agents.duel or one like it, read every step so a change from the Config window shows at once.
  constructor(agents, config = GAME.agents.duel, random = Math.random) {
    Object.assign(this, { agents, config, random });
    this.phase = 'part';
    this.hunter = 0;
    this.until = 0;
    this.round = 0;
  }

  get hunting() { return this.agents[this.hunter]; }
  get hunted() { return this.agents[1 - this.hunter]; }

  // Where they fight: arenaOffset metres to one side of the anchor (the player), and moving with it, so the player isn't stood between them.
  centre(world) {
    return { x: world.anchor.x + this.offset.x, y: world.anchor.y + this.offset.y };
  }

  // Puts them around the arena, on opposite sides of it, armed. world: { anchor: { x, y } } and, all optional, blocked(x, y, agent), sightBlocked(a, b),
  // and for going indoors: indoors (true while buildings are known), ground (the ground floor's number), playerInside ({ key, level } or null),
  // refuge(agent, within, centre, leash) → { key }, wallPoint(key, agent), enter(key, agent) → a spot inside or null, exit(key, agent), stairs(key) → { x, y, floors },
  // atStairs(key, agent).
  start(now, world) {
    const events = [], first = this.random() * 360, side = rad(this.random() * 360);
    this.offset = { x: Math.sin(side) * this.config.arenaOffset, y: Math.cos(side) * this.config.arenaOffset };
    this.agents.forEach((agent, i) => {
      this.placeNear(agent, world, first + i * 180);
      events.push(...this.arm(agent));
    });
    this.hunter = this.random() < 0.5 ? 0 : 1;
    events.push(this.begin('part', now));
    return events;
  }

  placeNear(agent, world, bearing) {
    const { spawnLeast, spawnMost } = this.config, centre = this.centre(world);
    for (let tries = 0; tries < 12; tries++) {
      const b = rad(bearing + tries * 37), metres = between(spawnLeast, spawnMost, this.random);
      const x = centre.x + Math.sin(b) * metres, y = centre.y + Math.cos(b) * metres;
      if (tries < 11 && world.blocked?.(x, y, OUTDOORS)) continue;
      Object.assign(agent, { x, y, heading: headingOf(centre.x - x, centre.y - y), speed: 0, frame: 0, inside: null, goal: null });
      return;
    }
  }

  // A new gun, different from the last if there's a choice, loaded.
  arm(agent) {
    const keys = this.config.weapons.filter((key) => GAME.weapons[key]?.kind === 'gun'), taken = new Set(this.agents.filter((one) => one !== agent && one.armedRound === this.round).map((one) => one.weapon));
    const fresh = keys.filter((key) => key !== agent.weapon && !taken.has(key)), choices = fresh.length ? fresh : keys; // not the last one, nor what the other just picked up
    agent.armedRound = this.round;
    if (!choices.length) return [];
    agent.weapon = choices[Math.floor(this.random() * choices.length) % choices.length];
    agent.loaded = GAME.weapons[agent.weapon].magazine;
    agent.burstLeft = 0;
    agent.reloadUntil = 0;
    return [{ type: 'arm', agent: agent.id, weapon: agent.weapon }];
  }

  begin(phase, now) {
    const c = this.config, seconds = phase === 'part' ? between(c.partLeast, c.partMost, this.random) : phase === 'chase' ? between(c.chaseLeast, c.chaseMost, this.random) : between(c.confrontLeast, c.confrontMost, this.random);
    this.phase = phase;
    this.until = now + seconds * 1000;
    if (phase === 'confront') {
      this.hunting.nextShotAt = now + 250; // the hunter has the drop on them
      this.hunted.nextShotAt = now + 250 + between(300, 700, this.random);
      for (const agent of this.agents) agent.burstLeft = 0;
    }
    if (phase === 'chase') this.hunting.nextShotAt = now + c.potshotEveryMs;
    return { type: 'phase', phase, hunter: this.hunting.id, hunted: this.hunted.id, round: this.round, seconds, metres: apart(this.hunting, this.hunted) };
  }

  // One step of dt seconds. Returns events: phase, arm, shot, reload, down, up, catchUp, teleport, hold, noSight, enter, leave, stairs.
  step(dt, now, world) {
    const events = [], c = this.config, centre = this.centre(world);
    for (const agent of this.agents) {
      if (agent.downUntil && now >= agent.downUntil) {
        agent.downUntil = 0;
        agent.health = 100;
        events.push({ type: 'up', agent: agent.id });
      }
      if (agent.inside && !world.indoors) { // the buildings went with the walk (the player got in the car): out where they stand
        agent.inside = null;
        agent.goal = null;
      }
    }
    const together = sameSpace(this.hunting, this.hunted) && !world.sightBlocked?.(this.hunting, this.hunted);
    if (this.phase === 'chase' && ((together && apart(this.hunting, this.hunted) <= c.closeIn) || now >= this.until)) events.push(this.begin('confront', now));
    else if (this.phase === 'part' && now >= this.until) {
      events.push(this.begin('chase', now));
      if (!this.hunted.goal) this.decide(this.hunted, world);
    } else if (this.phase === 'confront' && now >= this.until) {
      this.round++;
      this.hunter = 1 - this.hunter;
      for (const agent of this.agents) {
        agent.goal = null;
        events.push(...this.arm(agent));
      }
      events.push(this.begin('part', now));
      this.decide(this.hunted, world);
    }
    for (const agent of this.agents) {
      if (agent.downUntil) { stand(agent); continue; }
      const blocked = world.blocked ? (x, y) => world.blocked(x, y, agent) : () => false;
      const other = this.agents.find((one) => one !== agent), fromAnchor = apart(agent, centre);
      if (fromAnchor > c.teleportBeyond) {
        this.placeNear(agent, world, this.random() * 360);
        events.push({ type: 'teleport', agent: agent.id, metres: Math.round(fromAnchor) });
        continue;
      }
      if (!agent.inside && fromAnchor > c.catchUpBeyond) {
        if (!agent.catchingUp) events.push({ type: 'catchUp', agent: agent.id, metres: Math.round(fromAnchor) });
        agent.catchingUp = true;
        agent.goal = null;
        moveAgent(agent, centre.x - agent.x, centre.y - agent.y, c.catchUpSpeed, dt, blocked);
        continue;
      }
      if (agent.catchingUp && (fromAnchor < c.leash || agent.inside)) agent.catchingUp = false;
      if (agent.catchingUp) {
        moveAgent(agent, centre.x - agent.x, centre.y - agent.y, c.catchUpSpeed, dt, blocked);
        continue;
      }
      const hunter = agent === this.hunting;
      // In different places (a building, another floor): the hunter goes after them, the hunted keeps to its plan.
      if (!sameSpace(agent, other)) {
        if (hunter && this.phase !== 'part') this.travel(agent, other, this.phase === 'chase' ? c.huntSpeed : c.runSpeed, dt, now, world, events, blocked);
        else if (hunter) stand(agent);
        else this.preyMove(agent, other, this.phase === 'confront' ? c.walkSpeed : c.runSpeed, dt, now, world, events, blocked, centre);
        continue;
      }
      // The player in the line of fire: hold it and step aside, the hunter one way and the hunted the other.
      const inTheWay = c.holdFireWithin > 0 && sameSpace(agent, { inside: world.playerInside ?? null }) && offLine(world.anchor, agent, other) < c.holdFireWithin;
      if (inTheWay && this.phase !== 'part') {
        if (!agent.holding) events.push({ type: 'hold', agent: agent.id });
        agent.holding = true;
        const ux = (other.x - agent.x) / (apart(agent, other) || 1), uy = (other.y - agent.y) / (apart(agent, other) || 1), side = hunter ? 1 : -1;
        moveAgent(agent, uy * side, -ux * side, c.runSpeed, dt, blocked);
        continue;
      }
      agent.holding = false;
      // A wall between them: the hunter goes round to see them, and the hunted moves on, rather than shooting the building.
      if (this.phase !== 'part' && world.sightBlocked?.(agent, other)) {
        if (!agent.unseen) events.push({ type: 'noSight', agent: agent.id });
        agent.unseen = true;
        if (hunter) moveAgent(agent, other.x - agent.x, other.y - agent.y, this.phase === 'chase' ? c.huntSpeed : c.runSpeed, dt, blocked);
        else this.preyMove(agent, other, c.walkSpeed, dt, now, world, events, blocked, centre);
        continue;
      }
      agent.unseen = false;
      // The hunted making for a building, or a floor, keeps going in a standoff too, firing back on the run.
      if (!hunter && agent.goal && this.phase !== 'part') {
        this.preyMove(agent, other, c.runSpeed, dt, now, world, events, blocked, centre);
        if (now >= agent.nextShotAt && sameSpace(agent, other)) {
          const shots = this.shootAt(agent, other, now, c.chaseAccuracy, false);
          agent.nextShotAt = now + c.potshotEveryMs * between(0.6, 1.4, this.random);
          events.push(...shots);
        }
        continue;
      }
      if (this.phase === 'confront') {
        if (apart(agent, other) < c.standApart) { // too close to shoot it out: both back off, the hunter one way and the hunted the other
          const away = apart(agent, other) < 0.3 ? { x: hunter ? 1 : -1, y: 0 } : { x: agent.x - other.x, y: agent.y - other.y };
          moveAgent(agent, away.x, away.y, c.walkSpeed, dt, blocked);
        } else stand(agent, other.x, other.y);
        events.push(...this.shootAt(agent, other, now, c.accuracy, true));
      } else if (this.phase === 'chase' && hunter) {
        const way = agent.inside ? { x: other.x - agent.x, y: other.y - agent.y } : this.leashed(agent, other.x - agent.x, other.y - agent.y, centre);
        if (apart(agent, other) > Math.max(c.closeIn * 0.8, c.standApart)) moveAgent(agent, way.x, way.y, c.huntSpeed, dt, blocked);
        else stand(agent, other.x, other.y);
        if (now >= agent.nextShotAt) {
          const shots = this.shootAt(agent, other, now, c.chaseAccuracy, false);
          agent.nextShotAt = now + c.potshotEveryMs * between(0.6, 1.4, this.random);
          if (shots.length) agent.heading = headingOf(other.x - agent.x, other.y - agent.y);
          events.push(...shots);
        }
      } else if (hunter) { // parting: the hunter waits, turning to watch
        stand(agent, other.x, other.y);
      } else this.preyMove(agent, other, c.runSpeed, dt, now, world, events, blocked, centre);
    }
    return events;
  }

  // Where the hunted means to go next, when a chase or a parting begins: into a building nearby, up or down its stairs, or back out.
  decide(prey, world) {
    const c = this.config, ground = world.ground ?? 1, roll = this.random();
    prey.goal = null;
    if (!world.indoors) return;
    if (!prey.inside) {
      if (roll >= c.enterChance) return;
      const refuge = world.refuge?.(prey, c.refugeWithin, this.centre(world), c.leash);
      if (refuge) prey.goal = { inside: { key: refuge.key, level: ground } };
      return;
    }
    const floors = world.stairs?.(prey.inside.key)?.floors ?? ground, level = prey.inside.level;
    if (level < floors && roll < c.upstairsChance) prey.goal = { inside: { key: prey.inside.key, level: level + 1 } };
    else if (level > ground && roll < c.upstairsChance + c.downstairsChance) prey.goal = { inside: { key: prey.inside.key, level: level - 1 } };
    else if (roll > 1 - c.leaveChance) prey.goal = { inside: null };
  }

  // The hunted on the move: towards its goal if it has one, else away from the hunter.
  preyMove(agent, hunter, speed, dt, now, world, events, blocked, centre) {
    if (agent.goal) {
      if (this.travel(agent, agent.goal, speed, dt, now, world, events, blocked)) agent.goal = null;
      return;
    }
    if (agent.inside) { // the walls keep them in. On top of each other, as when both came in by the same spot: any way will do
      const dx = agent.x - hunter.x, dy = agent.y - hunter.y, close = Math.hypot(dx, dy) < 1, way = rad(agent.heading + 180 * this.random());
      moveAgent(agent, close ? Math.sin(way) : dx, close ? Math.cos(way) : dy, speed, dt, blocked);
    }
    else {
      const way = this.flee(agent, hunter, centre);
      moveAgent(agent, way.x, way.y, speed, dt, blocked);
    }
  }

  // A step towards goal: { inside: { key, level } or null, x, y }, x and y optional. Out through a wall, in through one, or up and down the stairs,
  // the way the player goes. True once the agent is in the same place as the goal.
  travel(agent, goal, speed, dt, now, world, events, blocked) {
    const here = agent.inside, there = goal.inside ?? null, ground = world.ground ?? 1;
    if (sameSpace(agent, goal)) {
      if (goal.x !== undefined) moveAgent(agent, goal.x - agent.x, goal.y - agent.y, speed, dt, blocked);
      return true;
    }
    if (here && (!there || there.key !== here.key)) {
      if (here.level > ground) return this.climb(agent, -1, speed, dt, now, world, events, blocked);
      const wall = world.wallPoint?.(here.key, agent);
      if (!wall || apart(agent, wall) < EXIT_REACH) {
        const out = world.exit?.(here.key, agent);
        if (out) Object.assign(agent, out);
        agent.inside = null;
        events.push({ type: 'leave', agent: agent.id, key: here.key });
        return sameSpace(agent, goal);
      }
      moveAgent(agent, wall.x - agent.x, wall.y - agent.y, speed, dt, blocked);
      return false;
    }
    if (!here) {
      const spot = world.enter?.(there.key, agent);
      if (spot) {
        Object.assign(agent, spot);
        agent.inside = { key: there.key, level: ground };
        events.push({ type: 'enter', agent: agent.id, key: there.key });
        return sameSpace(agent, goal);
      }
      const wall = world.wallPoint?.(there.key, agent);
      if (wall) moveAgent(agent, wall.x - agent.x, wall.y - agent.y, speed, dt, blocked);
      else stand(agent);
      return false;
    }
    return this.climb(agent, Math.sign(there.level - here.level), speed, dt, now, world, events, blocked);
  }

  // To the stairs, then a floor up or down.
  climb(agent, dir, speed, dt, now, world, events, blocked) {
    const ground = world.ground ?? 1, stairs = world.stairs?.(agent.inside.key);
    if (!stairs) {
      if (dir < 0) agent.inside = { ...agent.inside, level: ground }; // nothing to climb down: shouldn't happen, but never strand them
      else stand(agent);
      return false;
    }
    if (!world.atStairs?.(agent.inside.key, agent)) {
      moveAgent(agent, stairs.x - agent.x, stairs.y - agent.y, speed, dt, blocked);
      return false;
    }
    stand(agent);
    if (now < (agent.stairsReadyAt ?? 0)) return false;
    const level = Math.max(ground, Math.min(stairs.floors, agent.inside.level + dir));
    agent.stairsReadyAt = now + STAIRS_MS;
    if (level === agent.inside.level) return false;
    agent.inside = { ...agent.inside, level };
    events.push({ type: 'stairs', agent: agent.id, key: agent.inside.key, level, up: dir > 0 });
    return false;
  }

  // Away from the hunter and round the anchor, rather than straight off to the edge of the leash.
  flee(agent, hunter, anchor) {
    let ax = agent.x - hunter.x, ay = agent.y - hunter.y;
    const a = Math.hypot(ax, ay) || 1, rx = agent.x - anchor.x, ry = agent.y - anchor.y, r = Math.hypot(rx, ry) || 1;
    ax /= a; ay /= a;
    let tx = -ry / r, ty = rx / r;
    if (tx * ax + ty * ay < 0) { tx = -tx; ty = -ty; }
    return this.leashed(agent, ax + tx * 0.8, ay + ty * 0.8, anchor);
  }

  // A way to go, bent back towards the anchor the further past part of the leash the agent is.
  leashed(agent, dx, dy, anchor) {
    const length = Math.hypot(dx, dy) || 1, from = apart(agent, anchor), leash = this.config.leash;
    const pull = Math.max(0, Math.min(1, (from - leash * 0.6) / (leash * 0.4)));
    const bx = (anchor.x - agent.x) / (from || 1), by = (anchor.y - agent.y) / (from || 1);
    return { x: (dx / length) * (1 - pull) + bx * pull, y: (dy / length) * (1 - pull) + by * pull };
  }

  // Bursts, a pause, a reload when the magazine runs out. inBursts false is one shot.
  shootAt(agent, target, now, accuracy, inBursts) {
    const c = this.config, spec = GAME.weapons[agent.weapon];
    if (!spec || target.downUntil) return [];
    if (agent.reloadUntil) {
      if (now < agent.reloadUntil) return [];
      agent.reloadUntil = 0;
      agent.loaded = spec.magazine;
    }
    if (now < agent.nextShotAt) return [];
    if (agent.loaded <= 0) {
      agent.reloadUntil = now + c.reloadMs;
      agent.burstLeft = 0;
      return [{ type: 'reload', agent: agent.id, weapon: agent.weapon }];
    }
    if (inBursts && agent.burstLeft <= 0) agent.burstLeft = spec.fireMode === 'auto' ? wholeBetween(c.burstAutoLeast, c.burstAutoMost, this.random) : wholeBetween(c.burstSingleLeast, c.burstSingleMost, this.random);
    const aimed = aimShot(agent, target, spec, accuracy, c, this.random);
    agent.loaded--;
    agent.shots++;
    agent.heading = headingOf(target.x - agent.x, target.y - agent.y);
    agent.nextShotAt = now + Math.max(spec.fireIntervalMs, c.leastIntervalMs);
    if (inBursts && --agent.burstLeft <= 0) agent.nextShotAt += between(c.pauseLeastMs, c.pauseMostMs, this.random);
    return [{ type: 'shot', agent: agent.id, target: target.id, weapon: agent.weapon, from: { x: agent.x, y: agent.y }, inside: agent.inside, targetInside: target.inside, ...aimed, damage: spec.damage }];
  }

  // What a round did, once the view has traced it. hit: the agent it struck, if any. Returns more events (down).
  struck(shot, hitAgent, now) {
    const shooter = this.agents.find((agent) => agent.id === shot.agent);
    if (!hitAgent) return [];
    if (shooter) shooter.hits++;
    hitAgent.taken++;
    if (this.config.invulnerable) return [];
    hitAgent.health -= shotWound(shot.damage).lost;
    if (hitAgent.health > 0) return [];
    hitAgent.health = 0;
    hitAgent.downUntil = now + this.config.downSeconds * 1000;
    return [{ type: 'down', agent: hitAgent.id, by: shot.agent }];
  }
}

// A line for the log. names: id to name. outcome, for a shot: what traceRound found, as { kind: 'agent' | 'player' | 'animal' | 'building' | 'car', name } or null.
export function describe(event, names, outcome = null) {
  const who = (id) => names[id] ?? id, gun = (key) => GAME.weapons[key]?.item ?? key;
  switch (event.type) {
    case 'arm': return `${who(event.agent)} now has the ${gun(event.weapon)}`;
    case 'phase':
      if (event.phase === 'part') return `Round ${event.round + 1}: ${who(event.hunted)} breaks away, ${who(event.hunter)} waits ${event.seconds.toFixed(1)} s`;
      if (event.phase === 'chase') return `${who(event.hunter)} chases ${who(event.hunted)} (${Math.round(event.metres)} m apart)`;
      return `${who(event.hunter)} corners ${who(event.hunted)} at ${Math.round(event.metres)} m. Standoff for ${event.seconds.toFixed(1)} s`;
    case 'enter': return `${who(event.agent)} goes into ${event.what ?? 'a building'}`;
    case 'leave': return `${who(event.agent)} comes out of ${event.what ?? 'the building'}`;
    case 'stairs': return `${who(event.agent)} takes the stairs ${event.up ? 'up' : 'down'} to floor ${event.level}${event.what ? ` of ${event.what}` : ''}`;
    case 'noSight': return `${who(event.agent)} can't see past a building and moves`;
    case 'hold': return `${who(event.agent)} holds fire: you're in the way`;
    case 'reload': return `${who(event.agent)} reloads the ${gun(event.weapon)}`;
    case 'catchUp': return `${who(event.agent)} is ${event.metres} m out and runs back`;
    case 'teleport': return `${who(event.agent)} was ${event.metres} m away and reappears near you`;
    case 'down': return `${who(event.agent)} is down, shot by ${who(event.by)}`;
    case 'up': return `${who(event.agent)} is back up`;
    case 'shot': {
      const head = `${who(event.agent)} fires ${gun(event.weapon)} at ${who(event.target)}, ${Math.round(event.metres)} m, ${Math.round(event.chance * 100)}%`;
      if (!outcome) return `${head}: miss`;
      if (outcome.kind === 'agent' && outcome.id === event.target) return `${head}: hit`;
      const what = outcome.kind === 'player' ? 'YOU' : outcome.kind === 'building' ? 'a building' : outcome.kind === 'wall' ? 'a wall' : outcome.kind === 'car' ? 'your car' : outcome.name ?? outcome.kind;
      return `${head}: ${event.lands ? 'blocked' : 'stray'}, hits ${what}${outcome.note ? ` (${outcome.note})` : ''}`;
    }
    default: return `${event.type}`;
  }
}
