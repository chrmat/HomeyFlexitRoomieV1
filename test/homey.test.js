'use strict';
// Exercise the actual driver and device with a small Homey SDK double and real loopback UDP.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const udp = require('node:dgram');
const { once } = require('node:events');
const Module = require('node:module');
const { setTimeout: wait } = require('node:timers/promises');
const manifest = require('../app.json');
const load = Module._load;
Module._load = function (name, ...rest) {
  if (name === 'homey') return { Device: class {}, Driver: class {}, App: class {} };
  return load.call(this, name, ...rest);
};
const Driver = require('../drivers/roomie/driver');
const Device = require('../drivers/roomie/device');
const App = require('../app');
Module._load = load;

async function fan(t) {
  const sock = udp.createSocket('udp4');
  const f = { on: 0, speed: 1, mode: 0, boost: 0, log: [] };
  sock.on('message', (msg, peer) => {
    const [cmd, value] = msg.subarray(6);
    f.log.push(cmd);
    if (cmd === 3) f.on ^= 1;
    if (cmd === 4) { f.speed = value; if (f.turnOff) f.on = 0; }
    if (cmd === 6) f.mode = value;
    if (cmd === 20 && !f.ignore) f.boost = value;
    if (cmd !== 1) return;
    const fields = [3,f.on,4,f.speed,5,128,6,f.mode,7,8,51];
    if (f.boost !== null) fields.push(20,f.boost);
    const data = Buffer.concat([Buffer.from('master'),Buffer.from(fields),Buffer.from([13,10])]);
    sock.send(f.broken ? Buffer.from('bad') : data, peer.port, peer.address);
  });
  sock.bind(0,'127.0.0.1');
  await once(sock,'listening');
  t.after(() => sock.close());
  f.target = { host:'127.0.0.1', port:sock.address().port };
  return f;
}

async function fixture(t, { legacy=false, noBoost=false } = {}) {
  const f = await fan(t);
  if (noBoost) f.boost = null;
  const driver = new Driver(), device = new Device(), app = new App();
  const state = {}, listeners = {}, actions = {}, conditions = {}, devices = [];
  const stats = { up:0, down:0, available:true };
  const homey = {
    __: key => key,
    flow: {
      getActionCard: id => ({registerRunListener: fn => { actions[id] = fn; }}),
      getConditionCard: id => ({registerRunListener: fn => { conditions[id] = fn; }}),
    },
    setTimeout(fn, ms) { stats.poll = fn; stats.ms = ms; return 1; },
    clearTimeout() { stats.poll = null; },
  };
  app.homey = homey;
  await app.onInit();
  Object.assign(driver, { homey, manifest:manifest.drivers[0], getDevices: () => devices });
  let probe;
  await driver.onPair({setHandler: (id, fn) => { assert.equal(id,'probe'); probe = fn; }});
  const info = await probe(f.target);
  const settings = legacy ? {host:'',port:4000,interval:'30'} : info.settings;
  const caps = new Set(info.capabilities);
  if (legacy) { caps.delete('roomie_contact'); caps.delete('roomie_manual'); }
  Object.assign(device, {
    driver, homey, getSettings: () => ({...settings}), setSettings: v => Object.assign(settings,v),
    getStoreValue: k => legacy ? f.target[k] : undefined,
    hasCapability: k => caps.has(k), addCapability: k => caps.add(k),
    getCapabilityValue: k => state[k], setCapabilityValue: (k,v) => { state[k] = v; },
    registerCapabilityListener: (k,v) => { listeners[k] = v; },
    setAvailable() { stats.up++; stats.available = true; },
    setUnavailable() { stats.down++; stats.available = false; },
    getAvailable: () => stats.available, error: e => { throw e; },
  });
  devices.push(device);
  t.after(() => device.onUninit());
  await device.onInit();
  for (let i=0; i<100 && !stats.poll; i++) await wait(10);
  assert.ok(stats.poll);
  const change = async patch => {
    const newSettings = {...settings,...patch};
    await device.onSettings({newSettings,changedKeys:Object.keys(patch)});
    Object.assign(settings,patch);
    await stats.poll();
  };
  return {f,device,settings,probe,change,stats,state,listeners,actions,conditions};
}

test('pairing: optional boost, duplicate rejection and two separate fans', async t => {
  const {f,probe,listeners} = await fixture(t,{noBoost:true});
  assert(!listeners.roomie_boost);
  await assert.rejects(probe(f.target),/duplicate/);
  const other = await fan(t);
  assert((await probe(other.target)).capabilities.includes('roomie_boost'));
});

test('speed requires final power confirmation, not just matching speed', async t => {
  const {f,state,listeners} = await fixture(t);
  f.turnOff = true;
  await assert.rejects(listeners.roomie_speed('high'),/confirm/);
  assert.equal(state.onoff,false);
  assert.equal(state.roomie_speed,'high');
  assert.equal(f.log.filter(cmd => cmd === 3).length,1);
});

