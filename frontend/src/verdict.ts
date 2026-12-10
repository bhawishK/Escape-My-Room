/**
 * The commander's verdict at a fire (#348): the occupant brought the extinguisher or blanket to it,
 * and the commander says to put it out, or that it is too big to fight and to get out.
 */
import type { SafetyVerdict } from './protocol';

const LINES: Record<SafetyVerdict['choice'], string> = {
  put_out: 'Fire out',
  too_big: 'Too big to fight · get out',
};

/** What the phone says for the verdict given, or null without one. */
export function verdictLine(verdict: SafetyVerdict | null): string | null {
  return verdict ? LINES[verdict.choice] : null;
}
