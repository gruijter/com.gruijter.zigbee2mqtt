'use strict';

// Colour conversion between Homey (hue/saturation) and Zigbee (CIE xy). Pure maths, and the only
// place in the app where a rounding change would quietly shift the colour of every bulb.

const test = require('node:test');
const assert = require('node:assert');

const { hsbToRgb, hsToXy, xyYToHueSat } = require('../.homeybuild/utilities');

const close = (actual, expected, tolerance, message) => assert.ok(
  Math.abs(actual - expected) <= tolerance,
  `${message}: expected ${expected} +/- ${tolerance}, got ${actual}`,
);

test('hsbToRgb produces the primaries', () => {
  assert.deepEqual(hsbToRgb(0, 1, 1).rgbHexString, 'ff0000');
  assert.deepEqual(hsbToRgb(1 / 3, 1, 1).rgbHexString, '00ff00');
  assert.deepEqual(hsbToRgb(2 / 3, 1, 1).rgbHexString, '0000ff');
  assert.deepEqual(hsbToRgb(0, 0, 1).rgbHexString, 'ffffff', 'no saturation is white');
  assert.deepEqual(hsbToRgb(0, 0, 0).rgbHexString, '000000', 'no brightness is black');
});

test('hsToXy places the primaries on their sRGB corners', () => {
  // the sRGB primaries, within the rounding the conversion applies
  const primaries = [
    ['red', hsToXy(0, 1), 0.64, 0.33],
    ['green', hsToXy(1 / 3, 1), 0.3, 0.6],
    ['blue', hsToXy(2 / 3, 1), 0.15, 0.06],
  ];
  primaries.forEach(([name, xy, x, y]) => {
    close(xy.x, x, 0.001, `${name} x`);
    close(xy.y, y, 0.001, `${name} y`);
  });
});

test('white lands on the D65 white point', () => {
  const white = hsToXy(0, 0);
  close(white.x, 0.3127, 0.001, 'white x');
  close(white.y, 0.329, 0.001, 'white y');
});

test('hue and saturation survive a round trip through xy', () => {
  [0, 0.1, 0.25, 0.5, 0.75, 0.9].forEach((hue) => {
    const { x, y } = hsToXy(hue, 1);
    const back = xyYToHueSat(x, y);
    close(back.hue / 360, hue, 0.01, `hue ${hue}`);
    close(back.saturation, 100, 2, `saturation for hue ${hue}`);
  });
});

test('xyYToHueSat returns hue in degrees and saturation in percent', () => {
  const red = xyYToHueSat(0.64, 0.33);
  close(red.hue, 0, 1, 'red hue');
  close(red.saturation, 100, 1, 'red saturation');
  assert.ok(red.hue >= 0 && red.hue < 360, 'hue is normalised to [0, 360)');
});

test('a black point does not produce NaN', () => {
  const result = xyYToHueSat(0.3127, 0.329, 0);
  assert.ok(Number.isFinite(result.hue) && Number.isFinite(result.saturation));
});
