// Agents on the map: runs a behaviour from agents.js (Duel unless told otherwise), draws its people with PeopleView, the same models and name tags as other
// players, and works out what each round meets: the other agent, an animal, a building or the player. What that does to the game comes back through hooks,
// so main.js keeps the say over health, animals and fires. Nothing here costs a Google call: moving models on the loaded map isn't billed.
import { Duel, describe, newAgent, sameSpace, traceRound } from './agents.js';
import { distToSegment, fromLocal, toLocal } from './footData.js';
import { typeName } from './buildings.js';
import { PeopleView } from './peopleView.js';
import { FLAGS } from './protocol.js';
import { GAME } from './gameConfig.js';
import { packAgentPlace } from './agentsShared.js';

const LOG_KEPT = 400;
const REBASE_BEYOND = 2000;     // m from the origin before it moves, so metres stay small
const NO_CARS = { around: () => [], records: new Map() };
const CAR_RADIUS = 2.2;         // m, the player's car as a round sees it
const FULL_VOLUME_WITHIN = 8;   // m
const MUFFLED = 0.35;           // a gun on the other side of a wall or floor
const SIGHT_STEP = 1.5;         // m between looks for a wall along a line of sight
const SIGHT_KEPT_MS = 250;      // a line of sight is looked at again after this, as walls are many lookups
const WALL_THICK = 0.3;         // m: nearer an inner wall than this is in it
const REFUGE_STEP = 4;          // m between spots looked at for a building to run into
const GROUND_FLOOR = 1;         // as in foot.js

export class AgentsView {
  // hooks, all optional: where() the player's { lat, lng }; player() { lat, lng, onFoot, inside, inCar }; foot() the walk (foot.js), whose buildings agents can go into; animals() hitList()s; killAnimal(id) → body;
  // solidAt(lat, lng) → something truthy for a building; shootBuilding(solid, spec, lat, lng) → a note; hurtPlayer(spec, name) → a note; hitCar(spec, name) → a note;
  // fx() the FireView; sound(name, volume); perf(type, detail) for the performance log; onLine(line) for each new log line; fired(shot) for each shot, to tell a shared world.
  constructor({ maps3d, map, glbUrl, hooks = {}, config = GAME.agents.duel, Behaviour = Duel, prefix = 'agent' }) {
    Object.assign(this, { maps3d, map, glbUrl, hooks, config, Behaviour, prefix });
    this.lines = [];
    this.buildings = new Map(); // key: the building, for those agents have gone into
    this.serial = 0;
    this.paused = false;
    this.started = 0;
    this.people = new PeopleView({ maps3d, map, people: this.asPeople(), glbUrl, cars: NO_CARS, mine: () => null });
  }

  get names() { return Object.fromEntries(this.agents.map((agent) => [agent.id, agent.name])); }

  start(now = performance.now()) {
    this.origin = { ...this.hooks.where() };
    this.agents = this.config.people.map((person, i) => newAgent({ id: `${this.prefix}${i}`, ...person }));
    this.brain = new this.Behaviour(this.agents, this.config);
    this.started = now;
    this.say(`${this.agents.map((agent) => agent.name).join(' and ')} appear around you`);
    this.handle(this.brain.start(now, this.world()), now);
  }

  stop() {
    for (const id of [...this.people.shown.keys()]) this.people.remove(id);
    this.agents = [];
    this.say('Agents removed');
  }

