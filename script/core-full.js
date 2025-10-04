// core-full.js
// Single-file standalone core game engine (ES module)
// Default export: GameEngine class

export default class GameEngine {
  constructor(opts = {}) {
    this.options = Object.assign({
      tickInterval: 1, // seconds per automatic step if started
      autosaveDelay: 1
    }, opts);

    // simple pub/sub
    this._subs = {};

    // State container (minimal subset of original game's StateManager usage)
    this.State = {
      version: 1.0,
      stores: { wood: 70 },
      features: {},
      game: { buildings: {}, workers: {} },
      income: {},
      config: { lightsOff: true, soundOn: false, hyperMode: false },
      time: 0
    };

    // Engine runtime state
    this.time = 0;
    this._tickTimer = null;
    this.activeModule = 'Room';

    // simple default config for gameplay values
    this.config = Object.assign({
      gatherPer10s: 2,
      lightCost: 5,
      stokeCost: 1,
      fireDecayPerSec: 0.05,
      stokeIncrease: 0.6,
      lightIntensity: 3.0
    }, opts.config || {});

    // fire state separate for convenience
    this.fire = { alive: false, intensity: 0 };

    // buildings and workers
    this.built = {};
    this.workers = { gatherers: 0 };

    // Events registry (simplified). Each entry: { scope: 'Room'|'Outside'|'Global', isAvailable(fn), scenes }
    this.Events = [];
    this._loadDefaultEvents();
  }

  /* -----------------------------
     Pub/Sub
     -----------------------------*/
  on(event, cb) {
    if (!this._subs[event]) this._subs[event] = new Set();
    this._subs[event].add(cb);
    return () => this.off(event, cb);
  }
  off(event, cb) {
    if (!this._subs[event]) return;
    this._subs[event].delete(cb);
  }
  _emit(event, payload) {
    const s = this._subs[event];
    if (!s) return;
    for (const cb of s) {
      try { cb(payload); } catch (e) { /* swallow */ }
    }
  }

