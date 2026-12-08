import { readFileSync } from 'node:fs'
import { signalProfile } from './signals.mjs'

const modes = new Set(['micro', 'top100', 'micro+top100'])

export function loadPresetPack(selection) {
  if (!modes.has(selection)) throw new Error('Choose micro, top100, or micro+top100')
  const pack = JSON.parse(readFileSync(new URL('./preset-pack.json', import.meta.url), 'utf8'))
  if (pack.version !== 1 || pack.top100.length !== 100) throw new Error('Invalid preset pack')
  const selected = selection === 'micro' ? [pack.micro]
    : selection === 'top100' ? pack.top100 : [pack.micro, ...pack.top100]
  const ids = new Set()
  for (const preset of selected) {
    const { id, profile, direction, bracket, base, costFractions } = preset
    if (ids.has(id) || !signalProfile(profile) || !['long', 'short'].includes(direction) ||
        !bracket.range || !Number.isInteger(bracket.holdMinutes) || bracket.holdMinutes < 1 ||
        ![bracket.stopFraction, bracket.targetFraction].every(n => Number.isFinite(n) && n > 0 && n < 1) ||
        ![base.long, base.short, base.negativeLast].every(n => Number.isInteger(n) && n >= 0) ||
        !base.long || !base.short ||
        ![base.floor.long, base.floor.short, base.floor.negativeLast].every(n => Number.isFinite(n) && n > 1) ||
        !costFractions.length || !costFractions.every(n => Number.isFinite(n) && n > 0 && n < 1)) {
      throw new Error('Invalid replay preset ' + id)
    }
    ids.add(id)
  }
  return selected
}
