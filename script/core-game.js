// Core game logic extracted into a single file with no visual dependencies.
// Export default CoreGame class which manages game state, actions, ticking and events.

export default class CoreGame {
  constructor(opts = {}) {
    this._subscribers = {};
    this.time = 0; // seconds

    // default configuration and costs
    this.config = Object.assign({
      gatherPer10s: 2, // wood per 10s per gatherer
      lightCost: 5, // wood
      stokeCost: 1, // wood
      fireDecayPerSec: 0.05, // intensity loss per second
      stokeIncrease: 0.6, // intensity increase per stoke
      lightIntensity: 3.0, // initial intensity when lighted
    }, opts.config || {});

    this.reset();
  }

  reset() {
    // core runtime state
    this.state = {
      time: 0,
      stores: {
        wood: 70,
        // other resources can be added as needed
      },
      workers: {
        gatherers: 0
      },
      fire: {
        alive: false,
        intensity: 0
      },
      built: {
        // building name => count
      },
      flags: {},
    };
    this._emit('reset', this.getState());
  }

  // safe deep clone for state exposure
  getState() {
    return JSON.parse(JSON.stringify(this.state));
  }

  setState(newState = {}) {
    // simple merge (overwrites matching keys)
    this.state = Object.assign({}, this.state, newState);
    if (newState.stores) this.state.stores = Object.assign({}, this.state.stores, newState.stores);
    if (newState.fire) this.state.fire = Object.assign({}, this.state.fire, newState.fire);
    if (newState.workers) this.state.workers = Object.assign({}, this.state.workers, newState.workers);
    if (newState.built) this.state.built = Object.assign({}, this.state.built, newState.built);
    this._emit('stateSet', this.getState());
  }

  // event system
  on(event, cb) {
    if (!this._subscribers[event]) this._subscribers[event] = new Set();
    this._subscribers[event].add(cb);
    return () => this.off(event, cb);
  }

  off(event, cb) {
    if (!this._subscribers[event]) return;
    this._subscribers[event].delete(cb);
  }

  _emit(event, payload) {
    const subs = this._subscribers[event];
    if (subs) {
      subs.forEach(cb => {
        try {
          cb(this.getState(), payload);
        } catch (e) {
          // swallow subscriber errors
          // user of the module should handle thrown errors in callbacks
        }
      });
    }
  }

  // perform a named action. Returns result object {ok: boolean, reason?:string}
  performAction(action, params = {}) {
    switch (action) {
      case 'gather':
        return this._actionGather(params);
      case 'light':
      case 'lightFire':
        return this._actionLight(params);
      case 'stoke':
      case 'stokeFire':
        return this._actionStoke(params);
      case 'build':
        return this._actionBuild(params);
      case 'wait':
        return this._actionWait(params);
      default:
        return { ok: false, reason: 'unknown_action' };
    }
  }

  _actionGather() {
    // instant gather action: add a chunk of wood based on gather rate and gatherers
    const perSec = (this.config.gatherPer10s / 10) * Math.max(0, this.state.workers.gatherers);
    const amount = Math.max(1, Math.round(perSec));
    this._changeStore('wood', amount);
    this._emit('action', { action: 'gather', amount });
    return { ok: true, gained: amount };
  }

  _actionLight() {
    const cost = this.config.lightCost;
    if (this.state.fire.alive) return { ok: false, reason: 'fire_already_lit' };
    if (this.state.stores.wood < cost) return { ok: false, reason: 'not_enough_wood' };
    this._changeStore('wood', -cost);
    this.state.fire.alive = true;
    this.state.fire.intensity = this.config.lightIntensity;
    this._emit('fireChange', this.getState());
    return { ok: true };
  }

  _actionStoke() {
    const cost = this.config.stokeCost;
    if (!this.state.fire.alive) return { ok: false, reason: 'no_fire' };
    if (this.state.stores.wood < cost) return { ok: false, reason: 'not_enough_wood' };
    this._changeStore('wood', -cost);
    this.state.fire.intensity += this.config.stokeIncrease;
    this._emit('fireChange', this.getState());
    return { ok: true };
  }

  _actionBuild({ thing, cost }) {
    // cost map should be provided or we use a default small set
    const defaultCosts = {
      trap: { wood: 10 },
      cart: { wood: 30 },
      gatherer: { wood: 20 }
    };
    const thingCosts = cost || defaultCosts[thing];
    if (!thing || !thingCosts) return { ok: false, reason: 'invalid_build' };
    // check affordability
    for (const res in thingCosts) {
      if ((this.state.stores[res] || 0) < thingCosts[res]) return { ok: false, reason: 'not_enough_'+res };
    }
    // deduct
    for (const res in thingCosts) this._changeStore(res, -thingCosts[res]);
    this.state.built[thing] = (this.state.built[thing] || 0) + 1;

    // special effects: if building gatherer, increase worker count
    if (thing === 'gatherer') this.state.workers.gatherers += 1;

    this._emit('built', { thing });
    return { ok: true };
  }

  _actionWait({ seconds = 1 } = {}) {
    this.step(seconds);
    return { ok: true };
  }

  // advance simulation by number of seconds (can be fractional)
  step(seconds = 1) {
    if (seconds <= 0) return;
    const ticks = Math.max(1, Math.ceil(seconds));
    const perTick = seconds / ticks;
    for (let i = 0; i < ticks; i++) {
      this._tick(perTick);
    }
    this._emit('tick', { seconds });
  }

  _tick(dt) {
    // dt in seconds
    this.time += dt;
    this.state.time = this.time;

    // passive production: gatherers produce wood
    const woodPerSec = (this.config.gatherPer10s / 10) * this.state.workers.gatherers;
    if (woodPerSec > 0) this._changeStore('wood', woodPerSec * dt);

    // fire decay
    if (this.state.fire.alive) {
      this.state.fire.intensity -= this.config.fireDecayPerSec * dt;
      if (this.state.fire.intensity <= 0) {
        this.state.fire.intensity = 0;
        this.state.fire.alive = false;
        this._emit('fireOut', this.getState());
      } else {
        this._emit('fireChange', this.getState());
      }
    }

    // normalize numeric stores to reasonable rounding
    for (const k of Object.keys(this.state.stores)) {
      // keep 2 decimal places for fractional production
      this.state.stores[k] = Math.round(this.state.stores[k] * 100) / 100;
    }

    this._emit('state', this.getState());
  }

  _changeStore(name, delta) {
    if (!this.state.stores[name]) this.state.stores[name] = 0;
    this.state.stores[name] += delta;
    // never go below 0
    if (this.state.stores[name] < 0) this.state.stores[name] = 0;
    this._emit('storeChange', { name, value: this.state.stores[name], delta });
  }

  // convenience: add worker
  addWorker(kind = 'gatherers', count = 1) {
    if (!this.state.workers[kind]) this.state.workers[kind] = 0;
    this.state.workers[kind] += count;
    this._emit('workers', this.getState());
  }

  // serialization helpers
  serialize() {
    return JSON.stringify(this.state);
  }

  deserialize(json) {
    try {
      const s = (typeof json === 'string') ? JSON.parse(json) : json;
      this.setState(s);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: 'invalid_json' };
    }
  }
}
