// core-extract.js
// Consolidated, single-file extraction of core game mechanics (no DOM, no audio, default export)
// Provides state management, engine actions, timers, income, and a simplified event system.

export default class CoreExtract {
  constructor(opts = {}) {
    this.options = Object.assign({ tickInterval: 1 }, opts);

    // subscribers for events
    this._subs = {};

    // Mirror of original State categories
    this.State = {
      version: 1.3,
      features: {},
      stores: {
        wood: 70
      },
      character: {},
      income: {},
      timers: {},
      game: {
        buildings: {},
        population: 0
      },
      playStats: {},
      previous: {},
      config: { lightsOff: true, soundOn: false, hyperMode: false },
      wait: {},
      cooldown: {}
    };

    // Lightweight runtime state
    this.time = 0;
    this.fire = { alive: false, intensity: 0 };
    this.built = Object.assign({}, this.State.game.buildings);
    this.workers = Object.assign({}, this.State.game.workers || { gatherers: 0 });
    this.activeModule = 'Room';

    // Gameplay constants (configurable)
    this.config = Object.assign({
      gatherPer10s: 2,
      lightCost: 5,
      stokeCost: 1,
      fireDecayPerSec: 0.05,
      stokeIncrease: 0.6,
      lightIntensity: 3.0
    }, opts.config || {});

    this.Events = [];
    this._tickTimer = null;

    // initialize events and behaviors
    this._initEvents();
  }

  // ------- Pub/Sub -------
  on(ev, cb) { if (!this._subs[ev]) this._subs[ev] = new Set(); this._subs[ev].add(cb); return () => this.off(ev, cb); }
  off(ev, cb) { if (!this._subs[ev]) return; this._subs[ev].delete(cb); }
  _emit(ev, payload) { const s = this._subs[ev]; if (!s) return; for (const cb of s) { try { cb(payload); } catch (e) {} } }