  /* -----------------------------
     State helpers (small subset of original $SM)
     -----------------------------*/
  get(path, zero) {
    if (!path) return this.State;
    const parts = path.split(/\.|\[|\]|\"|\'/).filter(Boolean);
    let cur = this.State;
    for (const p of parts) {
      if (cur == null) return zero ? 0 : undefined;
      cur = cur[p];
    }
    if ((cur === undefined || cur === null || (typeof cur === 'object' && Object.keys(cur).length===0)) && zero) return 0;
    return cur;
  }
  set(path, value) {
    const parts = path.split(/\.|\[|\]|\"|\'/).filter(Boolean);
    let cur = this.State;
    for (let i=0;i<parts.length-1;i++){
      const p = parts[i];
      if (cur[p] === undefined) cur[p] = {};
      cur = cur[p];
    }
    cur[parts[parts.length-1]] = value;
    this._emit('stateUpdate', { path, value });
  }
  add(path, delta) {
    const old = this.get(path, true) || 0;
    const n = old + delta;
    this.set(path, n);
    return n;
  }

  /* -----------------------------
     Save/load
     -----------------------------*/
  exportSave() { return JSON.stringify({ State: this.State, fire: this.fire, built: this.built, workers: this.workers, time: this.time }); }
  importSave(json) {
    try {
      const obj = (typeof json === 'string') ? JSON.parse(json) : json;
      if (obj.State) this.State = obj.State;
      if (obj.fire) this.fire = obj.fire;
      if (obj.built) this.built = obj.built;
      if (obj.workers) this.workers = obj.workers;
      if (obj.time) this.time = obj.time;
      this._emit('load', this.getState());
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'invalid_json' }; }
  }

  getState() {
    return {
      State: JSON.parse(JSON.stringify(this.State)),
      fire: Object.assign({}, this.fire),
      built: Object.assign({}, this.built),
      workers: Object.assign({}, this.workers),
      time: this.time
    };
  }

  /* -----------------------------
     Core actions
     -----------------------------*/
  performAction(action, params = {}) {
    switch (action) {
      case 'gather': return this._gather(params);
      case 'light': return this._light(params);
      case 'stoke': return this._stoke(params);
      case 'build': return this._build(params);
      case 'travel': return this.travelTo(params.module);
      case 'triggerEvent': return this.triggerEvent(params.eventIndex || 0, params.scene || 'start');
      case 'wait': return this.step(params.seconds || 1);
      default: return { ok: false, reason: 'unknown_action' };
    }
  }

  _gather() {
    const perSec = (this.config.gatherPer10s/10) * Math.max(0, this.workers.gatherers);
    const amount = Math.max(1, Math.round(perSec || 1));
    this.add('stores.wood', amount);
    this._emit('action', { action: 'gather', amount });
    return { ok: true, gained: amount };
  }

  _light() {
    const cost = this.config.lightCost;
    const have = this.get('stores.wood', true);
    if (this.fire.alive) return { ok: false, reason: 'fire_already_lit' };
    if (have < cost) return { ok: false, reason: 'not_enough_wood' };
    this.add('stores.wood', -cost);
    this.fire.alive = true; this.fire.intensity = this.config.lightIntensity;
    this._emit('fire', this.fire);
    return { ok: true };
  }

  _stoke() {
    const cost = this.config.stokeCost;
    const have = this.get('stores.wood', true);
    if (!this.fire.alive) return { ok: false, reason: 'no_fire' };
    if (have < cost) return { ok: false, reason: 'not_enough_wood' };
    this.add('stores.wood', -cost);
    this.fire.intensity += this.config.stokeIncrease;
    this._emit('fire', this.fire);
    return { ok: true };
  }

  _build({ thing, cost }) {
    const defaultCosts = { trap: { wood: 10 }, cart: { wood: 30 }, hut: { wood: 100 }, gatherer: { wood: 20 } };
    const thingCosts = cost || defaultCosts[thing];
    if (!thing || !thingCosts) return { ok: false, reason: 'invalid_build' };
    for (const res in thingCosts) if ((this.get('stores.'+res, true) || 0) < thingCosts[res]) return { ok: false, reason: 'not_enough_'+res };
    for (const res in thingCosts) this.add('stores.'+res, -thingCosts[res]);
    this.built[thing] = (this.built[thing]||0) + 1;
    if (thing === 'gatherer') this.workers.gatherers += 1;
    this._emit('built', { thing });
    return { ok: true };
  }

  travelTo(moduleName) {
    if (!moduleName) return { ok: false }; this.activeModule = moduleName; this._emit('travel', moduleName); return { ok: true };
  }

  /* -----------------------------
     Events subsystem (simplified)
     -----------------------------*/
  _loadDefaultEvents() {
    // Simplified, standalone events adapted from script/events/*.js
    const Engine = this;

    const push = (ev) => this.Events.push(ev);

    // Global events
    push({
      scope: 'Global',
      title: 'The Thief',
      isAvailable() { return (Engine.activeModule === 'Room' || Engine.activeModule === 'Outside') && Engine.get('game.thieves') == 1; },
      scenes: {
        start: {
          text: ['the villagers haul a filthy man out of the store room.'],
          onLoad() {},
          buttons: {
            kill: { text: 'hang', onChoose() { Engine.add('stores.wood', 100); } },
            spare: { text: 'spare', onChoose() { Engine.add('stores.scales', 10); } }
          }
        }
      }
    });

    // Room events (simplified)
    push({
      scope: 'Room',
      title: 'The Nomad',
      isAvailable() { return Engine.activeModule === 'Room'; },
      scenes: {
        start: {
          text: ['a nomad shuffles into view.'],
          buttons: {
            buyScales: { text: 'buy scales', onChoose() { if (Engine.get('stores.fur', true) >= 100) { Engine.add('stores.fur', -100); Engine.add('stores.scales', 1); } } },
            buyTeeth: { text: 'buy teeth', onChoose() { if (Engine.get('stores.fur', true) >= 200) { Engine.add('stores.fur', -200); Engine.add('stores.teeth', 1); } } },
            buyBait: { text: 'buy bait', onChoose() { if (Engine.get('stores.fur', true) >= 5) { Engine.add('stores.fur', -5); Engine.add('stores.bait', 1); } } },
            goodbye: { text: 'leave' }
          }
        }
      }
    });

    push({
      scope: 'Room',
      title: 'Noises Inside',
      isAvailable() { return Engine.activeModule === 'Room' && Engine.get('stores.wood', true) > 0; },
      scenes: {
        start: {
          text: ['scratching noises can be heard from the store room.'],
          buttons: {
            investigate: { text: 'investigate', onChoose() { Engine.add('stores.wood', -Math.max(1, Math.floor(Engine.get('stores.wood', true) * 0.1))); Engine.add('stores.scales', 1); } },
            ignore: { text: 'ignore' }
          }
        }
      }
    });

    push({
      scope: 'Room',
      title: 'Mysterious Wanderer',
      isAvailable() { return Engine.activeModule === 'Room'; },
      scenes: {
        start: {
          text: ['a wanderer arrives with an empty cart.'],
          buttons: {
            give100: { text: 'give 100', onChoose() { if (Engine.get('stores.wood', true) >= 100) { Engine.add('stores.wood', -100); Engine.add('stores.wood', 300); } } },
            give500: { text: 'give 500', onChoose() { if (Engine.get('stores.wood', true) >= 500) { Engine.add('stores.wood', -500); Engine.add('stores.wood', 1500); } } },
            deny: { text: 'deny' }
          }
        }
      }
    });

    // Outside events (simplified)
    push({
      scope: 'Outside',
      title: 'Ruined Trap',
      isAvailable() { return Engine.activeModule === 'Outside' && (Engine.get('game.buildings.trap', true) > 0); },
      scenes: {
        start: {
          text: ['some of the traps have been torn apart.'],
          onLoad() { const n = Math.max(1, Math.floor(Math.random() * (Engine.get('game.buildings.trap', true) || 1))); Engine.add('game.buildings.trap', -n); },
          buttons: { track: { text: 'track' }, ignore: { text: 'ignore' } }
        }
      }
    });

    push({
      scope: 'Outside',
      title: 'Beast Attack',
      isAvailable() { return Engine.activeModule === 'Outside' && Engine.get('game.population', true) > 0; },
      scenes: {
        start: {
          text: ['a pack of snarling beasts pours out of the trees.'],
          onLoad() { const numKilled = Math.floor(Math.random() * 10) + 1; Engine.add('game.population', -numKilled); Engine.add('stores.fur', 50); },
          buttons: { end: { text: 'go home' } }
        }
      }
    });

    // Encounters simplified: a handful of encounter events that reward loot
    const encounters = [
      { title: 'Snarling Beast', condition: () => true, reward: { fur: 3, meat: 2 } },
      { title: 'Gaunt Man', condition: () => true, reward: { cloth: 2, teeth: 1 } },
      { title: 'Strange Bird', condition: () => true, reward: { scales: 2, meat: 1 } }
    ];
    encounters.forEach((c) => {
      push({
        scope: 'Outside',
        title: c.title,
        isAvailable() { return Engine.activeModule === 'Outside'; },
        scenes: {
          start: {
            text: ['you encounter: ' + c.title],
            onLoad() { for (const k in c.reward) Engine.add('stores.'+k, c.reward[k]); },
            buttons: { leave: { text: 'leave' } }
          }
        }
      });
    });

    // Setpieces / special locations simplified
    push({
      scope: 'Global',
      title: 'Outpost',
      isAvailable() { return true; },
      scenes: { start: { text: ['a safe place in the wilds.'], onLoad() { Engine.add('stores.cured_meat', 5); }, buttons: { leave: { text: 'leave' } } } }
    });

    // Marketing / small events
    push({
      scope: 'Global',
      title: 'Penrose Promo',
      isAvailable() { return !Engine.get('marketing.penrose'); },
      scenes: { start: { text: ['a strange thrumming, pounding and crashing.'], buttons: { givein: { text: 'give in', onChoose() { Engine.set('marketing.penrose', true); } }, ignore: { text: 'ignore' } } } }
    });

    // Simple hut fire / sickness events adapted from Outside
    push({
      scope: 'Outside',
      title: 'Hut Fire',
      isAvailable() { return Engine.activeModule === 'Outside' && (Engine.get('game.buildings.hut', true) > 0) && (Engine.get('game.population', true) > 50); },
      scenes: { start: { text: ['a fire rampages through one of the huts.'], onLoad() { Engine.add('game.buildings.hut', -1); const p = Math.max(1, Math.floor(Math.random()*5)); Engine.add('game.population', -p); }, buttons: { mourn: { text: 'mourn' } } } }
    });

    // Keep list manageable — more events can be added as needed.
  }

  listAvailableEvents(scope) {
    return this.Events.map((e,i) => ({ index: i, title: e.title, scope: e.scope })).filter(e => !scope || e.scope === scope || e.scope === 'Global');
  }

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

  /* -----------------------------
     Income / timers
     -----------------------------*/
  setIncome(source, options) {
    this.State.income[source] = Object.assign({}, options);
  }

  collectIncomeTick() {
    // simplified: iterate incomes, decrement timeLeft
    let changed = false;
    for (const source in this.State.income) {
      const inc = this.State.income[source];
      if (!('timeLeft' in inc) || typeof inc.timeLeft !== 'number') inc.timeLeft = inc.delay || 0;
      inc.timeLeft -= 1;
      if (inc.timeLeft <= 0) {
        if (inc.stores) {
          for (const k in inc.stores) this.add('stores.'+k, inc.stores[k]);
        }
        inc.timeLeft = inc.delay || 0;
        changed = true;
      }
    }
    if (changed) this._emit('income', this.State.income);
  }

  /* -----------------------------
     Ticking / stepping
     -----------------------------*/
  start() {
    if (this._tickTimer) return;
    this._tickTimer = setInterval(() => this.step(this.options.tickInterval), this.options.tickInterval*1000);
    this._emit('start');
  }
  stop() { if (this._tickTimer) { clearInterval(this._tickTimer); this._tickTimer = null; this._emit('stop'); } }

  step(seconds = 1) {
    const steps = Math.ceil(seconds);
    for (let i=0;i<steps;i++) this._tick(1);
    return { ok: true };
  }

  _tick(dtSeconds) {
    this.time += dtSeconds; this.State.time = this.time;

    // passive production: gatherers
    const woodPerSec = (this.config.gatherPer10s/10) * (this.workers.gatherers || 0);
    if (woodPerSec) this.add('stores.wood', woodPerSec * dtSeconds);

    // fire decay
    if (this.fire.alive) {
      this.fire.intensity -= this.config.fireDecayPerSec * dtSeconds;
      if (this.fire.intensity <= 0) { this.fire.intensity = 0; this.fire.alive = false; this._emit('fireOut'); }
      else this._emit('fire', this.fire);
    }

    // collect income tick once per second
    this.collectIncomeTick();

    // broadcast state
    this._emit('tick', this.getState());
  }
}
