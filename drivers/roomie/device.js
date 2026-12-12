'use strict';

const Homey = require('homey');
const { Roomie } = require('../../lib/roomie');

const SPEEDS = [null, 'low', 'medium', 'high', 'manual'];
const AIRFLOW = ['ventilation', 'heat_recovery', 'air_supply'];

module.exports = class RoomieDevice extends Homey.Device {
  #client;
  #timer;
  #pending = Promise.resolve();
  #stopped = false;

  async onInit() {
    this.#client = new Roomie({ host: this.getStoreValue('host'), port: this.getStoreValue('port') });
    this.#listen('onoff', on => this.#client.setPower(on), 'on');
    this.#listen('roomie_airflow', mode => this.#client.setAirflow(AIRFLOW.indexOf(mode)), 'airflow', status => AIRFLOW[status.airflow]);
    this.#listen('roomie_boost', boost => this.#client.setBoost(boost), 'boost');
    this.#listen('roomie_speed', async speed => {
      const level = SPEEDS.indexOf(speed);
      if (level < 1 || level > 3) throw new Error('Choose low, medium or high; manual speed is read-only');
      const power = await this.#client.setPower(true);
      if (!power.on) throw new Error('The fan did not confirm power on');
      return this.#client.setSpeed(level);
    }, 'speed', status => SPEEDS[status.speed]);
    void this.#poll();
  }

  #run(fn) {
    const result = this.#pending.then(() => {
      if (!this.#stopped) return fn();
      throw new Error('Device is no longer active');
    });
    this.#pending = result.catch(() => {});
    return result;
  }

  #listen(cap, operation, key, reported = status => status[key]) {
    if (!this.hasCapability(cap)) return;
    this.registerCapabilityListener(cap, value => this.#run(async () => {
      const status = await operation(value);
      if (this.#stopped) return;
      await this.#apply(status);
      if (reported(status) !== value) throw new Error(`Fan did not confirm ${key}`);
    }));
  }

  async #apply(status) {
    await this.setAvailable();
    for (const [cap, value] of Object.entries({
      onoff: status.on,
      roomie_speed: SPEEDS[status.speed] ?? null,
      roomie_airflow: AIRFLOW[status.airflow] ?? null,
      measure_humidity: status.humidity,
      roomie_boost: status.boost,
    })) {
      if (!this.#stopped && this.hasCapability(cap) && this.getCapabilityValue(cap) !== value) {
        await this.setCapabilityValue(cap, value);
      }
    }
  }

  async #poll() {
    try {
      await this.#run(async () => {
        let status;
        try { status = await this.#client.status(); }
        catch (error) {
          if (!this.#stopped) await this.setUnavailable(error.message);
          return;
        }
        if (!this.#stopped) await this.#apply(status);
      });
    } catch (error) {
      if (!this.#stopped) this.error(error);
    } finally {
      if (!this.#stopped) this.#timer = this.homey.setTimeout(() => void this.#poll(), 30_000);
    }
  }

  onUninit() {
    this.#stopped = true;
    if (this.#timer !== undefined) this.homey.clearTimeout(this.#timer);
  }
};
