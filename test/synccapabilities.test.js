'use strict';

// Tests for the shared capability migration used by the bridge, device and group. The helper only
// needs the handful of methods below, so a plain object stands in for a Homey device.

const test = require('node:test');
const assert = require('node:assert');

const { syncCapabilities, getCapabilityValues } = require('../.homeybuild/utilities');

function fakeDevice(capabilities, values = {}) {
  return {
    caps: [...capabilities],
    values: { ...values },
    calls: [],
    getName: () => 'Fake device',
    log: () => {},
    getCapabilities() { return [...this.caps]; },
    hasCapability(cap) { return this.caps.includes(cap); },
    getCapabilityValue(cap) { return this.values[cap]; },
    async addCapability(cap) { this.calls.push(`add ${cap}`); this.caps.push(cap); },
    async removeCapability(cap) {
      this.calls.push(`remove ${cap}`);
      this.caps = this.caps.filter((c) => c !== cap);
      delete this.values[cap];
    },
    async setCapabilityValue(cap, value) { this.calls.push(`set ${cap}=${value}`); this.values[cap] = value; },
  };
}

const fast = { settleMs: 0 };

test('an already correct device is left alone', async () => {
  const device = fakeDevice(['onoff', 'dim']);
  assert.equal(await syncCapabilities(device, ['onoff', 'dim'], fast), 'unchanged');
  assert.deepEqual(device.calls, []);
});

test('missing capabilities are added and obsolete ones removed', async () => {
  const device = fakeDevice(['onoff', 'gone']);
  assert.equal(await syncCapabilities(device, ['onoff', 'dim'], fast), 'changed');
  assert.deepEqual(device.caps, ['onoff', 'dim']);
  assert.deepEqual(device.calls, ['remove gone', 'add dim']);
});

test('without enforceOrder an out of order device is not touched', async () => {
  const device = fakeDevice(['dim', 'onoff']);
  assert.equal(await syncCapabilities(device, ['onoff', 'dim'], fast), 'unchanged');
  assert.deepEqual(device.caps, ['dim', 'onoff'], 'reordering would mean needless remove/add churn');
});

test('with enforceOrder the order is repaired', async () => {
  const device = fakeDevice(['dim', 'onoff']);
  assert.equal(await syncCapabilities(device, ['onoff', 'dim'], { ...fast, enforceOrder: true }), 'changed');
  assert.deepEqual(device.caps, ['onoff', 'dim']);
});

test('with enforceOrder only the tail from the first mismatch is rebuilt', async () => {
  const device = fakeDevice(['a', 'b', 'c', 'd']);
  await syncCapabilities(device, ['a', 'b', 'x', 'c', 'd'], { ...fast, enforceOrder: true });
  assert.deepEqual(device.caps, ['a', 'b', 'x', 'c', 'd']);
  assert.ok(!device.calls.some((c) => c === 'remove a' || c === 'remove b'), 'the matching head stays put');
});

test('with enforceOrder an obsolete trailing capability is removed', async () => {
  const device = fakeDevice(['a', 'b', 'legacy']);
  assert.equal(await syncCapabilities(device, ['a', 'b'], { ...fast, enforceOrder: true }), 'changed');
  assert.deepEqual(device.caps, ['a', 'b']);
});

test('values of capabilities that come back are restored', async () => {
  // 'x' has to go, which forces the tail from index 1 to be rebuilt: 'b' is removed and re-added,
  // so this actually exercises the restore path. Appending alone would rebuild nothing.
  const device = fakeDevice(['a', 'x', 'b'], { a: 1, x: 9, b: 2 });
  await syncCapabilities(device, ['a', 'b', 'c'], { ...fast, enforceOrder: true });
  assert.deepEqual(device.caps, ['a', 'b', 'c']);
  assert.ok(device.calls.includes('remove b'), 'b must really have been removed for this to test anything');
  assert.equal(device.values.b, 2, 'b was removed and re-added, so its value must return');
  assert.equal(device.values.x, undefined, 'x is gone for good, its value must not come back');
  assert.equal(device.values.c, undefined, 'a brand new capability has no value to restore');
});

test('onFirstChange fires once, and never when nothing changes', async () => {
  let calls = 0;
  const unchanged = fakeDevice(['a']);
  await syncCapabilities(unchanged, ['a'], { ...fast, onFirstChange: () => { calls += 1; } });
  assert.equal(calls, 0);

  const changed = fakeDevice(['a']);
  await syncCapabilities(changed, ['a', 'b', 'c'], { ...fast, onFirstChange: () => { calls += 1; } });
  assert.equal(calls, 1);
});

test('a superseded migration stops halfway', async () => {
  const device = fakeDevice(['a', 'b', 'c']);
  let superseded = false;
  const result = await syncCapabilities(device, ['a'], {
    ...fast,
    isSuperseded: () => {
      const stop = superseded;
      superseded = true; // let the first check through, abort on the second
      return stop;
    },
  });
  assert.equal(result, 'aborted');
  assert.deepEqual(device.calls, ['remove b'], 'stopped before removing c');
});

test('getCapabilityValues snapshots, it does not alias the device', () => {
  const device = fakeDevice(['a'], { a: 1 });
  const state = getCapabilityValues(device);
  device.values.a = 99;
  assert.equal(state.a, 1);
});