  // ------- State Manager-like helpers (subset of $SM) -------
  get(path, zero) {
    if (!path) return this.State;
    const parts = String(path).split(/\.|\[|\]|\"|\'/).filter(Boolean);
    let cur = this.State;
    for (const p of parts) { if (cur == null) return zero ? 0 : undefined; cur = cur[p]; }
    if ((cur === undefined || cur === null || (typeof cur === 'object' && Object.keys(cur).length === 0)) && zero) return 0;
    return cur;
  }
  set(path, value) {
    const parts = String(path).split(/\.|\[|\]|\"|\'/).filter(Boolean);
    let cur = this.State;
    for (let i = 0; i < parts.length - 1; i++) { const p = parts[i]; if (cur[p] === undefined) cur[p] = {}; cur = cur[p]; }
    cur[parts[parts.length - 1]] = value;
    this._emit('stateUpdate', { path, value });
  }
  add(path, delta, noEvent) {
    const old = this.get(path, true) || 0;
    const n = old + delta;
    this.set(path, n);
    if (!noEvent) this._emit('add', { path, delta, value: n });
    return n;
  }
  addM(parent, map, noEvent) { for (const k in map) this.add(parent + '["' + k + '"]', map[k], true); if (!noEvent) this._emit('addM', { parent, map }); }
  remove(path) { // basic delete
    const parts = String(path).split(/\.|\[|\]|\"|\'/).filter(Boolean);
    let cur = this.State; for (let i = 0; i < parts.length - 1; i++) { cur = cur && cur[parts[i]]; if (!cur) return; }
    delete cur[parts[parts.length - 1]]; this._emit('remove', path);
  }

  // ------- Save/load -------
  exportSave() {
    return JSON.stringify({ State: this.State, fire: this.fire, built: this.built, workers: this.workers, time: this.time });
  }
  importSave(json) {
    try {
      const obj = typeof json === 'string' ? JSON.parse(json) : json;
      if (obj.State) this.State = obj.State;
      if (obj.fire) this.fire = obj.fire;
      if (obj.built) this.built = obj.built;
      if (obj.workers) this.workers = obj.workers;
      if (obj.time) this.time = obj.time;
      this._emit('load', this.getState());
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'invalid_json' }; }
  }

  // ------- Core actions -------
  performAction(action, params = {}) {
    switch (action) {
      case 'gather': return this._gather(params);
      case 'light': return this._light(params);
      case 'stoke': return this._stoke(params);
      case 'build': return this._build(params);
      case 'travel': return this.travelTo(params.module);
      case 'triggerEvent': return this.triggerEvent(params.index, params.scene);
      case 'wait': return this.step(params.seconds || 1);
      default: return { ok: false, reason: 'unknown_action' };
    }
  }

  _gather() {
    const perSec = (this.config.gatherPer10s / 10) * Math.max(0, this.workers.gatherers || 0);
    const amount = Math.max(1, Math.round(perSec || 1));
    this.add('stores.wood', amount);
    this._emit('action', { action: 'gather', amount });
    return { ok: true, gained: amount };
  }
  _light() {
    const cost = this.config.lightCost;
    if (this.fire.alive) return { ok: false, reason: 'fire_already_lit' };
    if (this.get('stores.wood', true) < cost) return { ok: false, reason: 'not_enough_wood' };
    this.add('stores.wood', -cost);
    this.fire.alive = true; this.fire.intensity = this.config.lightIntensity;
    this._emit('fire', this.fire);
    return { ok: true };
  }
  _stoke() {
    const cost = this.config.stokeCost;
    if (!this.fire.alive) return { ok: false, reason: 'no_fire' };
    if (this.get('stores.wood', true) < cost) return { ok: false, reason: 'not_enough_wood' };
    this.add('stores.wood', -cost);
    this.fire.intensity += this.config.stokeIncrease;
    this._emit('fire', this.fire);
    return { ok: true };
  }

  _build({ thing, cost }) {
    const defaultCosts = { trap: { wood: 10 }, cart: { wood: 30 }, hut: { wood: 100 }, gatherer: { wood: 20 } };
    const thingCosts = cost || defaultCosts[thing];
    if (!thing || !thingCosts) return { ok: false, reason: 'invalid_build' };
    for (const res in thingCosts) if ((this.get('stores.' + res, true) || 0) < thingCosts[res]) return { ok: false, reason: 'not_enough_' + res };
    for (const res in thingCosts) this.add('stores.' + res, -thingCosts[res]);
    this.State.game.buildings[thing] = (this.State.game.buildings[thing] || 0) + 1;
    if (thing === 'gatherer') this.workers.gatherers += 1;
    this._emit('built', { thing });
    return { ok: true };
  }

  // travel between modules
  travelTo(module) { if (!module) return { ok: false }; this.activeModule = module; this._emit('travel', module); return { ok: true }; }

  // ------- Events system (simplified conversions) -------
  _initEvents() {
    const E = this;
    const push = ev => this.Events.push(ev);

    // Convert a selection of events from original sources into simplified handlers
    push({ scope: 'Global', title: 'The Thief', isAvailable() { return (E.activeModule === 'Room' || E.activeModule === 'Outside') && E.get('game.thieves') == 1; }, scenes: { start: { text: ['the villagers haul a filthy man out of the store room.'], onLoad() {}, buttons: { kill: { text: 'hang', onChoose() { E.add('stores.wood', 50); E.set('game.thieves', 2); } }, spare: { text: 'spare', onChoose() { E.add('stores.scales', 5); E.set('game.thieves', 2); } } } } } });

    push({ scope: 'Room', title: 'Noises', isAvailable() { return E.activeModule === 'Room' && E.get('stores.wood'); }, scenes: { start: { text: ['through the walls, shuffling noises can be heard.'], onLoad() {}, buttons: { investigate: { text: 'investigate', onChoose() { const wood = Math.max(1, Math.floor(E.get('stores.wood', true) * 0.1)); E.add('stores.wood', -wood); E.add('stores.scales', 1); } }, ignore: { text: 'ignore' } } } } });

    push({ scope: 'Room', title: 'Mysterious Wanderer', isAvailable() { return E.activeModule === 'Room'; }, scenes: { start: { text: ['a wanderer arrives with an empty cart.'], buttons: { give100: { text: 'give 100', onChoose() { if (E.get('stores.wood', true) >= 100) { E.add('stores.wood', -100); E.add('stores.wood', 300); } } }, give500: { text: 'give 500', onChoose() { if (E.get('stores.wood', true) >= 500) { E.add('stores.wood', -500); E.add('stores.wood', 1500); } } }, deny: { text: 'turn him away' } } } } });

    // Outside events
    push({ scope: 'Outside', title: 'Ruined Trap', isAvailable() { return E.activeModule === 'Outside' && E.get('game.buildings.trap', true) > 0; }, scenes: { start: { text: ['some of the traps have been torn apart.'], onLoad() { const n = Math.max(1, Math.floor(Math.random() * (E.get('game.buildings.trap', true) || 1))); E.add('game.buildings.trap', -n); }, buttons: { track: { text: 'track' }, ignore: { text: 'ignore' } } } } });

    push({ scope: 'Outside', title: 'Beast Attack', isAvailable() { return E.activeModule === 'Outside' && E.get('game.population', true) > 0; }, scenes: { start: { text: ['a pack of snarling beasts pours out of the trees.'], onLoad() { const numKilled = Math.floor(Math.random() * 10) + 1; E.add('game.population', -numKilled); E.add('stores.fur', 50); }, buttons: { end: { text: 'go home' } } } } });

    // Encounters simplified
    const encounters = [ { title: 'Snarling Beast', reward: { fur: 3, meat: 2 } }, { title: 'Gaunt Man', reward: { cloth: 2, teeth: 1 } }, { title: 'Strange Bird', reward: { scales: 2, meat: 1 } } ];
    encounters.forEach((c) => push({ scope: 'Outside', title: c.title, isAvailable() { return E.activeModule === 'Outside'; }, scenes: { start: { text: ['you encounter: ' + c.title], onLoad() { for (const k in c.reward) E.add('stores.' + k, c.reward[k]); }, buttons: { leave: { text: 'leave' } } } }));

    // Setpieces / special simplified events
    push({ scope: 'Global', title: 'Outpost', isAvailable() { return true; }, scenes: { start: { text: ['a safe place in the wilds.'], onLoad() { E.add('stores.cured_meat', 5); }, buttons: { leave: { text: 'leave' } } } } });

    // Marketing/penrose simplified
    push({ scope: 'Global', title: 'Penrose Promo', isAvailable() { return !E.get('marketing.penrose'); }, scenes: { start: { text: ['a strange thrumming, pounding and crashing.'], buttons: { givein: { text: 'give in', onChoose() { E.set('marketing.penrose', true); } }, ignore: { text: 'ignore' } } } } });
  }

  listAvailableEvents(scope) { return this.Events.map((e, i) => ({ index: i, title: e.title, scope: e.scope })).filter(e => !scope || e.scope === scope || e.scope === 'Global'); }

  triggerEvent(index, sceneName = 'start') {
    const ev = this.Events[index];
    if (!ev) return { ok: false, reason: 'no_event' };
    if (!ev.isAvailable()) return { ok: false, reason: 'unavailable' };
    const scene = ev.scenes[sceneName];
    if (!scene) return { ok: false, reason: 'no_scene' };
    if (typeof scene.onLoad === 'function') scene.onLoad();
    this._emit('event', { event: ev.title, scene: sceneName });
    return { ok: true, event: ev.title };
  }

  // ------- Income and timers (simplified) -------
  setIncome(source, options) { this.State.income[source] = Object.assign({}, options); }
  collectIncomeTick() { let changed = false; for (const source in this.State.income) { const inc = this.State.income[source]; if (!('timeLeft' in inc) || typeof inc.timeLeft !== 'number') inc.timeLeft = inc.delay || 0; inc.timeLeft -= 1; if (inc.timeLeft <= 0) { if (inc.stores) for (const k in inc.stores) this.add('stores.' + k, inc.stores[k]); inc.timeLeft = inc.delay || 0; changed = true; } } if (changed) this._emit('income', this.State.income); }

  // ------- Ticking and stepping -------
  start() { if (this._tickTimer) return; this._tickTimer = setInterval(() => this.step(this.options.tickInterval), this.options.tickInterval * 1000); this._emit('start'); }
  stop() { if (this._tickTimer) { clearInterval(this._tickTimer); this._tickTimer = null; this._emit('stop'); } }
  step(seconds = 1) { const steps = Math.ceil(seconds); for (let i = 0; i < steps; i++) this._tick(1); return { ok: true }; }

  _tick(dtSeconds) {
    this.time += dtSeconds; this.State.time = this.time;
    // passive production
    const woodPerSec = (this.config.gatherPer10s / 10) * (this.workers.gatherers || 0);
    if (woodPerSec) this.add('stores.wood', woodPerSec * dtSeconds);
    // fire decay
    if (this.fire.alive) {
      this.fire.intensity -= this.config.fireDecayPerSec * dtSeconds;
      if (this.fire.intensity <= 0) { this.fire.intensity = 0; this.fire.alive = false; this._emit('fireOut'); } else this._emit('fire', this.fire);
    }
    // income
    this.collectIncomeTick();
    this._emit('tick', this.getState());
  }

  getState() { return { State: JSON.parse(JSON.stringify(this.State)), fire: Object.assign({}, this.fire), built: Object.assign({}, this.State.game.buildings), workers: Object.assign({}, this.workers), time: this.time }; }
}