  world() {
    const here = this.hooks.where(), anchor = toLocal(this.origin, here.lat, here.lng), foot = this.hooks.foot?.();
    const blocked = (x, y, agent) => this.blockedFor(agent, foot)(x, y);
    const world = { anchor, blocked, sightBlocked: (a, b) => this.sightBlocked(a, b, foot), indoors: !!foot, ground: GROUND_FLOOR, playerInside: null };
    if (!foot) return world;
    const inside = foot.walker.inside;
    world.playerInside = inside?.buildingId ? { key: inside.buildingId, level: foot.level } : null;
    const at = (agent) => this.footLocal(foot, agent.x, agent.y), back = (spot) => spot && this.ownLocal(foot, spot.x, spot.y);
    const building = (key) => this.buildings.get(key);
    Object.assign(world, {
      refuge: (agent, within, centre, leash) => this.refuge(foot, agent, within, centre, leash),
      wallPoint: (key, agent) => building(key) && back(foot.agentWallPoint(building(key), ...Object.values(at(agent)))),
      enter: (key, agent) => building(key) && back(foot.agentEnter(building(key), ...Object.values(at(agent)))),
      exit: (key, agent) => building(key) && back(foot.agentExit(building(key), ...Object.values(at(agent)))),
      stairs: (key) => {
        const spot = building(key) && foot.agentStairs(building(key));
        return spot && { ...back(spot), floors: building(key).plan.floors };
      },
      atStairs: (key, agent) => !!building(key) && foot.agentAtStairs(building(key), ...Object.values(at(agent))),
    });
    return world;
  }

  // Metres in the walk's frame from metres in ours, and back.
  footLocal(foot, x, y) { const at = fromLocal(this.origin, x, y); return foot.localOf(at.lat, at.lng); }
  ownLocal(foot, x, y) { const at = foot.place ? fromLocal(foot.origin, x, y) : null; return at && toLocal(this.origin, at.lat, at.lng); }

  // What stops an agent where it is. Outdoors: buildings, unless it's standing in one, when it may walk out. Inside: anything outside its building,
  // and the floor's walls and furniture if the player is on that floor, as only that floor is laid out.
  blockedFor(agent, foot) {
    if (!foot) {
      const solid = this.hooks.solidAt;
      if (!solid) return () => false;
      const stuck = Number.isFinite(agent?.x) && this.solidHere(agent.x, agent.y);
      return stuck ? () => false : (x, y) => this.solidHere(x, y);
    }
    if (agent?.inside) {
      const walls = foot.agentRoomWalls(agent.inside.key, agent.inside.level);
      return (x, y) => {
        const at = this.footLocal(foot, x, y), piece = foot.place.footprintAt(at.x, at.y);
        if (!piece || piece.buildingId !== agent.inside.key) return true;
        return !!walls?.some((w) => distToSegment(at.x, at.y, w.ax, w.ay, w.bx, w.by) < WALL_THICK);
      };
    }
    const inPiece = (x, y) => { const at = this.footLocal(foot, x, y); return foot.place.footprintAt(at.x, at.y); };
    const stuck = Number.isFinite(agent?.x) && inPiece(agent.x, agent.y);
    return stuck ? () => false : (x, y) => !!inPiece(x, y);
  }

  solidHere(x, y) {
    const at = fromLocal(this.origin, x, y);
    return this.hooks.solidAt?.(at.lat, at.lng);
  }

  // The nearest open building within reach whose wall is within the leash, found by looking at spots around the agent. Remembered by its key.
  refuge(foot, agent, within, centre, leash) {
    let best = null, bestDist = Infinity;
    const seen = new Set();
    for (let dx = -within; dx <= within; dx += REFUGE_STEP) {
      for (let dy = -within; dy <= within; dy += REFUGE_STEP) {
        if (Math.hypot(dx, dy) > within) continue;
        const at = this.footLocal(foot, agent.x + dx, agent.y + dy), found = foot.agentBuilding(at.x, at.y);
        if (!found?.key || seen.has(found.key)) continue;
        seen.add(found.key);
        if (!found.open) continue;
        const here = this.footLocal(foot, agent.x, agent.y), wall = foot.agentWallPoint(found.building, here.x, here.y), own = wall && this.ownLocal(foot, wall.x, wall.y);
        if (!own || Math.hypot(own.x - centre.x, own.y - centre.y) > leash) continue;
        const d = Math.hypot(own.x - agent.x, own.y - agent.y);
        if (d < bestDist) { best = found; bestDist = d; }
      }
    }
    if (!best) return null;
    this.buildings.set(best.key, best.building);
    return { key: best.key };
  }

