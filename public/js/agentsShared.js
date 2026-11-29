// Agents in a shared world. One browser runs them (agentsView.js); it tells the server who they are and sends where they are and each shot, and every other
// browser draws them and hears their guns from that. Their rounds only touch the world of the browser running them. One set per world. Pure, tested; the
// server uses the cleaning here too.
import { FLAGS, NAME_MOST, cleanLook } from './protocol.js';
import { placeAt } from './people.js';

export const AGENTS_MOST = 4;          // agents in one world
export const SEND_EVERY = 200;         // ms between the places the running browser sends
export const DRAW_BEHIND = 350;        // ms in the past to draw them: more than SEND_EVERY, so there's always a later place to move towards
export const QUIET = 3000;             // ms with no news before they're hidden
const KEPT = 6;                        // places remembered per agent
const AGENT_ID = /^agent\d$/;
const BUILDING_ID = /^-?\d{1,9}_-?\d{1,9}$/;
const FLOOR_MOST = 300;
const GAIT_MOST = 16;

const round7 = (n) => Math.round(n * 1e7) / 1e7;

// Who the agents are, as sent and as kept by the server: [{ id, name, figure, colours }], or null if anything is wrong.
export function cleanAgentMembers(list) {
  if (!Array.isArray(list) || !list.length || list.length > AGENTS_MOST) return null;
  const ids = new Set(), out = [];
  for (const member of list) {
    if (!member || typeof member.id !== 'string' || !AGENT_ID.test(member.id) || ids.has(member.id)) return null;
    if (typeof member.name !== 'string' || !member.name.trim() || member.name.length > NAME_MOST) return null;
    const look = cleanLook(member.figure, member.colours);
    if (!look) return null;
    ids.add(member.id);
    out.push({ id: member.id, name: member.name.trim(), ...look });
  }
  return out;
}

// One agent's place on the wire: [id, lat, lng, heading, gait, flags, building, floor]. building and floor are null outdoors.
export function packAgentPlace({ id, lat, lng, heading, gait, flags, building = null, floor = null }) {
  return [id, round7(lat), round7(lng), Math.round(heading) % 360, gait | 0, flags | 0, building ?? null, building ? floor : null];
}

// A place as sent, checked against the agents' ids. Null if it's wrong in any way.
export function readAgentPlace(row, ids) {
  if (!Array.isArray(row) || row.length !== 8) return null;
  const [id, lat, lng, heading, gait, flags, building, floor] = row;
  if (!ids.has(id)) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (!Number.isFinite(heading) || !Number.isInteger(gait) || gait < 0 || gait > GAIT_MOST || !Number.isInteger(flags) || flags < 0 || flags > 0xffff) return null;
  if (building !== null && (typeof building !== 'string' || !BUILDING_ID.test(building) || !Number.isInteger(floor) || Math.abs(floor) > FLOOR_MOST)) return null;
  if (building === null && floor !== null) return null;
  return { id, lat, lng, heading: ((heading % 360) + 360) % 360, gait, flags, building, floor };
}

// Whether a shot at (building, floor) is heard in the same space as someone at (building, floor): both outdoors, or the same floor of one building.
export const sameSpaceAs = (a, b) => (a.building ?? null) === (b.building ?? null) && (!a.building || a.floor === b.floor);

// Another browser's agents, as this browser hears of them: who they are, whose they are, and where to draw them.
export class HeardAgents {
  constructor() {
    this.by = null;           // the member running them
    this.list = [];
    this.places = new Map();  // id: [{ ...place, at }]
  }

  set(by, members) {
    this.by = members?.length ? by : null;
    this.list = this.by ? members : [];
    this.places.clear();
  }

  // Places just sent, as rows. now: when they arrived, in ms.
  heard(rows, now) {
    if (!this.by || !Array.isArray(rows)) return;
    const ids = new Set(this.list.map((member) => member.id));
    for (const row of rows) {
      const place = readAgentPlace(row, ids);
      if (!place) continue;
      const list = this.places.get(place.id) ?? [];
      list.push({ ...place, speed: 0, at: now });
      if (list.length > KEPT) list.shift();
      this.places.set(place.id, list);
    }
  }

  drawnAt(id, now) {
    const list = this.places.get(id);
    if (!list?.length || now - list.at(-1).at > QUIET) return null;
    return placeAt(list, now - DRAW_BEHIND);
  }

  // Those on this floor of this building: { member, place, lat, lng }, for the walk to draw in the room.
  inRoom(key, level, now) {
    return this.list.flatMap((member) => {
      const there = this.drawnAt(member.id, now);
      if (!there || there.building !== key || there.floor !== level) return [];
      return [{ member: { ...member, agent: true }, place: { heading: there.heading, gait: there.gait, flags: there.flags }, lat: there.lat, lng: there.lng }];
    });
  }

  // What PeopleView asks of a world's people. Indoors they're hidden from the map, as players are.
  asPeople() {
    const heard = this, member = (one) => ({ ...one, online: true, lives: 1 });
    return {
      member: (id) => { const one = heard.list.find((m) => m.id === id); return one ? member(one) : null; },
      get othersOnline() { return heard.list.map(member); },
      get others() { return this.othersOnline; },
      drawnAt: (id, now) => {
        const there = heard.drawnAt(id, now);
        return there && { ...there, flags: there.flags | FLAGS.onFoot | (there.building ? FLAGS.indoors : 0) };
      },
    };
  }
}