test('legacy upgrade, manual percentage, diagnostics and polling backoff', async t => {
  const {f,settings,stats,state,device,conditions} = await fixture(t,{legacy:true});
  assert.equal(settings.port,f.target.port);
  assert.equal(state.measure_humidity,51);
  assert.match(state.roomie_contact,/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  f.speed = 4; await stats.poll();
  assert.equal(state.roomie_manual,50);
  assert.equal(stats.up,0);
  f.broken = true;
  for (const ms of [60000,120000,240000,300000,300000]) {
    await stats.poll(); assert.equal(stats.ms,ms);
  }
  assert.equal(stats.down,1);
  await assert.rejects(conditions.is_roomie_speed({device,value:'manual'}),/unknown/);
  f.broken = false; f.speed = 2; await stats.poll();
  assert.equal(stats.up,1); assert.equal(stats.ms,30000); assert.equal(state.roomie_manual,null);
  device.onUninit(); assert.equal(stats.poll,null);
});

test('settings: all intervals, invalid endpoint rollback and endpoint change', async t => {
  const {change,stats,state,f} = await fixture(t);
  for (const interval of ['10','15','30','60','120']) {
    await change({interval}); assert.equal(stats.ms,Number(interval)*1000);
  }
  await assert.rejects(change({interval:'0'}),/interval/);
  await assert.rejects(change({host:'invalid'}),/target/);
  const other = await fan(t); other.broken = true;
  await assert.rejects(change(other.target),/offline/);
  f.mode = 2; await stats.poll(); assert.equal(state.roomie_airflow,'air_supply');
  other.broken = false; other.mode = 1;
  await change(other.target); assert.equal(state.roomie_airflow,'heat_recovery');
});

test('Flow actions and conditions match the manifest and read back fan state', async t => {
  const {f,actions,conditions,device,state} = await fixture(t);
  for (const [group,handlers] of Object.entries({actions,conditions})) {
    assert.deepEqual(Object.keys(handlers).sort(),manifest.flow[group].map(c=>c.id).sort());
  }
  await actions.set_roomie_speed({device,value:'medium'});
  assert(state.onoff && await conditions.is_roomie_speed({device,value:'medium'}));
  await actions.set_roomie_airflow({device,value:'heat_recovery'});
  assert(await conditions.is_roomie_airflow({device,value:'heat_recovery'}));
  await actions.boost_true({device}); assert(await conditions.is_roomie_boost({device}));
  f.ignore = true; await assert.rejects(actions.boost_false({device}),/confirm/);
  assert(state.roomie_boost);
  f.ignore = false; await actions.boost_false({device}); assert(!state.roomie_boost);
});

test('pairing view reports a localized failure and retries successfully', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const html = fs.readFileSync(require.resolve('../drivers/roomie/pair/address.html'), 'utf8');
  const no = require('../locales/no.json');
  const en = require('../locales/en.json');
  assert.deepEqual(Object.keys(no).sort(), Object.keys(en).sort());
  for (const [,key] of html.matchAll(/data-i18n="([^"]+)"/g)) assert(no[key]);
  const fields = {};
  let submit, done = false, created;
  for (const [,id] of html.matchAll(/ id="([^"]+)"/g)) fields[id] = {};
  fields['roomie-form'].addEventListener = (_,fn) => { submit = fn; };
  const Homey = {
    setTitle() {}, __: key => no[key],
    emit: async (_,input) => { if (!input.host) throw new Error(no.target); return input; },
    createDevice: async d => { created = d; }, done: () => { done = true; },
  };
  vm.runInNewContext(html.split('<script>')[1].split('</script>')[0], {
    Homey, document: {getElementById: id => fields[id]},
  });
  await submit({preventDefault() {}});
  assert.equal(fields['roomie-status'].textContent,no.target);
  assert.equal(fields['roomie-add'].disabled,false);
  assert(!done);
  fields['roomie-host'].value = '127.0.0.1';
  await submit({preventDefault() {}});
  assert(done && created.host === '127.0.0.1');
});

test('four outstanding commands per fan, reject overflow and release capacity on failure', async t => {
  const {device,stats} = await fixture(t);
  const burst = [device.control('roomie_speed','manual'), ...Array.from({length:5}, () => device.control('onoff',false))];
  const outcomes = await Promise.allSettled(burst);
  assert.deepEqual(outcomes.map(x => x.reason?.message ?? 'ok'), ['manual','ok','ok','ok','busy','busy']);
  await device.control('onoff',false);
  await stats.poll();
  assert.equal(stats.ms,30000);
});

test('stagger fan startup without accumulating device references', () => {
  const driver = new Driver();
  assert.deepEqual([100,100,200,3000].map(now => driver.startDelay(now)), [0,500,900,0]);
});

test('throttle diagnostics, preserve last good time on failure, refresh on recovery', async t => {
  let now = Date.UTC(2026,0,1);
  t.mock.method(Date, 'now', () => now);
  const {stats,state,f} = await fixture(t);
  assert.equal(state.roomie_contact,'2026-01-01 00:00');
  now += 240000; await stats.poll();
  assert.equal(state.roomie_contact,'2026-01-01 00:00');
  now += 60000; await stats.poll();
  assert.equal(state.roomie_contact,'2026-01-01 00:05');
  now += 60000; await stats.poll();
  now += 60000; f.broken = true; await stats.poll();
  assert.equal(state.roomie_contact,'2026-01-01 00:06');
  f.broken = false; await stats.poll();
  assert.equal(state.roomie_contact,'2026-01-01 00:07');
});
