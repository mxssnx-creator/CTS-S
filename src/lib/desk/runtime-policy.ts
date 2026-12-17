export function autoMaxHoldMinutes(
  tp1: number,
  averageMinuteRange: number,
  roundTripCost: number,
  minimum: number,
  maximum: number,
): number {
  if (
    ![tp1, averageMinuteRange, roundTripCost, minimum, maximum].every(
      Number.isFinite,
    ) ||
    tp1 <= 0 ||
    averageMinuteRange < 0 ||
    roundTripCost < 0 ||
    minimum <= 0 ||
    maximum < minimum
  ) {
    throw new Error("Invalid automatic maximum-hold inputs.");
  }
  const expectedMinutes = Math.ceil(
    (tp1 * 1.5) / Math.max(averageMinuteRange, roundTripCost * 2, 0.0001),
  );
  return Math.min(maximum, Math.max(minimum, expectedMinutes));
}

export function rangePerMinute(rangePerBar: number, intervalMinutes: number): number {
  if (
    !Number.isFinite(rangePerBar) ||
    rangePerBar < 0 ||
    !Number.isFinite(intervalMinutes) ||
    intervalMinutes <= 0
  ) {
    throw new Error("Invalid candle range interval.");
  }
  return rangePerBar / intervalMinutes;
}

export function indicationCooldownMs(
  won: boolean,
  winPauseMinutes: number,
  lossPauseMinutes: number,
): number {
  const minutes = won ? winPauseMinutes : lossPauseMinutes;
  if (!Number.isFinite(minutes) || minutes < 0)
    throw new Error("Indication cooldown must be non-negative minutes.");
  return Math.round(minutes) * 60_000;
}

/** Use the configured pause until twelve closes exist, then adapt it to this exact lane's PF. */
export function autoIndicationCooldownMinutes(
  won: boolean,
  recentNets: readonly number[],
  winPauseMinutes: number,
  lossPauseMinutes: number,
  enabled = true,
): number {
  const configured = won ? winPauseMinutes : lossPauseMinutes;
  if (!Number.isFinite(configured) || configured < 0)
    throw new Error("Indication cooldown must be non-negative minutes.");
  const samples = recentNets.filter(Number.isFinite).slice(-60);
  if (!enabled || samples.length < 12 || configured === 0)
    return Math.round(configured);
  let wins = 0;
  let losses = 0;
  for (const net of samples) {
    if (net > 0) wins += net;
    else if (net < 0) losses -= net;
  }
  const pf = losses === 0 ? (wins > 0 ? Infinity : 1) : wins / losses;
  const factor =
    pf >= 1.5
      ? won
        ? 0.5
        : 0.75
      : pf < 0.75
        ? won
          ? 1
          : 2
        : pf < 1
          ? won
            ? 1
            : 1.5
          : 1;
  return Math.round(
    Math.max(configured ? 1 : 0, Math.min(1440, configured * factor)),
  );
}
