import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPresetPack } from './presets.mjs'

test('the 1m Micro uses its exact short profile and the 10/12/1 signed Base check', () => {
  const [micro] = loadPresetPack('micro')
  assert.equal(micro.profile, 'breakout/20/1/recent-activity')
  assert.equal(micro.direction, 'short')
  assert.deepEqual(micro.bracket, { range: 'Micro', targetFraction: 0.003, stopFraction: 0.003, holdMinutes: 15 })
  assert.deepEqual([micro.base.long, micro.base.short, micro.base.negativeLast], [10, 12, 1])
  assert.deepEqual(micro.nativeC.stress.map(row => row.closes), [1, 2])
})

test('there are 100 distinct ranked configurations and a separate Micro preset', () => {
  const rows = loadPresetPack('top100')
  assert.deepEqual(rows.map(row => row.rank), Array.from({ length: 100 }, (_, i) => i + 1))
  assert.equal(new Set(rows.map(row => [row.profile, row.direction, row.bracket.range,
    row.base.long, row.base.short, row.base.negativeLast].join('|'))).size, 100)
  assert.equal(loadPresetPack('micro+top100').length, 101)
  assert.throws(() => loadPresetPack('arbitrary'))
})
