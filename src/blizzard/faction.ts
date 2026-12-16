/** The side something is for, as Blizzard names it. */
export type Faction = 'ALLIANCE' | 'HORDE';

/** A Blizzard faction type as one side, or null: both sides, or a type it is neither. */
export function factionOf(type: string | null | undefined): Faction | null {
  return type === 'ALLIANCE' || type === 'HORDE' ? type : null;
}
