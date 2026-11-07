// Agents on the map: runs a behaviour from agents.js (Duel unless told otherwise), draws its people with PeopleView, the same models and name tags as other
// players, and works out what each round meets: the other agent, an animal, a building or the player. What that does to the game comes back through hooks,
// so main.js keeps the say over health, animals and fires. Nothing here costs a Google call: moving models on the loaded map isn't billed.
import { Duel, describe, newAgent, traceRound } from './agents.js';
import { PeopleView } from './peopleView.js';
import { fromLocal, toLocal } from './footData.js';
import { FLAGS } from './protocol.js';
import { GAME } from './gameConfig.js';

const LOG_KEPT = 400;
const REBASE_BEYOND = 2000;     // m from the origin before it moves, so metres stay small
const NO_CARS = { around: () => [], records: new Map() };
const CAR_RADIUS = 2.2;         // m, the player's car as a round sees it
const FULL_VOLUME_WITHIN = 8;   // m
const SIGHT_STEP = 1.5;         // m between looks for a wall along a line of sight
const SIGHT_KEPT_MS = 250;      // a line of sight is looked at again after this, as walls are many lookups

export class AgentsView {
  // hooks, all optional: where() the player's { lat, lng }; player() { lat, lng, onFoot, inside, inCar }; animals() hitList()s; killAnimal(id) → body;
  // solidAt(lat, lng) → something truthy for a building; shootBuilding(solid, spec, lat, lng) → a note; hurtPlayer(spec, name) → a note; hitCar(spec, name) → a note;
  // fx() the FireView; sound(name, volume); perf(type, detail) for the performance log; onLine(line) for each new log line.
  constructor({ maps3d, map, glbUrl, hooks = {}, config = GAME.agents.duel, Behaviour = Duel, prefix = 'agent' }) {
    Object.assign(this, { maps3d, map, glbUrl, hooks, config, Behaviour, prefix });
    this.lines = [];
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
    const here = this.hooks.where(), anchor = toLocal(this.origin, here.lat, here.lng);
    const blocked = this.hooks.solidAt ? (x, y) => { const at = fromLocal(this.origin, x, y); return !!this.hooks.solidAt(at.lat, at.lng); } : null;
    return { anchor, blocked, sightBlocked: blocked && ((a, b) => this.sightBlocked(a, b, blocked)) };
  }

  // Whether a building stands between two agents, kept for a moment per pair.
  sightBlocked(a, b, blocked) {
    const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`, now = performance.now(), known = (this.sight ??= new Map()).get(key);
    if (known && now - known.at < SIGHT_KEPT_MS) return known.blocked;
    const length = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.ceil(length / SIGHT_STEP);
    let found = false;
    for (let i = 1; i < steps && !found; i++) found = blocked(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    this.sight.set(key, { at: now, blocked: found });
    return found;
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
      this.say(describe(event, this.names), event.type);
      if (event.type === 'phase' || event.type === 'teleport' || event.type === 'down') this.hooks.perf?.('agent', { type: event.type, phase: event.phase, agent: event.agent ?? event.hunter });
    }
  }

  // Traces a round and does what it meets. The target only counts if nothing came first.
  shot(event, now) {
    const spec = GAME.weapons[event.weapon], shooter = this.agents.find((agent) => agent.id === event.agent), name = shooter?.name ?? event.agent;
    const bodies = [];
    for (const agent of this.agents) if (agent.id !== event.agent && agent.id !== event.target && !agent.downUntil) bodies.push({ kind: 'agent', id: agent.id, name: agent.name, x: agent.x, y: agent.y, radius: GAME.shots.bodyRadius });
    const player = this.hooks.player?.();
    if (player && !player.inside) {
      const at = toLocal(this.origin, player.lat, player.lng);
      bodies.push({ kind: player.inCar ? 'car' : 'player', x: at.x, y: at.y, radius: player.inCar ? CAR_RADIUS : GAME.shots.bodyRadius });
    }
    for (const animal of this.hooks.animals?.() ?? []) {
      const at = toLocal(this.origin, animal.lat, animal.lng);
      bodies.push({ kind: 'animal', id: animal.id, name: `a ${animal.kind}`, x: at.x, y: at.y, radius: animal.shotRadius || animal.radius });
    }
    const solidAt = this.hooks.solidAt ? (x, y) => { const at = fromLocal(this.origin, x, y); return this.hooks.solidAt(at.lat, at.lng); } : undefined;
    const met = traceRound(event.from, event.end, bodies, solidAt);
    let outcome = null, stop = event.end;
    if (met) {
      stop = { x: met.x, y: met.y };
      const at = fromLocal(this.origin, met.x, met.y);
      if (met.kind === 'solid') outcome = { kind: 'building', note: this.hooks.shootBuilding?.(solidAt(met.x, met.y), spec, at.lat, at.lng) };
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
    const from = fromLocal(this.origin, event.from.x, event.from.y);
    this.hooks.fx?.()?.shot({ ...from, heading: shooter?.heading }, fromLocal(this.origin, stop.x, stop.y));
    const here = this.hooks.where(), away = Math.hypot(...Object.values(toLocal(here, from.lat, from.lng)));
    if (away < this.config.soundWithin) this.hooks.sound?.(spec.sound || 'gunshot', Math.min(1, FULL_VOLUME_WITHIN / Math.max(away, 1)));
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
      return { name: agent.name, colour: agent.look.colours.jacket, text: `${role}, ${doing}, ${away} m from you · ${GAME.weapons[agent.weapon]?.item ?? '-'} ${agent.reloadUntil ? '…' : agent.loaded} · ${agent.hits} hits of ${agent.shots}, taken ${agent.taken}` };
    });
  }

  get phase() { return this.brain ? `${this.brain.phase}, round ${this.brain.round + 1}` : 'none'; }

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
        return { ...fromLocal(this.origin, agent.x, agent.y), heading: agent.heading, gait: agent.frame, flags: FLAGS.onFoot };
      },
    };
  }
}
