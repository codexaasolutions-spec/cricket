import type { MatchConfig } from '../scoring/model';
import type { MatchState } from '../scoring/state';
import type { PlayerStatLine } from './data';

/** Local records only. Tournament identity uses the exact saved tournament name; no external data. */
export function historySummary(config: MatchConfig, history: MatchState[]): { standings: PlayerStatLine[]; headToHead: PlayerStatLine[] } {
  const completed = history.filter((s) => s.status === 'COMPLETED' && s.result != null);
  const pair = new Set([config.teamA.id, config.teamB.id]);
  const h2h = completed.filter((s) => pair.has(s.config.teamA.id) && pair.has(s.config.teamB.id));
  const headToHead = [config.teamA, config.teamB].map((team) => ({
    label: team.shortName, value: `${h2h.filter((s) => s.result!.winnerTeamId === team.id).length} wins`,
  }));
  headToHead.push({ label: 'Local completed matches', value: `${h2h.length}` });
  headToHead.push({ label: 'Ties / draws / no result', value: `${h2h.filter((s) => s.result!.winnerTeamId == null).length}` });
  const teams = new Map<string, { name: string; played: number; wins: number }>();
  if (config.tournament.trim()) for (const s of completed.filter((s) => s.config.tournament.trim() === config.tournament.trim())) {
    for (const team of [s.config.teamA, s.config.teamB]) {
      const row = teams.get(team.id) ?? { name: team.shortName, played: 0, wins: 0 };
      row.played++; if (s.result!.winnerTeamId === team.id) row.wins++;
      teams.set(team.id, row);
    }
  }
  const standings = [...teams.values()].sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name)).map((t, i) => ({ label: `${i + 1}. ${t.name}`, value: `P ${t.played}   W ${t.wins}` }));
  return { standings, headToHead };
}
