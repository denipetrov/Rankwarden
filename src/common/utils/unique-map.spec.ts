import { describe, expect, it } from 'vitest';

import { uniqueMap } from './unique-map.js';

describe('uniqueMap', () => {
  it('keeps keys given one value, or the same value twice', () => {
    expect(
      uniqueMap([
        ['a', 1],
        ['b', 2],
        ['b', 2],
      ]),
    ).toEqual(
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
    );
  });

  it('leaves out a key given two different values, however many times', () => {
    expect(
      uniqueMap([
        ['a', 1],
        ['a', 2],
        ['a', 1],
        ['b', 3],
      ]),
    ).toEqual(new Map([['b', 3]]));
  });
});
