import { businessDate } from "./domain";
import type { State, TeamActivity } from "./types";

export function demoTeamActivity(state: State, from: string, to: string): TeamActivity {
  const inRange = (row: { date: string }) => {
    const day = businessDate(row.date);
    return day >= from && day <= to;
  };
  const productions = state.productions.filter(inRange).map(row => {
    const { id, user_id, date, created_at, edited_at, barn_id, category, eggs, kg, trays, stocked_at } = row;
    return { id, user_id, date, created_at, edited_at, barn_id, category, eggs, kg, trays, stocked_at };
  });
  const sales = state.sales.filter(inRange).map(row => {
    const { id, user_id, date, created_at, edited_at, total } = row;
    const items = row.items.map(({ id, category, kg, unit_price }) => ({ id, category, kg, unit_price }));
    return { id, user_id, date, created_at, edited_at, total, items };
  });
  const ids = new Set([...productions, ...sales].map(row => row.user_id));
  const owners = state.users.filter(user => ids.has(user.id)).map(({ id, name, deleted_at, photo }) => ({ id, name, deleted_at, photo }));
  return { productions, sales, owners };
}
