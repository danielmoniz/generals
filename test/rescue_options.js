const assert = require('node:assert/strict');
const Options = require('../public/src/options');
describe('rescue options', () => {
  it('keeps unfinished siege disabled even if requested', () => {
    const settings = {};
    new Options().setOptions({map_size:'tiny',siege:true}, settings);
    assert.equal(settings.siege, false);
    assert.deepEqual(settings.map_grid,settings.map_sizes.tiny);
  });
});
