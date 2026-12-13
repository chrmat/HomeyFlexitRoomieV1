'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { once } = require('node:events');
const { Roomie, endpoint, parseStatus } = require('../lib/roomie');

const frame = (values, footer = true) => Buffer.concat([
  Buffer.from('master'), Buffer.from(values), Buffer.from(footer ? '\r\n' : ''),
]);

test('parses v1 status, skips undocumented bytes and honors fixed-width fields', () => {
  assert.deepEqual(parseStatus(frame([3,1,4,4,5,128,6,2,7,8,56,14,3,0,8,20,0])), {
    on:true, speed:4, manualSpeed:128, airflow:2, humidity:56, boost:false,
  });
});

test('unknown sensor values stay null; missing or invalid power and non-v1 packets fail', () => {
  for (const humidity of [0, 101, 255]) {
    const status = parseStatus(frame([3,0,8,humidity], false));
    assert.equal(status.humidity, null);
    assert.equal(status.boost, null);
    assert.equal(status.airflow, null);
  }
  assert.throws(() => parseStatus(frame([3])), /power/);
  assert.throws(() => parseStatus(frame([3,2])), /power/);
  assert.throws(() => parseStatus(Buffer.from('other')), /EcoVent v1/);
});

test('validates explicit IPv4 and UDP port', () => {
  assert.deepEqual(endpoint({ host: ' 192.168.1.30 ' }), { host: '192.168.1.30', port: 4000 });
  assert.equal(endpoint({ host:'127.0.0.1', port:'4001' }).port, 4001);
  for (const port of [false, 0, 65536, 4.2, '44e1', null]) {
    assert.throws(() => endpoint({ host:'127.0.0.1', port }), /UDP port/);
  }
  assert.throws(() => endpoint({ host:'example.org' }), /IPv4/);
});

async function fan(t, { boost = 0, ignoreBoost = false, drop = 0, dropAfterToggle = false } = {}) {
  const socket = dgram.createSocket('udp4');
  const log = [];
  let power = 0, speed = 1, mode = 0;
  socket.on('message', (msg, peer) => {
    assert.equal(msg.length, 10);
    assert.equal(msg.subarray(0,6).toString(), 'mobile');
    assert.equal(msg.subarray(-2).toString(), '\r\n');
    log.push([msg[6], msg[7]]);
    switch (msg[6]) {
      case 1: {
        if (drop > 0) { drop--; break; }
        const status = [3,power,4,speed,6,mode,7,8,47];
        if (boost !== null) status.push(20,boost);
        socket.send(frame(status), peer.port, peer.address);
        break;
      }
      case 3: power ^= 1; if (dropAfterToggle) drop = 100; break;
      case 4: speed = msg[7]; break;
      case 6: mode = msg[7]; break;
      case 20: if (!ignoreBoost) boost = msg[7]; break;
      default: assert.fail('Unexpected command');
    }
  });
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  t.after(() => socket.close());
  const client = new Roomie({ host:'127.0.0.1',port:socket.address().port }, { timeout:70,retries:1,settle:1 });
  return { client, log };
}

test('real UDP: serializes simultaneous power requests and reads back all controls', async t => {
  const { client, log } = await fan(t);
  assert.equal((await client.status()).humidity, 47);
  const states = await Promise.all([client.setPower(true), client.setPower(true)]);
  assert.ok(states.every(state => state.on));
  assert.equal(log.filter(([cmd]) => cmd === 3).length, 1);
  assert.equal((await client.selectSpeed(3)).speed, 3);
  assert.equal((await client.setAirflow(2)).airflow, 2);
  assert.equal((await client.setBoost(true)).boost, true);
  assert.equal((await client.setPower(false)).on, false);
  assert.deepEqual(log.filter(([cmd]) => cmd !== 1), [[3,0],[4,3],[6,2],[20,1],[3,0]]);
});

test('status timeout retries, but losing replies after a toggle never repeats the toggle', async t => {
  const { client, log } = await fan(t, { drop:1, dropAfterToggle:true });
  assert.equal((await client.status()).on, false);
  assert.deepEqual(log, [[1,0],[1,0]]);
  await assert.rejects(client.setPower(true), /did not answer/);
  assert.deepEqual(log.slice(2), [[1,0],[3,0],[1,0],[1,0]]);
});

test('boost read-back reflects what fan reports, and absent boost is not written', async t => {
  const ignoring = await fan(t, { ignoreBoost:true });
  assert.equal((await ignoring.client.setBoost(true)).boost, false);
  const unsupported = await fan(t, { boost:null });
  await assert.rejects(unsupported.client.setBoost(true), /does not report boost/);
  assert.deepEqual(unsupported.log, [[1,0]]);
});

test('rejects truncated fields, conflicting power and impossible settings', () => {
  for (const bytes of [[3,1,27,2],[3,1,3,0],[3,1,4,5],[3,0,6,3]]) {
    assert.throws(() => parseStatus(frame(bytes)));
  }
});

test('fresh status avoids redundant writes', async t => {
  const { client, log } = await fan(t);
  await client.setPower(true);
  log.length = 0;
  await client.selectSpeed(1);
  await client.setBoost(false);
  assert.deepEqual(log, [[1,0],[1,0]]);
});