  buildingName(key) {
    const plan = this.buildings.get(key)?.plan;
    if (!plan) return null;
    const name = typeName(plan);
    return plan.name ? name : name ? `a building (${name.toLowerCase()})` : 'a building';
  }

  // Whether something stands between two agents in the same place, kept for a moment per pair: a building outdoors, or a wall of the floor inside.
  sightBlocked(a, b, foot) {
    if (!sameSpace(a, b)) return true;
    const key = `${a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`}|${a.inside?.key}|${a.inside?.level}`, now = performance.now(), known = (this.sight ??= new Map()).get(key);
    if (known && now - known.at < SIGHT_KEPT_MS) return known.blocked;
    const solid = this.roundSolid(a, foot), length = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.ceil(length / SIGHT_STEP);
    let found = false;
    for (let i = 1; i < steps && !found; i++) found = !!solid?.(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    this.sight.set(key, { at: now, blocked: found });
    return found;
  }

  // What a round from this shooter stops at: { piece } for a building's outer wall, { wall } for a wall inside, { outline } for a building seen from the car.
  roundSolid(shooter, foot) {
    if (!foot) return this.hooks.solidAt ? (x, y) => this.solidHere(x, y) : null;
    if (shooter.inside) {
      const walls = foot.agentRoomWalls(shooter.inside.key, shooter.inside.level), building = this.buildings.get(shooter.inside.key);
      return (x, y) => {
        const at = this.footLocal(foot, x, y), piece = foot.place.footprintAt(at.x, at.y);
        if (!piece || piece.buildingId !== shooter.inside.key) return { wall: true }; // its own outer wall: a fire is set from outside, as the player's shots do
        return walls?.some((w) => distToSegment(at.x, at.y, w.ax, w.ay, w.bx, w.by) < WALL_THICK / 2) ? { wall: true } : null;
      };
    }
    return (x, y) => this.solidHere(x, y);
  }

  // Keeps the origin near the player, carrying the agents' places over.
  rebase() {
    const here = this.hooks.where();
    if (Math.hypot(...Object.values(toLocal(this.origin, here.lat, here.lng))) < REBASE_BEYOND) return;
    for (const agent of this.agents) Object.assign(agent, toLocal(here, ...Object.values(fromLocal(this.origin, agent.x, agent.y))));
    this.origin = { ...here };
  }

  // Each frame while the game runs. dt seconds, now ms.
  tick(dt, now) {
    if (!this.agents?.length) return;
    if (!this.paused) {
      this.rebase();
      this.handle(this.brain.step(dt, now, this.world()), now);
    }
    this.people.update(this.hooks.where(), now);
  }

  handle(events, now) {
    for (const event of events) {
      if (event.type === 'shot') { this.shot(event, now); continue; }
      if (event.key) event.what = this.buildingName(event.key);
      this.say(describe(event, this.names), event.type === 'enter' || event.type === 'leave' || event.type === 'stairs' ? 'phase' : event.type);
      if (event.type === 'phase' || event.type === 'teleport' || event.type === 'down') this.hooks.perf?.('agent', { type: event.type, phase: event.phase, agent: event.agent ?? event.hunter });
    }
  }

  // Traces a round and does what it meets. The target only counts if nothing came first.
  shot(event, now) {
    const spec = GAME.weapons[event.weapon], shooter = this.agents.find((agent) => agent.id === event.agent), name = shooter?.name ?? event.agent;
    const bodies = [], foot = this.hooks.foot?.(), inside = event.inside ?? null; // where it was fired from, before this step's moves
    for (const agent of this.agents) if (agent.id !== event.agent && agent.id !== event.target && !agent.downUntil && sameSpace(agent, { inside })) bodies.push({ kind: 'agent', id: agent.id, name: agent.name, x: agent.x, y: agent.y, radius: GAME.shots.bodyRadius });
    const player = this.hooks.player?.(), playerInside = foot?.walker.inside?.buildingId ? { key: foot.walker.inside.buildingId, level: foot.level } : null;
    if (player && sameSpace({ inside }, { inside: player.inside ? playerInside : null })) {
      const at = toLocal(this.origin, player.lat, player.lng);
      bodies.push({ kind: player.inCar ? 'car' : 'player', x: at.x, y: at.y, radius: player.inCar ? CAR_RADIUS : GAME.shots.bodyRadius });
    }
    for (const animal of inside ? [] : this.hooks.animals?.() ?? []) {
      const at = toLocal(this.origin, animal.lat, animal.lng);
      bodies.push({ kind: 'animal', id: animal.id, name: `a ${animal.kind}`, x: at.x, y: at.y, radius: animal.shotRadius || animal.radius });
    }
    const solidAt = this.roundSolid({ inside }, foot) ?? undefined;
    const met = traceRound(event.from, event.end, bodies, solidAt);
    let outcome = null, stop = event.end;
    if (met) {
      stop = { x: met.x, y: met.y };
      const at = fromLocal(this.origin, met.x, met.y);
      if (met.kind === 'solid' && solidAt(met.x, met.y)?.wall) outcome = { kind: 'wall' };
      else if (met.kind === 'solid') outcome = { kind: 'building', note: this.hooks.shootBuilding?.(solidAt(met.x, met.y), spec, at.lat, at.lng) };
      else if (met.body.kind === 'player') outcome = { kind: 'player', note: this.hooks.hurtPlayer?.(spec, name) };
      else if (met.body.kind === 'car') outcome = { kind: 'car', note: this.hooks.hitCar?.(spec, name) };
      else if (met.body.kind === 'animal') outcome = { kind: 'animal', name: met.body.name, note: this.hooks.killAnimal?.(met.body.id) ? 'down' : 'already down' };
      else outcome = { kind: 'agent', id: met.body.id, name: met.body.name };
    } else if (event.lands) {
      const target = this.agents.find((agent) => agent.id === event.target);
      outcome = { kind: 'agent', id: event.target, name: target?.name };
      this.handle(this.brain.struck(event, target, now), now);
    }
    if (outcome?.kind === 'agent' && outcome.id !== event.target) this.handle(this.brain.struck(event, this.agents.find((agent) => agent.id === outcome.id), now), now);
    const from = fromLocal(this.origin, event.from.x, event.from.y), heard = sameSpace({ inside }, { inside: playerInside }) ? 1 : MUFFLED;
    const end = fromLocal(this.origin, stop.x, stop.y);
    this.hooks.fired?.({ weapon: spec.item, ...from, endLat: end.lat, endLng: end.lng, heading: shooter?.heading ?? 0, building: inside?.key ?? null, floor: inside ? inside.level : null });
    if (!inside) this.hooks.fx?.()?.shot({ ...from, heading: shooter?.heading }, fromLocal(this.origin, stop.x, stop.y)); // the map's flash and streak; indoors there's only the sound
    const here = this.hooks.where(), away = Math.hypot(...Object.values(toLocal(here, from.lat, from.lng)));
    if (away < this.config.soundWithin) this.hooks.sound?.(spec.sound || 'gunshot', heard * Math.min(1, FULL_VOLUME_WITHIN / Math.max(away, 1)));
    this.say(describe(event, this.names, outcome), outcome?.kind === 'player' || outcome?.kind === 'car' ? 'danger' : outcome?.kind === 'agent' ? 'hit' : 'shot');
    if (outcome?.kind === 'player' || outcome?.kind === 'car') this.hooks.perf?.('agent', { type: 'hitYou', agent: event.agent, weapon: event.weapon, note: outcome.note });
  }

  say(text, kind = 'note') {
    const seconds = this.started ? (performance.now() - this.started) / 1000 : 0, line = { n: ++this.serial, at: seconds, text, kind };
    this.lines.push(line);
    if (this.lines.length > LOG_KEPT) this.lines.shift();
    this.hooks.onLine?.(line);
  }

  // A line about each agent for the window: where, doing what, with what, and its score.
  status() {
    if (!this.agents?.length) return [];
    const here = this.hooks.where(), anchor = toLocal(this.origin, here.lat, here.lng), brain = this.brain;
    return this.agents.map((agent) => {
      const role = brain.hunting === agent ? 'hunter' : 'hunted', away = Math.round(Math.hypot(agent.x - anchor.x, agent.y - anchor.y));
      const doing = agent.downUntil ? 'down' : agent.reloadUntil ? 'reloading' : agent.speed > 0 ? (agent.running ? 'running' : 'walking') : 'standing';
      const where = agent.inside ? `in ${this.buildingName(agent.inside.key) ?? 'a building'}, floor ${agent.inside.level}` : 'outdoors';
      return { name: agent.name, colour: agent.look.colours.jacket, text: `${role}, ${doing} ${where}, ${away} m from you · ${GAME.weapons[agent.weapon]?.item ?? '-'} ${agent.reloadUntil ? '…' : agent.loaded} · ${agent.hits} hits of ${agent.shots}, taken ${agent.taken}` };
    });
  }

  // Agents on this floor of this building, for the walk to draw in the room (Foot.roomAgents): where they stand in its frame.
  inRoom(key, level, foot) {
    return (this.agents ?? []).filter((agent) => agent.inside?.key === key && agent.inside.level === level).map((agent) => ({
      member: { id: agent.id, name: agent.name, figure: agent.look.figure, colours: agent.look.colours, agent: true },
      place: { heading: agent.heading, gait: agent.frame, flags: 0 },
      at: this.footLocal(foot, agent.x, agent.y),
    }));
  }

  get phase() { return this.brain ? `${this.brain.phase}, round ${this.brain.round + 1}` : 'none'; }

  // Who they are and where, for a shared world (agentsShared.js).
  members() {
    return (this.agents ?? []).map((agent) => ({ id: agent.id, name: agent.name, ...agent.look }));
  }

  places() {
    return (this.agents ?? []).map((agent) => packAgentPlace({ id: agent.id, ...fromLocal(this.origin, agent.x, agent.y), heading: agent.heading, gait: agent.frame, flags: FLAGS.onFoot, building: agent.inside?.key ?? null, floor: agent.inside?.level ?? null }));
  }

  // What PeopleView asks of a world's people, answered from the agents.
  asPeople() {
    const view = this, member = (agent) => ({ id: agent.id, name: agent.name, figure: agent.look.figure, colours: agent.look.colours, online: true, lives: 1 });
    return {
      member: (id) => { const agent = view.agents?.find((one) => one.id === id); return agent && member(agent); },
      get othersOnline() { return (view.agents ?? []).map(member); },
      get others() { return this.othersOnline; },
      drawnAt: (id) => {
        const agent = this.agents?.find((one) => one.id === id);
        if (!agent) return null;
        return { ...fromLocal(this.origin, agent.x, agent.y), heading: agent.heading, gait: agent.frame, flags: FLAGS.onFoot | (agent.inside ? FLAGS.indoors : 0) };
      },
    };
  }
}

// Someone else's agents in a shared world (HeardAgents in agentsShared.js): drawn on the map like players, and in a room on the player's floor.
export class HeardAgentsView {
  constructor({ maps3d, map, glbUrl, heard }) {
    this.heard = heard;
    this.people = new PeopleView({ maps3d, map, people: heard.asPeople(), glbUrl, cars: NO_CARS, mine: () => null });
  }

  tick(viewer, now) {
    this.people.update(viewer, now);
  }

  inRoom(key, level, foot, now = performance.now()) {
    return this.heard.inRoom(key, level, now).map(({ member, place, lat, lng }) => ({ member, place, at: foot.localOf(lat, lng) }));
  }
}
